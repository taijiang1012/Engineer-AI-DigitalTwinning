"""Contract & T14 tests for M4-B: versions, checkpoints, branching, run switch, compare, staged geometry."""

import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from unittest.mock import patch
import http.server
import importlib.util
import threading

ROOT = Path(__file__).resolve().parent.parent
PLUGIN_DIR = Path.home() / "Downloads/python/Engineer-AI-DigitalTwinning"

spec = importlib.util.spec_from_file_location(
    "smartbridge_connector", ROOT / "public" / "abaqus" / "smartbridge_connector.py"
)
connector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(connector)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _inp_text(e_val: float, deck_x2: float = 10.0) -> str:
    return f"""** Synthetic test bridge
*HEADING
Test Bridge
*NODE
1, 0.0, 0.0, 0.0
2, {deck_x2}, 0.0, 0.0
3, 20.0, 0.0, 0.0
*ELEMENT, TYPE=B31, ELSET=DECK
1, 1, 2
2, 2, 3
*MATERIAL, NAME=C40
*ELASTIC
{e_val}, 0.2
*DENSITY
2400.0
*BEAM SECTION, ELSET=DECK, MATERIAL=C40, SECTION=RECT
1.0, 1.0
0.0, 0.0, 1.0
*BOUNDARY
1, 1, 6
*STEP, NAME=FREQ
*FREQUENCY, EIGENSOLVER=LANCZOS
5,
*END STEP
"""


def _build_json(components: dict, title: str = "Test Bridge") -> dict:
    return {
        "schema": "inpgen-build-v1",
        "title": title,
        "up": "z",
        "components": components,
    }


