#!/usr/bin/env python3
"""Applied local component edits (CHG-*) in the nine checks, the audit, Stop C and the delivery, over the real HTTP routes."""
import hashlib
import importlib.util
import io
import json
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
import threading
import unittest
import urllib.parse
import zipfile

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("stopc_fixture", ROOT / "scripts/check-connector-stopc.py")
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
c = fixture.connector
REASON = "图纸 p8：加厚面板"


class LocalEditTest(unittest.TestCase):
    def setUp(self):
        base = self.base = fixture.StopCTest("test_final_delivery_zip_sha_empty_cae_holdout_and_xss")
        base.setUp()
        self.addCleanup(base.tearDown)
        saved = c.ASSISTANT, c.ADDRESS, c.fem_plugin
        self.addCleanup(lambda: (setattr(c, "ASSISTANT", saved[0]), setattr(c, "ADDRESS", saved[1]), setattr(c, "fem_plugin", saved[2])))
        plugin = base.tmp / "plugin"
        (plugin / "tools").mkdir(parents=True)
        for tool in c.FEM_SOLVE_TOOLS:
            (plugin / "tools" / tool).write_text("# stub tool\n")
        c.ASSISTANT, c.fem_plugin = True, lambda *a, **k: str(plugin)
        self.run_dir = base.run_dir.resolve()
        # Local edits support circular sections, not RECT, so the fixture's deck becomes circular in model and script alike.
        for name in ("initial.inp", "build_model.py"):
            path = base.model_dir / name
            path.write_text(path.read_text().replace("SECTION=RECT\n1.0, 1.0\n", "SECTION=CIRC\n1.0\n"))
        (base.model_dir / "initial.build.json").write_text(json.dumps({"schema": "inpgen-build-v1", "components": {
            "DECK": {"elset": "DECK", "element": "B31", "material": "C40", "section": "DECK", "n_elements": 2}}}))
        server = ThreadingHTTPServer(("127.0.0.1", 0), c.Handler)
        c.ADDRESS = ("127.0.0.1", server.server_address[1])
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def call(self, method, path, **values):
        values = {"task": self.base.task, "run": self.base.run_id, **values}
        conn = HTTPConnection("127.0.0.1", c.ADDRESS[1], timeout=30)
        head = {"Host": "%s:%d" % c.ADDRESS, "Origin": c.ORIGIN, "Authorization": "Bearer " + c.TOKEN}
        if method == "GET":
            conn.request("GET", path + "?" + urllib.parse.urlencode(values), None, head)
        else:
            conn.request("POST", path, json.dumps(values).encode(), {**head, "Content-Type": "application/json"})
        res = conn.getresponse()
        data = res.read()
        conn.close()
        return res.status, json.loads(data) if "json" in (res.getheader("Content-Type") or "") else data

    def ok(self, method, path, **values):
        status, data = self.call(method, path, **values)
        self.assertEqual(status, 200, (path, data))
        return data

    def preview(self, value=1.2, version="baseline"):
        got = self.ok("POST", "/fem/tasks/component/changes/preview", version=version, componentIds=["DECK"], property="radius", mode="value",
                      value=value, unit="m", reason=REASON)
        self.assertIn("previewId", got, got)
        return got

    def decide(self, prev, decision="apply"):
        got = self.ok("POST", "/fem/tasks/component/changes/decision", previewId=prev["previewId"], decision=decision, reason=REASON,
                      baseModelSha256=prev["baseModelSha256"], previewDigest=prev["previewDigest"], requestId="request-" + prev["previewId"])
        return got["changeId"]

    def change_dir(self, cid):
        return next(p for p in self.run_dir.rglob(cid) if p.is_dir())

    def add_result(self, version, sha, inner=None):
        folder = self.run_dir / "results"
        folder.mkdir(exist_ok=True)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("manifest.json", json.dumps({"model_sha256": inner or sha}))
            z.writestr("modal_frequencies.csv", "mode,frequency_hz\n1,1.25\n")
        target = c.fem_results_dir(self.run_dir, create=True)
        (target / version).mkdir(exist_ok=True)
        (target / version / "results.zip").write_bytes(buf.getvalue())
        rec = {"version": version, "label": version, "uploadedAt": "2026-12-30T00:00:00Z", "sha256": hashlib.sha256(buf.getvalue()).hexdigest(),
               "modelSha256": sha, "bindingStatus": "bound", "file": version + "/results.zip"}
        c.fem_write_results_index(target, c.fem_read_results_index(target) + [rec])

    def accept(self, version):
        st = self.ok("GET", "/fem/tasks/stopc", version=version)
        body = {k: v for k, v in st["binding"].items() if k != "version"}
        return self.ok("POST", "/fem/tasks/stopc/decision", version=version, action="accept", limitations="只核对了局部修改",
                       acknowledgedItems=[a["id"] for a in st["requiredAcknowledgements"]], **body)

    def test_checks_never_borrow_results(self):
        self.add_result("v01", c.fem_sha256_file(self.base.model_dir / "initial.inp"))
        cid = self.decide(self.preview())
        cred = self.ok("GET", "/fem/tasks/credibility", version=cid)
        self.assertEqual({i["status"] for i in cred["items"]}, {"not_checked"})
        self.assertIsNone(cred["resultVersion"])
        self.assertIn(cid, cred["availableVersions"])
        sha = c.fem_sha256_file(self.change_dir(cid) / json.loads((self.change_dir(cid) / "change.json").read_text())["model_file"])
        self.assertEqual(cred["modelSha256"], sha)
        # A result filed under this edit but solved from the initial model is refused; the edit's own result is used.
        self.add_result("v02", sha, inner="0" * 64)
        self.assertEqual(self.call("GET", "/fem/tasks/credibility", version=cid)[0], 409)
        self.add_result("v03", sha)
        self.assertEqual(self.ok("GET", "/fem/tasks/credibility", version=cid)["resultVersion"], "v03")
        self.assertEqual(self.ok("GET", "/fem/tasks/credibility", version="baseline")["resultVersion"], "v01")

    def test_refuses_unapplied_rejected_and_altered(self):
        prev, other = self.preview(), self.preview(1.3)
        self.decide(other, "reject")
        for route in ("credibility", "audit", "stopc", "final-delivery"):
            for wrong in (prev["previewId"], other["previewId"], "CHG-nothere00"):
                status, data = self.call("GET", "/fem/tasks/" + route, version=wrong)
                self.assertIn(status, (400, 404, 409), (route, wrong, data))
                self.assertTrue(data.get("error"), data)
        cid = self.decide(prev)
        model = next(self.change_dir(cid).glob("*.inp"))
        model.write_text(model.read_text() + "** edited by hand\n")
        for route in ("credibility", "audit", "stopc", "final-delivery"):
            status, data = self.call("GET", "/fem/tasks/" + route, version=cid)
            self.assertEqual(status, 409, (route, data))
            self.assertIn("SHA-256", json.dumps(data))

    def test_audit_lists_the_edit_and_stacked_edits(self):
        first = self.decide(self.preview())
        second = self.decide(self.preview(1.5, version=first))
        aud = self.ok("GET", "/fem/tasks/audit", version=second)
        self.assertEqual([e["id"] for e in aud["localEdits"]], [first, second])
        edit = aud["localEdits"][0]
        self.assertEqual((edit["componentIds"], edit["before"], edit["after"], edit["reason"]), (["DECK"], 1.0, 1.2, REASON), edit)
        self.assertEqual(edit["property"], "radius")
        self.assertIn("局部构件修改", edit["sourceLabelZh"])
        self.assertEqual([e["key"] for e in aud["unexplained"]], [], "the recorded edit explains its own section change")

    def test_audit_keeps_a_hand_edit_below_the_local_edit_unexplained(self):
        params = json.loads((self.base.model_dir / "params.json").read_text())
        inp = (self.base.model_dir / "initial.inp").read_text().replace("SECTION=CIRC\n1.0\n", "SECTION=CIRC\n1.1\n")
        self.base._create_round("R001", inp, params, [])
        self.base._create_round("R002", (self.base.model_dir / "initial.inp").read_text().replace("1.0e6", "2.0e6"), params, [])
        rounds = self.run_dir / "site/calibration/rounds"
        for rid in ("R001", "R002"):
            meta = json.loads((rounds / rid / "round.json").read_text())
            (rounds / rid / "round.json").write_text(json.dumps({**meta, "model_file": rid + ".inp"}))
            (rounds / rid / (rid + ".build.json")).write_bytes((self.base.model_dir / "initial.build.json").read_bytes())
            cid = self.decide(self.preview(version=rid))
            aud = self.ok("GET", "/fem/tasks/audit", version=cid)
            self.assertEqual(aud["unexplainedCount"], 1, (rid, aud["unexplained"]))
            self.assertIn("SPRING" if rid == "R002" else "SECTION", aud["unexplained"][0]["key"].upper())

    def test_stopc_accepts_one_version_and_expires(self):
        self.base._signoff_stopa()
        cid = self.decide(self.preview())
        other = self.decide(self.preview(1.4))
        self.assertTrue(self.accept(cid)["status"]["accepted"])
        for version in ("baseline", other):
            self.assertFalse(self.ok("GET", "/fem/tasks/stopc", version=version)["accepted"], version)
            self.assertNotEqual(self.call("GET", "/fem/tasks/final-delivery", version=version)[0], 200, version)
        status, pack = self.call("GET", "/fem/tasks/final-delivery", version=cid)
        self.assertEqual(status, 200, pack)
        with zipfile.ZipFile(io.BytesIO(pack)) as z:
            own = next(self.change_dir(cid).glob("*.inp")).read_bytes()
            self.assertIn(own, [z.read(n) for n in z.namelist() if n.startswith("final/") and n.endswith(".inp")])
            self.assertIn(cid, "".join(z.read(n).decode() for n in z.namelist() if n.endswith((".md", ".json"))))
        # A new result for this edit changes what was accepted.
        self.add_result("v01", c.fem_sha256_file(next(self.change_dir(cid).glob("*.inp"))))
        self.assertFalse(self.ok("GET", "/fem/tasks/stopc", version=cid)["accepted"])

    def test_edit_cannot_start_a_calibration(self):
        cid = self.decide(self.preview())
        sha = c.fem_sha256_file(next(self.change_dir(cid).glob("*.inp")))
        with self.assertRaises(c.FemResultMismatch) as caught:
            c._fem_cal_resolve_base(self.run_dir, {"kind": "change", "id": cid, "model_sha256": sha})
        self.assertIn("不能作为校准起点", str(caught.exception))


if __name__ == "__main__":
    unittest.main(verbosity=1)
