"""Contract tests for M3-C: INP diff audit, attribution, F63 reasons, Stop C & final delivery."""

import hashlib
import http.server
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error
import urllib.parse
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location(
    "smartbridge_connector", ROOT / "public" / "abaqus" / "smartbridge_connector.py"
)
connector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(connector)


BASE_INP = """** Synthetic bridge model for Stop C tests
*HEADING
Bridge <script>alert(1)</script>
*NODE
1, 0.0, 0.0, 0.0
2, 10.0, 0.0, 0.0
3, 20.0, 0.0, 0.0
*ELEMENT, TYPE=B31, ELSET=DECK
1, 1, 2
2, 2, 3
*MATERIAL, NAME=C40
*ELASTIC
3.5e10, 0.2
*DENSITY
2400.0
*BEAM SECTION, ELSET=DECK, MATERIAL=C40, SECTION=RECT
1.0, 1.0
0.0, 0.0, 1.0
*SPRING, ELSET=SPR1
1, 1
1.0e6
*MASS, ELSET=M1
1000.0
*BOUNDARY
1, 1, 6
*STEP, NAME=FREQ
*FREQUENCY, EIGENSOLVER=LANCZOS
10,
*END STEP
"""

BUILD_SCRIPT = """import json, pathlib, sys
params_path, job_name = sys.argv[1], sys.argv[2]
p = json.loads(pathlib.Path(params_path).read_text(encoding="utf-8"))
E = p["materials"]["C40"]["E"]
K = p["spring_k"]
x2 = p["x2"]
inp = f'''** Synthetic bridge model for Stop C tests
*HEADING
Bridge <script>alert(1)</script>
*NODE
1, 0.0, 0.0, 0.0
2, {x2}, 0.0, 0.0
3, 20.0, 0.0, 0.0
*ELEMENT, TYPE=B31, ELSET=DECK
1, 1, 2
2, 2, 3
*MATERIAL, NAME=C40
*ELASTIC
{E}, 0.2
*DENSITY
2400.0
*BEAM SECTION, ELSET=DECK, MATERIAL=C40, SECTION=RECT
1.0, 1.0
0.0, 0.0, 1.0
*SPRING, ELSET=SPR1
1, 1
{K}
*MASS, ELSET=M1
1000.0
*BOUNDARY
1, 1, 6
*STEP, NAME=FREQ
*FREQUENCY, EIGENSOLVER=LANCZOS
10,
*END STEP
'''
pathlib.Path(f"{job_name}.inp").write_text(inp, encoding="utf-8")
pathlib.Path(f"{job_name}.build.json").write_text(json.dumps({"job": job_name}), encoding="utf-8")
"""


class StopCTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="sb_stopc_test_"))
        self.orig_tasks = connector.FEM_TASKS
        self.orig_task_port = connector.fem_task_port
        self.orig_request = connector.fem_request
        connector.FEM_TASKS = self.tmp
        connector.fem_task_port = lambda _task, create=False: 19999
        self.task = "sb-fem-0123456789ab"
        self.run_id = "R20261229-000001"
        self.run_dir = self.tmp / self.task / "workspace" / "runs" / self.run_id
        self.model_dir = self.run_dir / "model"
        (self.run_dir / "ledger").mkdir(parents=True)
        (self.run_dir / "work").mkdir(parents=True)
        (self.run_dir / ".fem").mkdir(parents=True)
        self.model_dir.mkdir(parents=True)
        (self.run_dir / "workspace" / "fem-workspace.json").parent.mkdir(parents=True, exist_ok=True)
        (self.tmp / self.task / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"active_run": self.run_id}), encoding="utf-8"
        )
        (self.run_dir / ".fem" / "state.json").write_text(
            json.dumps({"state": "waiting", "stage": 5}), encoding="utf-8"
        )

        # Malicious bridge name to test HTML escaping
        self.ledger = {
            "project": {"name": "Test<script>alert('xss')</script>Bridge"},
            "questions": [
                {"id": "Q1", "status": "answered", "text": "Use C40?", "answered_by": "D1"},
                {"id": "Q2", "status": "answered", "text": "AI proxy q?", "answered_by": "D2"},
            ],
            "decisions": [
                {"id": "D1", "question": "Q1", "choice": "yes", "by": "engineer", "created": "2026-12-29T10:00:00Z"},
                {"id": "D2", "question": "Q2", "choice": "yes", "by": "claude", "text": "【AI 代答】default", "created": "2026-12-29T10:01:00Z"},
            ],
        }
        (self.run_dir / "ledger" / "evidence.json").write_text(
            json.dumps(self.ledger, ensure_ascii=False), encoding="utf-8"
        )

        self.base_params = {"materials": {"C40": {"E": 3.5e10}}, "spring_k": 1.0e6, "x2": 10.0, "_units": "m-kg-s"}
        (self.model_dir / "params.json").write_text(json.dumps(self.base_params), encoding="utf-8")
        (self.model_dir / "build_model.py").write_text(BUILD_SCRIPT, encoding="utf-8")
        (self.model_dir / "initial.inp").write_text(BASE_INP, encoding="utf-8")
        (self.model_dir / "initial.build.json").write_text(json.dumps({"ok": True}), encoding="utf-8")
        # Intentionally place a 0-byte .cae to prove empty files are NEVER included
        (self.model_dir / "initial.cae").write_bytes(b"")

        self.notes = []
        self.fail_note = False

        def fake_request(path, body=None, port=None, raw=None, headers=None, timeout=4):
            if path == "/api/note":
                if self.fail_note:
                    raise connector.FemHostError("Simulated /api/note failure")
                self.notes.append(body)
                return {"ok": True}
            return {"ok": True}

        connector.fem_request = fake_request

    def tearDown(self):
        connector.FEM_TASKS = self.orig_tasks
        connector.fem_task_port = self.orig_task_port
        connector.fem_request = self.orig_request
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _seed_holdout(self, secret_hz=7.314159):
        measured = {
            "schema": "smartbridge-measured-v1",
            "modes": [
                {"label": "V1", "type": "vertical", "frequency": 1.25, "std": 0.01, "shape": None},
                {"label": "H1", "type": "vertical", "frequency": secret_hz, "std": 0.02, "shape": None},
            ],
            "units_length": "m",
            "source_name": "meas.json",
        }
        meas_res = connector.fem_cal_store_measured({"task": self.task, "run": self.run_id, "measured": measured})
        plan = {
            "task": self.task,
            "run": self.run_id,
            "expected_plan_id": None,
            "modes": [
                {"label": "V1", "role": "required", "freq_tol_pct": 5, "freq_op": "<", "mac_min": 0.8, "mac_op": ">"},
                {"label": "H1", "role": "holdout", "freq_tol_pct": 5, "freq_op": "<", "mac_min": 0.8, "mac_op": ">"},
            ],
            "locked_params": [],
            "visible_before_freeze": ["V1"],
        }
        connector.fem_cal_freeze_plan(plan)
        return meas_res

    def _create_round(self, rid, new_inp, new_params, changes):
        base_sha = connector.fem_sha256_file(self.model_dir / "initial.inp")
        rdir = self.run_dir / "site" / "calibration" / "rounds" / rid
        rdir.mkdir(parents=True, exist_ok=True)
        (rdir / f"{rid}.inp").write_text(new_inp, encoding="utf-8")
        (rdir / "params.json").write_text(json.dumps(new_params), encoding="utf-8")
        (rdir / f"{rid}.build.json").write_text(json.dumps({"round": rid}), encoding="utf-8")
        rnd = {
            "round_id": rid,
            "job_name": rid,
            "parent": {"kind": "model", "id": "baseline", "model_file": "initial.inp", "model_sha256": base_sha},
            "model_sha256": connector.fem_sha256_file(rdir / f"{rid}.inp"),
            "changes": changes,
            "status": "built",
        }
        (rdir / "round.json").write_text(json.dumps(rnd), encoding="utf-8")
        return rnd

    def _decide(self, **over):
        """Decide on exactly what the status endpoint currently shows."""
        st = connector.fem_stopc_status(self.task, run=self.run_id, version=over.get("version", "baseline"))
        body = {
            "task": self.task, "run": self.run_id, "version": "baseline", "action": "accept",
            "limitations": "baseline only", "acknowledgedItems": [a["id"] for a in st["requiredAcknowledgements"]],
        }
        body.update({k: v for k, v in st["binding"].items() if k != "version"})
        body.update(over)
        return connector.fem_stopc_decide(body)

    def test_manual_edit_beside_a_parameter_is_unexplained(self):
        # E is a recorded change; Poisson's ratio in the same material block was edited by hand.
        new_params = {"materials": {"C40": {"E": 4.0e10}}, "spring_k": 1.0e6, "x2": 10.0, "_units": "m-kg-s"}
        change = [{"path": "materials.C40.E", "old_value": 3.5e10, "new_value": 4.0e10}]
        clean = BASE_INP.replace("3.5e10, 0.2", "40000000000.0, 0.2", 1)
        self._create_round("R001", clean, new_params, change)
        aud = connector.fem_audit_status(self.task, run=self.run_id, version="R001")
        self.assertEqual((aud["totalDiffCount"], aud["unexplainedCount"]), (1, 0), aud["entries"])
        self._create_round("R002", clean.replace("40000000000.0, 0.2", "40000000000.0, 0.3", 1), new_params, change)
        aud = connector.fem_audit_status(self.task, run=self.run_id, version="R002")
        self.assertEqual((aud["totalDiffCount"], aud["unexplainedCount"]), (1, 1), aud["entries"])

    def test_large_diff_is_counted_in_full(self):
        rows = "\n".join(f"{i}, {i}.0, 0.0, 0.0" for i in range(1000, 1700))
        extra = "*NODE, NSET=EXTRA\n" + rows + "\n"
        params = {"materials": {"C40": {"E": 3.5e10}}, "spring_k": 1.0e6, "x2": 10.0, "_units": "m-kg-s"}
        self._create_round("R001", BASE_INP + "\n" + extra, params, [])
        aud = connector.fem_audit_status(self.task, run=self.run_id, version="R001")
        self.assertGreaterEqual(aud["unexplainedCount"], 700)
        self.assertTrue(aud["truncated"])
        self.assertLessEqual(len(aud["entries"]), 500)

    def test_decision_needs_reviewed_binding_and_expires_with_new_verdict(self):
        with self.assertRaises(ValueError):
            connector.fem_stopc_decide({"task": self.task, "run": self.run_id, "version": "baseline",
                                        "action": "repair", "reason": "check supports"})
        self.assertTrue(self._decide()["status"]["accepted"])
        real = connector.fem_credibility_status

        def changed(*a, **k):
            out = json.loads(json.dumps(real(*a, **k)))
            out["items"][0]["status"] = "fail"
            return out

        with patch.object(connector, "fem_credibility_status", changed):
            st = connector.fem_stopc_status(self.task, run=self.run_id, version="baseline")
        self.assertFalse(st["accepted"])
        self.assertIn("credibility_changed", st["engineerDecision"]["invalidationReasons"])

    def test_single_change_detection_and_unclassified(self):
        a = self.tmp / "a.inp"
        a.write_text(BASE_INP, encoding="utf-8")
        sa = connector.fem_parse_inp_summary(a)

        cases = [
            ("nodes", "2, 10.0, 0.0, 0.0", "2, 10.5, 0.0, 0.0"),
            ("springs", "1.0e6", "2.0e6"),
            ("steps", "\n10,\n", "\n15,\n"),
            ("unclassified", "Bridge <script>alert(1)</script>", "Bridge Modified Heading"),
        ]
        for cat, old, new in cases:
            b = self.tmp / f"b_{cat}.inp"
            b.write_text(BASE_INP.replace(old, new, 1), encoding="utf-8")
            sb = connector.fem_parse_inp_summary(b)
            d = connector.fem_diff_inp_summaries(sa, sb)
            self.assertTrue(d["changed"], f"{cat} change must set changed=True")
            self.assertGreater(d["categoryCounts"].get(cat, 0), 0, f"{cat} must appear in categoryCounts")

        # Unknown keyword data line MUST appear in unclassified
        b2 = self.tmp / "b_unknown.inp"
        b2.write_text(BASE_INP + "\n*CUSTOM MAGIC KEYWORD\n42, 99\n", encoding="utf-8")
        d2 = connector.fem_diff_inp_summaries(sa, connector.fem_parse_inp_summary(b2))
        self.assertTrue(d2["changed"])
        self.assertGreater(d2["unclassified"]["changedCount"], 0)

    def test_audit_attribution_and_unexplained_and_caching(self):
        # Change C40.E (explained by rebuild) AND inject an unexplained line
        new_params = {"materials": {"C40": {"E": 4.0e10}}, "spring_k": 1.0e6, "x2": 10.0, "_units": "m-kg-s"}
        new_inp = BASE_INP.replace("3.5e10, 0.2", "40000000000.0, 0.2", 1) + "\n*MYSTERY DATA\n123, 456\n"
        self._create_round(
            "R001", new_inp, new_params,
            [{"path": "materials.C40.E", "old_value": 3.5e10, "new_value": 4.0e10}],
        )

        aud = connector.fem_audit_status(self.task, run=self.run_id, version="R001")
        self.assertGreaterEqual(aud["explainedCount"], 1)
        self.assertGreaterEqual(aud["unexplainedCount"], 1)
        self.assertGreaterEqual(aud["unclassifiedCount"], 1)
        unexp_cats = {e["category"] for e in aud["unexplained"]}
        self.assertIn("unclassified", unexp_cats)
        # Re-run hits SHA cache
        aud2 = connector.fem_audit_status(self.task, run=self.run_id, version="R001")
        self.assertEqual(aud["auditDigest"], aud2["auditDigest"])
        self.assertTrue(any(p["cached"] for p in aud2["paramRuns"]))

    def test_stopc_ack_rules_note_failure_tool_judgment_and_invalidation(self):
        st = connector.fem_stopc_status(self.task, run=self.run_id, version="baseline")
        orig_tool = st["toolJudgment"]["overall"]
        self.assertFalse(st["accepted"])
        self.assertGreater(len(st["requiredAcknowledgements"]), 0)

        # Missing limitations must fail
        with self.assertRaises(ValueError):
            connector.fem_stopc_decide({
                "task": self.task, "run": self.run_id, "version": "baseline",
                "action": "accept", "limitations": "",
                "acknowledgedItems": [a["id"] for a in st["requiredAcknowledgements"]],
            })

        # Missing acks must fail with 409/FemResultMismatch
        with self.assertRaises(connector.FemResultMismatch):
            self._decide(acknowledgedItems=[])

        # /api/note failure must NOT record decision
        self.fail_note = True
        with self.assertRaises(connector.FemHostError):
            self._decide()
        self.assertFalse(connector.fem_stopc_status(self.task, run=self.run_id, version="baseline")["accepted"])

        # Valid accept succeeds and does NOT change tool judgment
        self.fail_note = False
        res = connector.fem_stopc_decide({
            "task": self.task, "run": self.run_id, "version": "baseline",
            "action": "accept", "limitations": "只建模基准，未校准",
            "acknowledgedItems": [a["id"] for a in st["requiredAcknowledgements"]],
            "modelSha256": st["binding"]["modelSha256"],
            "planSha256": st["binding"]["planSha256"],
            "measuredSha256": st["binding"]["measuredSha256"],
            "auditDigest": st["binding"]["auditDigest"],
            "credibilityDigest": st["binding"]["credibilityDigest"],
            "idempotencyKey": "idem-1",
        })
        self.assertTrue(res["ok"])
        self.assertTrue(res["status"]["accepted"])
        self.assertEqual(res["status"]["toolJudgment"]["overall"], orig_tool)
        self.assertEqual(len(self.notes), 1)

        # Idempotent retry does not send another note
        dup = connector.fem_stopc_decide({
            "task": self.task, "run": self.run_id, "version": "baseline",
            "action": "accept", "limitations": "只建模基准，未校准",
            "acknowledgedItems": [a["id"] for a in st["requiredAcknowledgements"]],
            "idempotencyKey": "idem-1",
        })
        self.assertTrue(dup["duplicate"])
        self.assertEqual(len(self.notes), 1)

        # Changing model invalidates acceptance
        (self.model_dir / "initial.inp").write_text(BASE_INP.replace("2400.0", "2450.0", 1), encoding="utf-8")
        st_after = connector.fem_stopc_status(self.task, run=self.run_id, version="baseline")
        self.assertFalse(st_after["accepted"])
        self.assertIn("model_sha256_changed", st_after["engineerDecision"]["invalidationReasons"])

    def _signoff_stopa(self):
        sa = connector.fem_stopa_status(self.task, run=self.run_id)
        connector.fem_stopa_signoff({
            "task": self.task, "run": self.run_id, "action": "approve",
            "comment": "stopa ok", "confirmedAiIds": list(sa["unconfirmedAiIds"]),
            "modelSha256": sa["modelSha256"],
        })

    def test_final_delivery_zip_sha_empty_cae_holdout_and_xss(self):
        secret_hz = 7.314159
        self._signoff_stopa()
        self._seed_holdout(secret_hz=secret_hz)

        # Also plant secret holdout value into evidence.json to test zip-wide redaction
        self.ledger["holdout_note"] = [{"label": "H1", "role": "holdout", "frequency": secret_hz}]
        (self.run_dir / "ledger" / "evidence.json").write_text(
            json.dumps(self.ledger, ensure_ascii=False), encoding="utf-8"
        )

        st = connector.fem_stopc_status(self.task, run=self.run_id, version="baseline")
        self._decide(limitations="基准未校准")

        pkg = connector.fem_build_final_delivery(self.task, run=self.run_id, version="baseline")
        self.assertTrue(pkg["manifest"]["uncalibrated"])
        with pkg["spool"] as sp:
            zbytes = sp.read()

        with zipfile.ZipFile(io.BytesIO(zbytes), "r") as zf:
            names = set(zf.namelist())
            # Baseline-only must NOT fabricate final/
            self.assertFalse(any(n.startswith("final/") for n in names))
            # Empty CAE must NOT be included
            self.assertFalse(any(n.endswith(".cae") for n in names))

            manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
            self.assertTrue(manifest["holdout_redacted"])
            for f in manifest["files"]:
                if f["available"]:
                    data = zf.read(f["path"])
                    self.assertEqual(len(data), f["size"], f"size mismatch for {f['path']}")
                    self.assertEqual(hashlib.sha256(data).hexdigest(), f["sha256"], f"sha256 mismatch for {f['path']}")
                else:
                    self.assertTrue(f["missing_reason"])

            # Verify zero holdout leak across the ENTIRE zip
            for n in names:
                content = zf.read(n).decode("utf-8", errors="ignore")
                self.assertNotIn(str(secret_hz), content, f"Holdout frequency leaked in {n}")

            # Verify report.html escapes malicious script tag and has no external links
            html = zf.read("report.html").decode("utf-8")
            self.assertNotIn("<script>alert(", html)
            self.assertIn("&lt;script&gt;", html)
            self.assertNotIn("http://", html)
            self.assertNotIn("https://", html)

        # Per-item download allows manifest file and rejects traversal / unavailable
        one = connector.fem_build_final_delivery(self.task, run=self.run_id, version="baseline", file_param="SUMMARY.md")
        self.assertEqual(one["mode"], "file")
        self.assertIn("未校准".encode("utf-8"), one["bytes"])
        with self.assertRaises(FileNotFoundError):
            connector.fem_build_final_delivery(self.task, run=self.run_id, version="baseline", file_param="../secret")
        with self.assertRaises(FileNotFoundError):
            connector.fem_build_final_delivery(self.task, run=self.run_id, version="baseline", file_param="cae/initial.cae")


if __name__ == "__main__":
    unittest.main()