def _create_synthetic_task(root: Path, task_id: str = "sb-fem-0000000000b1", run_id: str = "R20261229-100000"):
    task_dir = root / task_id
    ws_dir = task_dir / "workspace"
    run_dir = ws_dir / "runs" / run_id
    for sub in ("inputs", "ledger", "model", "results", "dashboard", ".fem", "checkpoints", "logs", "work"):
        (run_dir / sub).mkdir(parents=True, exist_ok=True)
    (task_dir / "inputs").mkdir(parents=True, exist_ok=True)
    (run_dir / "inputs" / "description.txt").write_text("Test bridge description.\n", encoding="utf-8")

    # Workspace file
    (ws_dir / "fem-workspace.json").write_text(json.dumps({
        "name": task_id,
        "created": "2026-12-29T10:00:00",
        "runs": [{"id": run_id, "created": "2026-12-29T10:00:00", "label": "main", "mode": "collab", "scope": "model"}],
        "active_run": run_id,
        "language": "zh",
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    (ws_dir / ".fem").mkdir(parents=True, exist_ok=True)
    (ws_dir / ".fem" / "active_run").write_text(run_id, encoding="utf-8")

    # Run state (completed so branch/switch are allowed initially)
    (run_dir / ".fem" / "state.json").write_text(json.dumps({
        "run_id": run_id,
        "state": "completed",
        "stage": 2,
        "step": "建模完成",
        "mode": "collab",
        "scope": "model",
        "last_checkpoint": "CP02",
        "updated": "2026-12-29T10:15:00",
        "history": [],
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    # Ledger evidence.json
    (run_dir / "ledger" / "evidence.json").write_text(json.dumps({
        "project": {
            "run_id": run_id,
            "mode": "collab",
            "scope": "model",
            "stage": 2,
            "verdict": "pending",
        },
        "assumptions": [{"id": "A1", "text": "test assumption"}],
        "requirements": [],
        "checks": [],
        "parameters": [],
        "issues": [],
        "options": [],
        "questions": [],
        "decisions": [{"id": "D1", "text": "keep initial deck"}],
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    (run_dir / "ledger" / "interaction_log.jsonl").write_text(
        json.dumps({"t": "2026-12-29T10:05:00", "event": "checkpoint", "actor": "claude", "id": "CP01"}) + "\n",
        encoding="utf-8",
    )

    # Current model files
    cur_inp = run_dir / "model" / "initial.inp"
    cur_inp.write_text(_inp_text(3.8e10, 11.0), encoding="utf-8")
    (run_dir / "model" / "params.json").write_text(json.dumps({
        "materials": {"C40": {"E": 3.8e10, "nu": 0.2}},
        "deck_x2": 11.0,
    }, indent=2), encoding="utf-8")
    (run_dir / "model" / "initial.build.json").write_text(json.dumps(_build_json({
        "DECK": {"elset": "DECK", "element": "B31", "material": "C40", "n_elements": 2,
                 "geometry": [{"points": [[0, 0, 0], [11, 0, 0], [20, 0, 0]], "elements": 2}]},
        "PIER": {"elset": "PIER", "element": "B31", "material": "C40", "n_elements": 1,
                 "geometry": [{"points": [[11, 0, -5], [11, 0, 0]], "elements": 1}]},
    })), encoding="utf-8")

    # Checkpoint CP01
    cp1 = run_dir / "checkpoints" / "CP01-cp"
    (cp1 / "model").mkdir(parents=True, exist_ok=True)
    (cp1 / "model" / "initial.inp").write_text(_inp_text(3.5e10, 10.0), encoding="utf-8")
    (cp1 / "model" / "params.json").write_text(json.dumps({
        "materials": {"C40": {"E": 3.5e10, "nu": 0.2}},
        "deck_x2": 10.0,
    }, indent=2), encoding="utf-8")
    (cp1 / "model" / "initial.build.json").write_text(json.dumps(_build_json({
        "DECK": {"elset": "DECK", "element": "B31", "material": "C40", "n_elements": 2,
                 "geometry": [{"points": [[0, 0, 0], [10, 0, 0], [20, 0, 0]], "elements": 2}]},
    })), encoding="utf-8")
    shutil.copy2(run_dir / "ledger" / "evidence.json", cp1 / "evidence.json")
    (cp1 / "manifest.json").write_text(json.dumps({
        "id": "CP01",
        "dir": "CP01-cp",
        "label": "Initial model",
        "note": "before pier",
        "t": "2026-12-29T10:05:00",
        "by": "claude",
        "stage": 2,
        "step": "初版建模",
        "state": "running",
        "log_lines": 1,
        "params": {"materials": {"C40": {"E": 3.5e10, "nu": 0.2}}, "deck_x2": 10.0},
        "results": [],
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    # Checkpoint CP02 (modified DECK + added PIER)
    cp2 = run_dir / "checkpoints" / "CP02-cp"
    (cp2 / "model").mkdir(parents=True, exist_ok=True)
    shutil.copy2(cur_inp, cp2 / "model" / "initial.inp")
    shutil.copy2(run_dir / "model" / "params.json", cp2 / "model" / "params.json")
    shutil.copy2(run_dir / "model" / "initial.build.json", cp2 / "model" / "initial.build.json")
    shutil.copy2(run_dir / "ledger" / "evidence.json", cp2 / "evidence.json")
    (cp2 / "manifest.json").write_text(json.dumps({
        "id": "CP02",
        "dir": "CP02-cp",
        "label": "With pier",
        "note": "added pier",
        "t": "2026-12-29T10:12:00",
        "by": "claude",
        "stage": 2,
        "step": "补充桥墩",
        "state": "completed",
        "log_lines": 1,
        "params": {"materials": {"C40": {"E": 3.8e10, "nu": 0.2}}, "deck_x2": 11.0},
        "results": [],
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    # Site snapshot
    snap_dir = run_dir / "site" / "snapshots" / "20261229T151000Z-aaaa1111"
    snap_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(cp1 / "model" / "initial.inp", snap_dir / "initial.inp")
    (snap_dir / "meta.json").write_text(json.dumps({
        "id": "20261229T151000Z-aaaa1111",
        "created": "2026-12-29T15:10:00Z",
        "reason": "pre_submit",
        "model_file": "initial.inp",
        "model_sha256": _sha256_file(snap_dir / "initial.inp"),
    }), encoding="utf-8")

    # Calibration round (unsolved)
    rnd_dir = run_dir / "site" / "calibration" / "rounds" / "R001"
    rnd_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(cp2 / "model" / "initial.inp", rnd_dir / "R001.inp")
    (rnd_dir / "params.json").write_text(json.dumps({
        "materials": {"C40": {"E": 3.9e10, "nu": 0.2}}, "deck_x2": 11.0
    }), encoding="utf-8")
    (rnd_dir / "round.json").write_text(json.dumps({
        "round_id": "R001",
        "label": "Try higher E",
        "created": "2026-12-29T15:20:00Z",
        "status": "built",
        "inp_file": "R001.inp",
        "model_sha256": _sha256_file(rnd_dir / "R001.inp"),
    }), encoding="utf-8")

    return task_dir, ws_dir, run_dir


class TestVersionsAndBranching(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="sb-m4-ver-"))
        self.task_id = "sb-fem-0000000000b1"
        self.run_id = "R20261229-100000"
        self.task_dir, self.ws_dir, self.run_dir = _create_synthetic_task(self.tmp, self.task_id, self.run_id)
        self.token = "test-secret-key-m4b"
        self.token_hash = hashlib.sha256(self.token.encode("utf-8")).hexdigest()

        self._orig_fem_tasks = connector.FEM_TASKS
        self._orig_assistant = connector.ASSISTANT
        self._orig_token = connector.TOKEN
        self._orig_address = connector.ADDRESS
        self._orig_origin = connector.ORIGIN
        self._orig_fem_plugin = connector.fem_plugin
        self._orig_python_for_fem = connector.python_for_fem

        connector.FEM_TASKS = self.tmp
        connector.ASSISTANT = True
        connector.TOKEN = self.token
        connector.ORIGIN = "http://127.0.0.1:4173"
        if PLUGIN_DIR.is_dir():
            connector.fem_plugin = lambda: str(PLUGIN_DIR)
        connector.python_for_fem = lambda: sys.executable

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), connector.Handler)
        self.port = self.server.server_address[1]
        connector.ADDRESS = ("127.0.0.1", self.port)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        connector.FEM_TASKS = self._orig_fem_tasks
        connector.ASSISTANT = self._orig_assistant
        connector.TOKEN = self._orig_token
        connector.ADDRESS = self._orig_address
        connector.ORIGIN = self._orig_origin
        connector.fem_plugin = self._orig_fem_plugin
        connector.python_for_fem = self._orig_python_for_fem
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _req(self, method: str, path: str, body=None, token=None):
        headers = {"Origin": "http://127.0.0.1:4173"}
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        elif token is None:
            headers["Authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            data = json.dumps(body, allow_nan=True).encode("utf-8") if isinstance(body, (dict, list)) else body
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    def test_auth_required(self):
        code, _ = self._req("GET", f"/fem/tasks/versions?task={self.task_id}", token="wrong-key")
        self.assertEqual(code, 403)

    def test_versions_list_and_staged_geometry_diff(self):
        code, data = self._req("GET", f"/fem/tasks/versions?task={self.task_id}&run={self.run_id}")
        self.assertEqual(code, 200)
        kinds = {it["kind"] for it in data["items"]}
        self.assertEqual(kinds, {"checkpoint", "snapshot", "round", "current"})
        self.assertFalse(data["singleStageOnly"])
        self.assertGreaterEqual(len(data["stagedGeometries"]), 2)
        # Second stage (CP02) adds PIER and modifies DECK compared to CP01
        cp2_stage = next(s for s in data["stagedGeometries"] if s["id"] == "CP02")
        self.assertIn("PIER", cp2_stage["diffFromPrevious"]["added"])
        modified_ids = [m["id"] for m in cp2_stage["diffFromPrevious"]["modified"]]
        self.assertIn("DECK", modified_ids)
        # Convergence keeps unsolved round with null error/mac
        self.assertEqual(len(data["convergence"]), 1)
        self.assertIsNone(data["convergence"][0]["maxAbsErrorPct"])
        self.assertIsNone(data["convergence"][0]["minMac"])

    def test_compare_unsolved_versions(self):
        q = urllib.parse.urlencode({"task": self.task_id, "a": "CP01", "b": "CP02", "run": self.run_id})
        code, data = self._req("GET", f"/fem/tasks/versions/compare?{q}")
        self.assertEqual(code, 200)
        self.assertFalse(data["modal"]["solvedA"])
        self.assertFalse(data["modal"]["solvedB"])
        self.assertEqual(data["modal"]["statusLabel"], "未求解")
        self.assertTrue(data["paramsAvailable"])
        self.assertGreaterEqual(len(data["paramDiff"]), 1)
        self.assertTrue(data["componentDiffAvailable"])
        self.assertIn("PIER", data["componentDiff"]["added"])
        self.assertTrue(data["inpAvailable"])
        # Nine checks must NOT be pass when unsolved
        for chk in data["nineChecks"]:
            self.assertEqual(chk["statusA"], "not_solved")
            self.assertEqual(chk["statusB"], "not_solved")

    def _solve(self, model_sha, freqs, swap=False):
        spec_b = importlib.util.spec_from_file_location("batch_fixture", ROOT / "scripts" / "check-connector-batch.py")
        fx = importlib.util.module_from_spec(spec_b)
        spec_b.loader.exec_module(fx)
        fx.TASK_ID, fx.RUN_ID = self.task_id, self.run_id
        raw = fx.make_result_zip(model_sha, freqs, swap_12=swap)
        return connector.fem_store_results(self.task_id, self.run_id, io.BytesIO(raw), len(raw), label="t")

    def test_compare_solved_versions_tracks_shapes_not_mode_numbers(self):
        cp1 = _sha256_file(self.run_dir / "checkpoints" / "CP01-cp" / "model" / "initial.inp")
        cur = _sha256_file(self.run_dir / "model" / "initial.inp")
        # CP01's result was uploaded while CP01 was the working model.
        model = self.run_dir / "model" / "initial.inp"
        working = model.read_bytes()
        model.write_bytes((self.run_dir / "checkpoints" / "CP01-cp" / "model" / "initial.inp").read_bytes())
        self._solve(cp1, {1: 2.0, 2: 5.0, 3: 9.0})
        model.write_bytes(working)
        self._solve(cur, {1: 2.2, 2: 5.5, 3: 9.0}, swap=True)  # modes 1 and 2 trade places
        data = connector.fem_versions_compare(self.task_dir.name, "CP01", "current", run=self.run_dir.name)
        self.assertEqual(data["modal"]["alignmentMethod"], "mac_tracking")
        pairs = {(r["modeA"], r["modeB"], round(r["deltaPct"], 2)) for r in data["modal"]["rows"]}
        self.assertEqual(pairs, {(1, 2, 10.0), (2, 1, 10.0), (3, 3, 0.0)})
        self.assertEqual((data["modal"]["unmatchedA"], data["modal"]["unmatchedB"]), ([], []))
        # The working model is the baseline, so its nine checks are read; CP01 has none.
        self.assertEqual(data["checksB"]["status"], "checked")
        self.assertEqual(data["checksA"]["status"], "not_checked")
        self.assertTrue(any(c["statusB"] for c in data["nineChecks"]))
        items = connector.fem_versions_list(self.task_dir.name, run=self.run_dir.name)["items"]
        self.assertEqual(items[-1]["id"], "current")

    def test_branch_real_flow_t14_and_idempotency(self):
        if not (PLUGIN_DIR / "tools" / "flow.py").is_file():
            self.skipTest("Plugin flow.py not present")
        orig_ledger_sha = _sha256_file(self.run_dir / "ledger" / "evidence.json")
        orig_model_sha = _sha256_file(self.run_dir / "model" / "initial.inp")

        body = {
            "task": self.task_id,
            "run": self.run_id,
            "checkpoint": "CP01",
            "label": "alt-test",
            "idempotencyKey": "idem-branch-t14-001",
        }
        code, res = self._req("POST", "/fem/tasks/branch", body)
        self.assertEqual(code, 200, res)
        self.assertTrue(res["ok"])
        self.assertFalse(res["duplicate"])
        self.assertTrue(res["originalUnchanged"])
        self.assertEqual(res["integrityCheck"]["added"], [])
        self.assertEqual(res["integrityCheck"]["removed"], [])
        self.assertTrue(set(res["integrityCheck"]["modified"]).issubset({"ledger/interaction_log.jsonl"}))
        self.assertFalse(res["activated"])
        new_run = res["newRunId"]
        self.assertTrue(new_run)

        # Original files & active_run unchanged
        self.assertEqual(_sha256_file(self.run_dir / "ledger" / "evidence.json"), orig_ledger_sha)
        self.assertEqual(_sha256_file(self.run_dir / "model" / "initial.inp"), orig_model_sha)
        ws = json.loads((self.ws_dir / "fem-workspace.json").read_text(encoding="utf-8"))
        self.assertEqual(ws["active_run"], self.run_id)

        # Branch exists and is independent
        branch_dir = self.ws_dir / "runs" / new_run
        self.assertTrue((branch_dir / "ledger" / "evidence.json").is_file())
        branch_led = json.loads((branch_dir / "ledger" / "evidence.json").read_text(encoding="utf-8"))
        self.assertEqual(branch_led["project"]["parent_run"], self.run_id)
        self.assertEqual(branch_led["project"]["from_checkpoint"], "CP01")
        # Modifying branch model does NOT affect original
        (branch_dir / "model" / "initial.inp").write_text(_inp_text(4.2e10, 10.0), encoding="utf-8")
        self.assertEqual(_sha256_file(self.run_dir / "model" / "initial.inp"), orig_model_sha)

        # Duplicate click returns duplicate=True and creates no second run
        run_count_before = len(ws["runs"])
        code2, res2 = self._req("POST", "/fem/tasks/branch", body)
        self.assertEqual(code2, 200)
        self.assertTrue(res2["duplicate"])
        self.assertEqual(res2["newRunId"], new_run)
        ws2 = json.loads((self.ws_dir / "fem-workspace.json").read_text(encoding="utf-8"))
        self.assertEqual(len(ws2["runs"]), run_count_before)

        # Switch run requires confirmation
        code_no_conf, _ = self._req("POST", "/fem/tasks/runs/switch", {"task": self.task_id, "run": new_run, "confirmed": False})
        self.assertEqual(code_no_conf, 400)

        # Switch run succeeds when confirmed & idle
        code_sw, res_sw = self._req("POST", "/fem/tasks/runs/switch", {"task": self.task_id, "run": new_run, "confirmed": True})
        self.assertEqual(code_sw, 200, res_sw)
        self.assertEqual(res_sw["activeRun"], new_run)
        ws3 = json.loads((self.ws_dir / "fem-workspace.json").read_text(encoding="utf-8"))
        self.assertEqual(ws3["active_run"], new_run)

    def test_refuses_branch_and_switch_while_running(self):
        st_file = self.run_dir / ".fem" / "state.json"
        st = json.loads(st_file.read_text(encoding="utf-8"))
        st["state"] = "running"
        st_file.write_text(json.dumps(st), encoding="utf-8")

        code, res = self._req("POST", "/fem/tasks/branch", {
            "task": self.task_id,
            "run": self.run_id,
            "checkpoint": "CP01",
            "idempotencyKey": "idem-running-001",
        })
        self.assertEqual(code, 409)
        self.assertEqual(res.get("code"), "run_active")

        code2, res2 = self._req("POST", "/fem/tasks/runs/switch", {
            "task": self.task_id,
            "run": self.run_id,
            "confirmed": True,
        })
        self.assertEqual(code2, 409)
        self.assertEqual(res2.get("code"), "run_active")

    def test_rejects_nan_json(self):
        raw = b'{"task":"sb-fem-0000000000b1","run":"R20261229-100000","checkpoint":"CP01","idempotencyKey":"idem-nan-001","extra":NaN}'
        code, _ = self._req("POST", "/fem/tasks/branch", raw)
        self.assertEqual(code, 400)


if __name__ == "__main__":
    unittest.main(verbosity=2)
