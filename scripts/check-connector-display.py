#!/usr/bin/env python3
"""Display & retry features (F11/F12, F14/F15, F27, F68/T15) tested over real HTTP routes."""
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


class DisplayFeaturesTest(unittest.TestCase):
    def setUp(self):
        base = self.base = fixture.StopCTest("test_final_delivery_zip_sha_empty_cae_holdout_and_xss")
        base.setUp()
        self.addCleanup(base.tearDown)
        saved = c.ASSISTANT, c.ADDRESS, c.fem_plugin
        self.addCleanup(lambda: (setattr(c, "ASSISTANT", saved[0]), setattr(c, "ADDRESS", saved[1]), setattr(c, "fem_plugin", saved[2])))
        plugin = base.tmp / "plugin"
        (plugin / "tools").mkdir(parents=True)
        for tool in c.FEM_SOLVE_TOOLS:
            (plugin / "tools" / tool).write_text("# stub tool\n", encoding="utf-8")
        (plugin / "tools" / "inp_to_cae.py").write_text("# stub inp_to_cae\n", encoding="utf-8")
        c.ASSISTANT, c.fem_plugin = True, lambda *a, **k: str(plugin)
        self.run_dir = base.run_dir.resolve()
        server = ThreadingHTTPServer(("127.0.0.1", 0), c.Handler)
        c.ADDRESS = ("127.0.0.1", server.server_address[1])
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def call(self, method, path, body_bytes=None, content_type=None, **params):
        query = {"task": self.base.task, "run": self.base.run_id, **params}
        conn = HTTPConnection("127.0.0.1", c.ADDRESS[1], timeout=30)
        head = {"Host": "%s:%d" % c.ADDRESS, "Origin": c.ORIGIN, "Authorization": "Bearer " + c.TOKEN}
        if method == "GET":
            conn.request("GET", path + "?" + urllib.parse.urlencode(query), None, head)
        elif body_bytes is not None:
            head["Content-Type"] = content_type or "application/octet-stream"
            conn.request("POST", path + "?" + urllib.parse.urlencode(query), body_bytes, head)
        else:
            conn.request("POST", path, json.dumps(query).encode(), {**head, "Content-Type": "application/json"})
        res = conn.getresponse()
        data = res.read()
        conn.close()
        return res.status, json.loads(data) if "json" in (res.getheader("Content-Type") or "") else data

    def test_f11_f12_drawing_overview_search_vision_and_unread(self):
        dws = self.run_dir / "work" / "drawings"
        dws.mkdir(parents=True, exist_ok=True)
        (dws / "overview_01.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 32)
        long_pad = "A" * 500
        (dws / "index.json").write_text(json.dumps({
            "created": "2026-12-30T00:00:00",
            "files": [{
                "file": "inputs/drawings/plan.pdf",
                "name": "plan.pdf",
                "pages": [
                    {"page": 1, "size_pt": [800, 600], "chars": 520, "text": f"{long_pad} BEARINGSPECIAL"},
                    {"page": 2, "size_pt": [800, 600], "chars": 0, "text": ""},
                ],
            }],
        }), encoding="utf-8")
        # Page 1 is overview only, page 2 is unread, page 3 is only referenced by a component (not in index.json).
        (dws / "opened.json").write_text(json.dumps({"plan.pdf|1": {"level": "overview", "t": "2026-12-30T00:00:01"}}), encoding="utf-8")
        ledger_p = self.run_dir / "ledger" / "evidence.json"
        ledger_p.parent.mkdir(parents=True, exist_ok=True)
        ledger_p.write_text(json.dumps({
            "components": [{"id": "M1", "name": "Girder", "source": "plan.pdf p1, p3"}],
        }), encoding="utf-8")

        st, data = self.call("GET", "/fem/tasks/links", q="BEARINGSPECIAL")
        self.assertEqual(st, 200)
        self.assertEqual(data["overviewFiles"], ["work/drawings/overview_01.png"])
        pages = {p["page"]: p for p in data["pages"]}
        # Page 1: extracted, has text, search matched even past 500 chars!
        self.assertTrue(pages[1]["textExtracted"])
        self.assertFalse(pages[1]["needsVision"])
        self.assertTrue(pages[1]["searchMatch"])
        self.assertIn("BEARINGSPECIAL", pages[1]["matchSnippet"])
        # Page 2: extracted, 0 chars -> needsVision=True ("no text", distinct from not extracted)
        self.assertTrue(pages[2]["textExtracted"])
        self.assertTrue(pages[2]["needsVision"])
        self.assertFalse(pages[2]["searchMatch"])
        # Page 3: NOT in index.json -> textExtracted=False, needsVision=False ("not extracted")
        self.assertFalse(pages[3]["textExtracted"])
        self.assertFalse(pages[3]["needsVision"])
        self.assertIsNone(pages[3]["searchMatch"])
        summary = data["pageSummary"]
        self.assertEqual(summary["total"], 3)
        self.assertEqual(summary["overview"], 1)
        self.assertEqual(summary["unread"], 2)
        self.assertEqual(summary["needsVision"], 1)
        self.assertEqual(summary["notExtracted"], 1)
        ref_pages = {p["page"] for p in data["referencedNotReadClosely"]}
        self.assertEqual(ref_pages, {1, 3})

    def test_f14_f15_sheet_details_and_reread_diff(self):
        work = self.run_dir / "work"
        work.mkdir(parents=True, exist_ok=True)
        # Before reread_diff.json exists -> recorded=False
        st0, d0 = self.call("GET", "/fem/tasks/links")
        self.assertEqual(st0, 200)
        self.assertFalse(d0["sheetDetails"]["rereadDiff"]["recorded"])
        self.assertEqual(d0["sheetDetails"]["rereadDiff"]["items"], [])

        (work / "model_sheet.json").write_text(json.dumps({
            "units": "in-lbf-s (psi)",
            "materials": {"STEEL": {"class": "steel", "status": "given", "where": "plan.pdf p2", "E_GPa": 200}},
            "components": [{"id": "M1", "name": "Deck", "section": {"status": "given", "value": "box 10x2", "where": "plan.pdf p2"}}],
        }), encoding="utf-8")
        (work / "model_sheet_resolved.json").write_text(json.dumps({
            "units": "in-lbf-s (psi)",
            "materials": {"STEEL": {"E": 2.9e7, "density": 0.000734, "nu": 0.3, "basis": "E given"}},
        }), encoding="utf-8")
        (work / "reread_diff.json").write_text(json.dumps({
            "created": "2026-12-30T00:00:00",
            "n_key": 1,
            "not_answered": [],
            "items": [{
                "id": "M1.section", "first": "box 10x2", "first_where": "plan.pdf p2",
                "second": "box 10x2.5", "second_where": "plan.pdf p2",
                "numbers_differ": True, "form_differs": False,
                "status": "resolved", "resolution": {"same": "verified p2 crop"},
            }],
        }), encoding="utf-8")
        dws = work / "drawings"
        dws.mkdir(parents=True, exist_ok=True)
        (dws / "index.json").write_text(json.dumps({"files": [{"name": "plan.pdf", "pages": [{"page": 2, "chars": 10, "text": "box 10x2.5"}]}]}), encoding="utf-8")

        st, data = self.call("GET", "/fem/tasks/links")
        self.assertEqual(st, 200)
        sd = data["sheetDetails"]
        self.assertTrue(sd["sheetRecorded"])
        self.assertEqual(sd["units"], "in-lbf-s (psi)")
        mat_row = next(r for r in sd["rows"] if r["id"] == "STEEL")
        self.assertIn("E_GPa=200", mat_row["rawValue"])
        self.assertIn("in-lbf-s (psi)", mat_row["unifiedValue"])
        self.assertIsNone(mat_row["alternative"])
        self.assertIsNone(mat_row["impact"])
        rd = sd["rereadDiff"]
        self.assertTrue(rd["recorded"])
        self.assertEqual(len(rd["items"]), 1)
        self.assertTrue(rd["items"][0]["numbersDiffer"])
        self.assertEqual(rd["items"][0]["pages"][0]["page"], 2)

    def test_f27_stopa_model_review_grading(self):
        st0, d0 = self.call("GET", "/fem/tasks/stopa")
        self.assertEqual(st0, 200)
        self.assertFalse(d0["modelChecks"]["recorded"])

        work = self.run_dir / "work"
        work.mkdir(parents=True, exist_ok=True)
        (work / "model_review.json").write_text(json.dumps({
            "created": "2026-12-30T00:00:00",
            "status": "fail",
            "checks": [
                {"id": "R1", "severity": "fail", "message": "floating beam", "nodes": [10, 11], "sets": ["GIRDER_A"]},
                {"id": "R8", "severity": "warn", "message": "M9 deck: in 56 of 56 horizontal element(s) the profile depth lies horizontal - the weak axis carries the vertical bending (I strong / weak = 56.3; e.g. element 1)", "nodes": [], "sets": ["PIER_1"]},
                {"id": "R9", "severity": "mystery_level", "message": "custom plugin notice", "nodes": [], "sets": ["DECK"]},
                {"id": "R3", "severity": "info", "message": "no \"symmetric\" in the sheet's global cell: symmetry not checked", "nodes": [], "sets": []},
                {"id": "R2", "severity": "pass", "message": "coincident nodes and positions: nothing found", "nodes": [], "sets": []},
            ],
        }), encoding="utf-8")
        st, d = self.call("GET", "/fem/tasks/stopa")
        self.assertEqual(st, 200)
        mc = d["modelChecks"]
        self.assertTrue(mc["recorded"])
        self.assertEqual(mc["counts"], {"blocking": 1, "warning": 2, "info": 1, "pass": 1})
        self.assertEqual([x["level"] for x in mc["items"]], ["blocking", "warning", "warning", "info", "pass"])
        by_id = {x["id"]: x for x in mc["items"]}
        self.assertEqual(by_id["R1"]["components"], ["GIRDER_A"])
        self.assertEqual(by_id["R1"]["nodeCount"], 2)
        self.assertEqual(by_id["R1"]["owner"], "assistant")
        self.assertTrue(by_id["R1"]["severityRecognized"])
        # Known English warning has Chinese translation + raw original preserved
        self.assertIn("弱轴在承受竖向弯曲", by_id["R8"]["messageZh"])
        self.assertIn("56/56", by_id["R8"]["messageZh"])
        self.assertIn("profile depth lies horizontal", by_id["R8"]["message"])
        # Unknown severity escalated to warning and labeled "级别未识别"
        self.assertEqual(by_id["R9"]["level"], "warning")
        self.assertFalse(by_id["R9"]["severityRecognized"])
        self.assertEqual(by_id["R9"]["rawSeverity"], "mystery_level")
        self.assertIn("级别未识别", by_id["R9"]["messageZh"])
        self.assertIn("级别未识别", by_id["R9"]["whyImportantZh"])
        self.assertIn("未发现近重合", by_id["R2"]["messageZh"])

    def test_f68_t15_cae_export_retry_and_upload_validation(self):
        inp_path = self.base.model_dir / "initial.inp"
        inp_bytes_before = inp_path.read_bytes()
        inp_sha = hashlib.sha256(inp_bytes_before).hexdigest()

        # 1. Download retry kit
        st, raw_zip = self.call("GET", "/fem/tasks/cae/package", version="baseline")
        self.assertEqual(st, 200)
        with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
            names = set(zf.namelist())
            self.assertEqual(names, {"inp_to_cae.py", "initial.inp", "README.md", "manifest.json"})
            mf = json.loads(zf.read("manifest.json").decode("utf-8"))
            self.assertEqual(mf["inpSha256"], inp_sha)

        # 2. Reject empty, plain text, ZIP, and PDF
        for req_tag, bad_bytes in (
            ("empty", b""),
            ("txt", b"NOT_A_CAE_FILE" * 10),
            ("zip", b"PK\x03\x04" + b"\x00" * 128),
            ("pdf", b"%PDF-1.7\n" + b"\x00" * 128),
        ):
            st_bad, _ = self.call(
                "POST", "/fem/tasks/cae/upload",
                body_bytes=bad_bytes,
                version="baseline", inpSha256=inp_sha, requestId=f"cae-bad-{req_tag}-01",
            )
            self.assertEqual(st_bad, 400, f"expected 400 for {req_tag}")

        # 3. Reject wrong INP SHA-256
        valid_cae = b"ABQTSA00" + b"\x00" * 128
        st_bad_sha, _ = self.call(
            "POST", "/fem/tasks/cae/upload",
            body_bytes=valid_cae,
            version="baseline", inpSha256="0" * 64, requestId="cae-bad-sha-01",
        )
        self.assertEqual(st_bad_sha, 409)

        # 4. Accept unknown binary CAE -> saved, flagged as unrecognized header & not Abaqus-verified
        unknown_bin = b"\xde\xad\xbe\xef\x00\x01\x02\x03" + b"\x00" * 128
        st_unk, res_unk = self.call(
            "POST", "/fem/tasks/cae/upload",
            body_bytes=unknown_bin,
            version="baseline", inpSha256=inp_sha, requestId="cae-unk-01",
        )
        self.assertEqual(st_unk, 200)
        self.assertFalse(res_unk["record"]["headerRecognized"])
        self.assertEqual(res_unk["record"]["headerFormat"], "unknown_binary")
        self.assertFalse(res_unk["record"]["abaqusVerified"])
        self.assertIn("文件头未识别", res_unk["record"]["headerNote"])
        self.assertIn("未经 Abaqus 打开验证", res_unk["record"]["headerNote"])

        # 4b. Check delivery manifest surfaces the unrecognized-header note (over real HTTP routes)
        st_sc, sc = self.call("GET", "/fem/tasks/stopc", version="baseline")
        self.assertEqual(st_sc, 200)
        st_dec, _ = self.call(
            "POST", "/fem/tasks/stopc/decision",
            action="accept",
            limitations="unit test", reason="",
            acknowledgedItems=[a["id"] for a in sc.get("requiredAcknowledgements") or []],
            idempotencyKey="cae-manifest-accept-01",
            **sc["binding"],
        )
        self.assertEqual(st_dec, 200)
        st_mf, mf_obj = self.call("GET", "/fem/tasks/final-delivery", version="baseline", file="manifest.json")
        self.assertEqual(st_mf, 200)
        cae_entry = next(f for f in mf_obj["files"] if f["path"].startswith("cae/") and f["path"].endswith(".cae"))
        self.assertTrue(cae_entry["available"])
        self.assertFalse(cae_entry["header_recognized"])
        self.assertFalse(cae_entry["abaqus_verified"])
        self.assertIn("文件头未识别", cae_entry["header_note"])

        # 5. Accept a file with the Abaqus CAE header + matching SHA-256 -> recognized header, still NOT Abaqus-verified
        st_ok, res_ok = self.call(
            "POST", "/fem/tasks/cae/upload",
            body_bytes=valid_cae,
            version="baseline", inpSha256=inp_sha, requestId="cae-ok-01",
        )
        self.assertEqual(st_ok, 200)
        self.assertFalse(res_ok["duplicate"])
        self.assertEqual(res_ok["record"]["inpSha256"], inp_sha)
        self.assertTrue(res_ok["record"]["headerRecognized"])
        self.assertEqual(res_ok["record"]["headerFormat"], "abaqus-cae")
        self.assertFalse(res_ok["record"]["abaqusVerified"])
        self.assertIn("文件头已识别", res_ok["record"]["headerNote"])
        self.assertIn("未经 Abaqus 打开验证", res_ok["record"]["headerNote"])

        # 6. Duplicate requestId is idempotent
        st_dup, res_dup = self.call(
            "POST", "/fem/tasks/cae/upload",
            body_bytes=valid_cae,
            version="baseline", inpSha256=inp_sha, requestId="cae-ok-01",
        )
        self.assertEqual(st_dup, 200)
        self.assertTrue(res_dup["duplicate"])

        # 7. Original INP untouched; CAE stored strictly under site/cae/ (fixture's empty placeholder untouched)
        self.assertEqual(inp_path.read_bytes(), inp_bytes_before)
        self.assertTrue((self.run_dir / "site" / "cae" / "baseline" / "initial.cae").is_file())
        if (self.base.model_dir / "initial.cae").exists():
            self.assertEqual((self.base.model_dir / "initial.cae").stat().st_size, 0)


if __name__ == "__main__":
    unittest.main()
