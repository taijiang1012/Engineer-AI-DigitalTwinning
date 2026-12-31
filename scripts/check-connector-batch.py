"""Tests for M3-B multi-parameter perturbation batch, sensitivity, collinearity, and run_batch.py.

Uses temporary directories, a small analytical beam fixture (f ~ sqrt(E / rho)),
and a fake abaqus executable to verify run_batch.py end-to-end and resume behavior.
Never touches ~/SmartBridge-FEM or ports 4278/8790.
"""

import hashlib
import http.client
from http.server import BaseHTTPRequestHandler
import io
import json
import math
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
import smartbridge_connector as connector

ORIGIN = connector.ORIGIN
SECRET = "ef" * 32
TASK_ID = "sb-fem-abcdef012345"
RUN_ID = "run-20261229-m3b"
HOLDOUT_SECRET_HZ = 17.654321

BUILD_SCRIPT = """import json, sys
params = json.load(open(sys.argv[1], encoding="utf-8"))
job = sys.argv[2]
E = params["materials"]["C40"]["E"]
rho = params["materials"]["C40"]["rho"]
k_fail = params.get("fail_trigger", 0.0)
if k_fail > 1.01:
    sys.stderr.write("intentional single-sample build failure\\n")
    sys.exit(7)
text = f\"\"\"** analytical beam fixture
*Heading
M3B analytical beam
*Node
1, 0, 0, 0
2, 25, 0, 0
3, 50, 0, 0
4, 75, 0, 0
5, 100, 0, 0
*Element, type=B31, elset=DECK
1, 1, 2
2, 2, 3
3, 3, 4
4, 4, 5
*Beam Section, elset=DECK, material=C40, section=RECT
1., 1.
*Material, name=C40
*Elastic
{E:.6e}, 0.2000
*Density
{rho:.4f}
*Spring, elset=EDGE
2
{params.get("spring_edge", 0.0):.6e}
{k_fail:.6e}
*Boundary
1, 1, 6
*Step
*Frequency, eigensolver=Lanczos
5,
*End Step
\"\"\"
open(f"{job}.inp", "w", encoding="utf-8").write(text)
json.dump({"file": f"{job}.inp", "build_script": "build_model.py"}, open(f"{job}.build.json", "w", encoding="utf-8"))
"""

BASE_PARAMS = {
    "_units": "m-kg-s",
    "materials": {"C40": {"E": 3.0e10, "rho": 2400.0, "nu": 0.2}},
    "spring_edge": 100.0,
    "fail_trigger": 1.0,
}

NODES = {
    ("DECK", 1): (0.0, 0.0, 0.0),
    ("DECK", 2): (25.0, 0.0, 0.0),
    ("DECK", 3): (50.0, 0.0, 0.0),
    ("DECK", 4): (75.0, 0.0, 0.0),
    ("DECK", 5): (100.0, 0.0, 0.0),
}

BASE_SHAPES = {
    1: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 0, 0.7), ("DECK", 3): (0, 0, 1.0), ("DECK", 4): (0, 0, 0.7), ("DECK", 5): (0, 0, 0)},
    2: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 0, 1.0), ("DECK", 3): (0, 0, 0.0), ("DECK", 4): (0, 0, -1.0), ("DECK", 5): (0, 0, 0)},
    3: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 1.0, 0), ("DECK", 3): (0, 0.5, 0), ("DECK", 4): (0, 1.0, 0), ("DECK", 5): (0, 0, 0)},
}

BASE_FREQS = {1: 2.0, 2: 5.0, 3: HOLDOUT_SECRET_HZ}

MEASURED_PAYLOAD = {
    "schema": "smartbridge-measured-v1",
    "units_length": "m",
    "source_name": "beam.json",
    "modes": [
        {
            "label": "V1",
            "type": "vertical",
            "frequency": 2.0,
            "std": None,
            "shape": [
                {"sensor": "S1", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.7},
                {"sensor": "S2", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 1.0},
                {"sensor": "S3", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.7},
            ],
        },
        {
            "label": "V2",
            "type": "vertical",
            "frequency": 5.0,
            "std": None,
            "shape": [
                {"sensor": "S1", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 1.0},
                {"sensor": "S2", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.0},
                {"sensor": "S3", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": -1.0},
            ],
        },
        {
            "label": "H1",
            "type": "lateral",
            "frequency": HOLDOUT_SECRET_HZ,
            "std": None,
            "shape": [
                {"sensor": "S1", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Y", "value": 1.0},
                {"sensor": "S2", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Y", "value": 0.5},
                {"sensor": "S3", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Y", "value": 1.0},
            ],
        },
    ],
}


def make_result_zip(model_sha256, freqs, shapes=None, rf_ratio=1.0, swap_12=False):
    shapes = shapes or BASE_SHAPES
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps({
            "schema": "smartbridge-results-v1",
            "task": TASK_ID,
            "run": RUN_ID,
            "model_sha256": model_sha256,
            "units": "m-kg-s",
            "rf_z_over_weight": rf_ratio,
        }).encode("utf-8"))
        # Optionally swap mode numbers 1 & 2 to prove MAC tracking (not mode-number tracking!)
        order = sorted(freqs.keys())
        f_rows = ["mode_number,frequency_hz"]
        s_rows = ["mode_number,instance_name,node_label,u1,u2,u3"]
        for m in order:
            out_m = (2 if m == 1 else (1 if m == 2 else m)) if swap_12 else m
            f_rows.append(f"{out_m},{freqs[m]:.8f}")
            for (inst, lbl), (u1, u2, u3) in sorted(shapes[m].items()):
                s_rows.append(f"{out_m},{inst},{lbl},{u1},{u2},{u3}")
        n_rows = ["instance_name,node_label,x,y,z"]
        for (inst, lbl), (x, y, z) in sorted(NODES.items()):
            n_rows.append(f"{inst},{lbl},{x},{y},{z}")
        # Real packages list the static step's empty modal_*.csv files first.
        zf.writestr("results/selfweight/modal_frequencies.csv", "mode_number,frequency_hz\n")
        zf.writestr("results/selfweight/modal_nodes.csv", "instance_name,node_label,x,y,z\nDECK,1,9,9,9\n")
        zf.writestr("results/selfweight/modal_shapes.csv", "mode_number,instance_name,node_label,u1,u2,u3\n")
        zf.writestr("results/modal_frequencies.csv", "\n".join(f_rows).encode("utf-8"))
        zf.writestr("results/modal_nodes.csv", "\n".join(n_rows).encode("utf-8"))
        zf.writestr("results/modal_shapes.csv", "\n".join(s_rows).encode("utf-8"))
    return buf.getvalue()


def make_batch_results_zip(batch_id, base_sha, sample_entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        manifest_entries = []
        for sid, m_sha, status, reason, zbytes in sample_entries:
            arc = None
            if zbytes is not None:
                arc = f"samples/{sid}/results.zip"
                zf.writestr(arc, zbytes)
            manifest_entries.append({
                "sample_id": sid,
                "model_sha256": m_sha,
                "status": status,
                "reason": reason,
                "results_zip": arc,
            })
        zf.writestr("batch_results_manifest.json", json.dumps({
            "schema": "smartbridge-batch-results-v1",
            "task": TASK_ID,
            "run": RUN_ID,
            "batch_id": batch_id,
            "base_model_sha256": base_sha,
            "samples": manifest_entries,
        }).encode("utf-8"))
    return buf.getvalue()


class BatchConnectorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="sb_m3b_test_")
        self.tmp_path = Path(self.tmp.name)
        self.tasks_dir = self.tmp_path / "tasks"
        self.assistant_dir = self.tmp_path / "assistant"
        self.assistant_dir.mkdir(parents=True)
        (self.assistant_dir / "browser.sha256").write_text(hashlib.sha256(SECRET.encode()).hexdigest(), encoding="ascii")
        self.run_dir = (self.tasks_dir / TASK_ID / "workspace" / "runs" / RUN_ID).resolve()
        self.model_dir = self.run_dir / "model"
        self.model_dir.mkdir(parents=True)
        (self.run_dir / "work").mkdir(parents=True)
        (self.run_dir / ".fem").mkdir(parents=True)
        (self.run_dir / "ledger").mkdir(parents=True)
        (self.tasks_dir / TASK_ID / "inputs").mkdir(parents=True, exist_ok=True)
        (self.tasks_dir / TASK_ID / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"active_run": RUN_ID}), encoding="utf-8"
        )
        (self.run_dir / ".fem" / "state.json").write_text(json.dumps({"state": "waiting", "stage": 4}), encoding="utf-8")

        # Fake plugin tools dir
        self.plugin_dir = self.tmp_path / "plugin"
        tools_dir = self.plugin_dir / "tools"
        tools_dir.mkdir(parents=True)
        for tname in connector.FEM_SOLVE_TOOLS:
            (tools_dir / tname).write_text("# stub tool\n", encoding="utf-8")

        (self.model_dir / "params.json").write_text(json.dumps(BASE_PARAMS), encoding="utf-8")
        (self.model_dir / "build_model.py").write_text(BUILD_SCRIPT, encoding="utf-8")
        subprocess.run(
            [sys.executable, str(self.model_dir / "build_model.py"), str(self.model_dir / "params.json"), "initial"],
            cwd=str(self.model_dir),
            check=True,
        )
        self.base_sha = connector.fem_sha256_file(self.model_dir / "initial.inp")

        def _fake_plugin():
            class H(BaseHTTPRequestHandler):
                def do_GET(self):
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(b"{}")
                def do_POST(self):
                    n = int(self.headers.get("Content-Length", "0"))
                    if n:
                        self.rfile.read(n)
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(b'{"ok":true}')
                def log_message(self, *args):
                    pass
            return H

        self.plugin_srv = connector.ThreadingHTTPServer(("127.0.0.1", 0), _fake_plugin())
        self.plugin_port = self.plugin_srv.server_address[1]
        threading.Thread(target=self.plugin_srv.serve_forever, daemon=True).start()

        self.patches = [
            patch.object(connector, "ASSISTANT", True),
            patch.object(connector, "ASSISTANT_DIR", self.assistant_dir),
            patch.object(connector, "FEM_TASKS", self.tasks_dir),
            patch.object(connector, "fem_plugin", return_value=str(self.plugin_dir)),
            patch.object(connector, "fem_task_port", lambda name, create=False: self.plugin_port),
            patch.object(connector, "python_for_fem", return_value=sys.executable),
            patch.object(connector, "ORIGIN", ORIGIN),
        ]
        for p in self.patches:
            p.start()

        self.server = connector.ThreadingHTTPServer(("127.0.0.1", 0), connector.Handler)
        self.port = self.server.server_address[1]
        p_addr = patch.object(connector, "ADDRESS", ("127.0.0.1", self.port))
        p_addr.start()
        self.patches.append(p_addr)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

        # Sign off Stop A, upload measured data, freeze plan (with H1 as holdout), upload base result, evaluate base
        st_sa, res_sa = self._post("/fem/tasks/stopa/signoff", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "basis": "Fixture Stop A approval",
            "modelSha256": self.base_sha,
        })
        self.assertEqual(st_sa, 200, res_sa)
        st_m, res_m = self._post("/fem/tasks/calibration/measured", {"task": TASK_ID, "run": RUN_ID, "measured": MEASURED_PAYLOAD})
        self.assertEqual(st_m, 200, res_m)
        st_p, res_p = self._post("/fem/tasks/calibration/plan", {
            "task": TASK_ID,
            "run": RUN_ID,
            "expected_plan_id": None,
            "measured_sha256": res_m["measured"]["sha256"],
            "modes": [
                {"label": "V1", "role": "required", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
                {"label": "V2", "role": "required", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
                {"label": "H1", "role": "holdout", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
            ],
            "locked_params": ["materials.C40.nu"],
        })
        self.assertEqual(st_p, 200, res_p)
        base_zip = make_result_zip(self.base_sha, BASE_FREQS, rf_ratio=1.0)
        status, data = self._post_bytes(
            f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&label=baseline",
            base_zip,
        )
        self.assertEqual(status, 200, data)
        self.base_ver = data["record"]["version"]
        ev_st, ev_data = self._post("/fem/tasks/calibration/evaluate", {
            "task": TASK_ID, "run": RUN_ID, "result_version": self.base_ver,
        })
        self.assertEqual(ev_st, 200, ev_data)

        # Register uncertain params
        self._post("/fem/tasks/calibration/params", {
            "task": TASK_ID, "run": RUN_ID,
            "path": "materials.C40.E", "kind": "uncertain",
            "lower": 2.0e10, "upper": 4.0e10, "unit": "Pa", "basis": "Material test uncertainty",
        })
        self._post("/fem/tasks/calibration/params", {
            "task": TASK_ID, "run": RUN_ID,
            "path": "materials.C40.rho", "kind": "uncertain",
            "lower": 2000.0, "upper": 2800.0, "unit": "kg/m3", "basis": "Non-structural mass range",
        })
        # Upper bound is 102 -> +5% (105) exceeds bound and must be skipped!
        self._post("/fem/tasks/calibration/params", {
            "task": TASK_ID, "run": RUN_ID,
            "path": "spring_edge", "kind": "uncertain",
            "lower": 90.0, "upper": 102.0, "unit": "N/m", "basis": "Upper bound test",
        })
        # fail_trigger: +5% (1.05) triggers build failure, -5% (0.95) succeeds
        self._post("/fem/tasks/calibration/params", {
            "task": TASK_ID, "run": RUN_ID,
            "path": "fail_trigger", "kind": "uncertain",
            "lower": 0.5, "upper": 1.5, "unit": "-", "basis": "Single sample fail test",
        })

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.plugin_srv.shutdown()
        self.plugin_srv.server_close()
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def _headers(self, extra=None):
        h = {"Authorization": f"Bearer {SECRET}", "Origin": ORIGIN}
        if extra:
            h.update(extra)
        return h

    def _get(self, path):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        conn.request("GET", path, headers=self._headers())
        resp = conn.getresponse()
        raw = resp.read()
        conn.close()
        return resp.status, raw, dict(resp.getheaders())

    def _post(self, path, payload):
        body = json.dumps(payload).encode("utf-8")
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        conn.request("POST", path, body=body, headers=self._headers({
            "Content-Type": "application/json",
            "Content-Length": str(len(body)),
        }))
        resp = conn.getresponse()
        raw = resp.read()
        conn.close()
        return resp.status, json.loads(raw.decode("utf-8"))

    def _post_bytes(self, path, data, headers=None):
        hdrs = self._headers({
            "Content-Type": "application/zip",
            "Content-Length": str(len(data)),
        })
        if headers:
            hdrs.update(headers)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        conn.request("POST", path, body=data, headers=hdrs)
        resp = conn.getresponse()
        raw = resp.read()
        conn.close()
        return resp.status, json.loads(raw.decode("utf-8"))

    def test_batch_design_skip_fail_budget_and_dedup(self):
        # 1. Design with E, rho, spring_edge (+5% out of bounds -> skipped), fail_trigger (+5% build fails)
        st, res = self._post("/fem/tasks/calibration/batches", {
            "task": TASK_ID,
            "run": RUN_ID,
            "base": {"kind": "model", "id": "initial.inp", "model_sha256": self.base_sha},
            "params": ["materials.C40.E", "materials.C40.rho", "spring_edge", "fail_trigger"],
        })
        self.assertEqual(st, 200, res)
        batch = res["batch"]
        self.assertTrue(batch["perturb_is_default"])
        self.assertEqual(batch["perturb_pct"], 5.0)
        # spring_edge '+' skipped
        self.assertEqual(len(batch["skipped_sides"]), 1)
        self.assertEqual(batch["skipped_sides"][0]["param_path"], "spring_edge")
        self.assertEqual(batch["skipped_sides"][0]["side"], "+")
        # fail_trigger '+' failed build, remaining 6 succeeded
        self.assertEqual(batch["build_failed_count"], 1)
        self.assertEqual(batch["sample_count"], 6)
        self.assertEqual(batch["planned_solves"], 6)

        # 2. Budget insufficient (default max_solves=5 < 6 samples) -> 409
        st_bud, res_bud = self._post(f"/fem/tasks/calibration/batches/{batch['batch_id']}/decision", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "reason": "Try approve over budget",
        })
        self.assertEqual(st_bud, 409, res_bud)
        self.assertEqual(res_bud["code"], "budget_insufficient")

        # Update budget to allow 10 solves
        st_u, _ = self._post("/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 10, "max_no_improve": 5, "reason": "Expand for batch",
        })
        self.assertEqual(st_u, 200)

        # 3. Approve succeeds once; duplicate approve returns duplicate=True; conflicting reject returns 409
        st_a1, res_a1 = self._post(f"/fem/tasks/calibration/batches/{batch['batch_id']}/decision", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "reason": "Approve sensitivity batch",
        })
        self.assertEqual(st_a1, 200, res_a1)
        self.assertFalse(res_a1["duplicate"])
        st_a2, res_a2 = self._post(f"/fem/tasks/calibration/batches/{batch['batch_id']}/decision", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "reason": "Duplicate click",
        })
        self.assertEqual(st_a2, 200, res_a2)
        self.assertTrue(res_a2["duplicate"])
        st_r, res_r = self._post(f"/fem/tasks/calibration/batches/{batch['batch_id']}/decision", {
            "task": TASK_ID, "run": RUN_ID, "action": "reject", "reason": "Conflicting reject",
        })
        self.assertEqual(st_r, 409, res_r)

        # Verify batch solve count is counted in budget (6 solves used!)
        st_bget, raw_bget, _ = self._get(f"/fem/tasks/calibration/batches?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(st_bget, 200)
        b_status = json.loads(raw_bget.decode("utf-8"))
        self.assertEqual(b_status["solveCount"], 6)
        self.assertEqual(b_status["batchSolveCount"], 6)

    def test_analytical_beam_sensitivity_collinearity_partial_upload_and_holdout(self):
        self._post("/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 20, "max_no_improve": 5, "reason": "Budget for analytical test",
        })
        st, res = self._post("/fem/tasks/calibration/batches", {
            "task": TASK_ID,
            "run": RUN_ID,
            "base": {"kind": "model", "id": "initial.inp", "model_sha256": self.base_sha},
            "params": ["materials.C40.E", "materials.C40.rho"],
            "perturb_pct": 5.0,
        })
        self.assertEqual(st, 200, res)
        batch = res["batch"]
        bid = batch["batch_id"]
        self.assertEqual(batch["sample_count"], 4)

        st_a, res_a = self._post(f"/fem/tasks/calibration/batches/{bid}/decision", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "reason": "Run E and rho sensitivity",
        })
        self.assertEqual(st_a, 200, res_a)

        # Download batch solve package and verify structure (reuses run_solve.py)
        pkg_st, pkg_bytes, _ = self._get(f"/fem/tasks/calibration/batches/package?task={TASK_ID}&run={RUN_ID}&batch={bid}")
        self.assertEqual(pkg_st, 200)
        with zipfile.ZipFile(io.BytesIO(pkg_bytes), "r") as zf:
            names = set(zf.namelist())
            self.assertIn("run_batch.py", names)
            self.assertIn("run_solve.py", names)
            self.assertIn("batch_manifest.json", names)
            self.assertIn("README-en.txt", names)
            self.assertIn("README-zh.txt", names)
            self.assertEqual(zf.read("run_solve.py"), (ROOT / "public" / "abaqus" / "solve-kit" / "run_solve.py").read_bytes())

        # Analytical frequencies: f_new = f0 * sqrt(E_new / E0) / sqrt(rho_new / rho0)
        sample_zips = {}
        for s in batch["samples"]:
            rel = s["actual_rel_change"]
            if s["param_path"] == "materials.C40.E":
                factor = math.sqrt(1.0 + rel)
                rf = 1.0
            else:
                factor = 1.0 / math.sqrt(1.0 + rel)
                rf = 1.0 + rel  # density changes weight
            freqs = {m: f * factor for m, f in BASE_FREQS.items()}
            # Swap mode numbers 1 & 2 on the first sample to prove MAC tracking!
            sample_zips[s["sample_id"]] = make_result_zip(s["model_sha256"], freqs, rf_ratio=rf, swap_12=(s["sample_id"] == "S001"))

        # Partial upload (first 2 samples only)
        part1 = make_batch_results_zip(bid, self.base_sha, [
            (s["sample_id"], s["model_sha256"], "ok", None, sample_zips[s["sample_id"]])
            for s in batch["samples"][:2]
        ])
        up1_st, up1 = self._post_bytes(
            "/fem/tasks/calibration/batches/results",
            part1,
            headers={"X-Task": TASK_ID, "X-Run": RUN_ID, "X-Batch-Id": bid},
        )
        self.assertEqual(up1_st, 200, up1)
        self.assertEqual(len(up1["stored"]), 2)
        self.assertEqual(len(up1["missingSampleIds"]), 2)

        # Re-upload part1 -> deduplicated!
        dup_st, dup = self._post_bytes(
            "/fem/tasks/calibration/batches/results",
            part1,
            headers={"X-Task": TASK_ID, "X-Run": RUN_ID, "X-Batch-Id": bid},
        )
        self.assertEqual(dup_st, 200, dup)
        self.assertEqual(len(dup["stored"]), 0)
        self.assertEqual(len(dup["duplicates"]), 2)

        # Backfill remaining 2 samples (one via single-sample results.zip, one via batch zip)
        s3, s4 = batch["samples"][2], batch["samples"][3]
        bf1_st, bf1 = self._post_bytes(
            "/fem/tasks/calibration/batches/results",
            sample_zips[s3["sample_id"]],
            headers={"X-Task": TASK_ID, "X-Run": RUN_ID, "X-Batch-Id": bid},
        )
        self.assertEqual(bf1_st, 200, bf1)
        self.assertEqual(bf1["stored"], [s3["sample_id"]])

        bf2_zip = make_batch_results_zip(bid, self.base_sha, [
            (s4["sample_id"], s4["model_sha256"], "ok", None, sample_zips[s4["sample_id"]]),
        ])
        bf2_st, bf2 = self._post_bytes(
            "/fem/tasks/calibration/batches/results",
            bf2_zip,
            headers={"X-Task": TASK_ID, "X-Run": RUN_ID, "X-Batch-Id": bid},
        )
        self.assertEqual(bf2_st, 200, bf2)
        self.assertEqual(bf2["missingSampleIds"], [])

        # Check sensitivity analysis results!
        analysis = bf2["analysis"]
        self.assertTrue(analysis["ready"])
        self.assertEqual(sorted(analysis["effective_modes"]), ["V1", "V2"])
        # Holdout H1 MUST NOT expose numeric values anywhere in analysis JSON
        self.assertEqual(analysis["holdout_hidden_count"], 1)
        self.assertNotIn("H1", analysis["effective_modes"])
        self.assertNotIn(str(HOLDOUT_SECRET_HZ), json.dumps(analysis))

        by_p = {r["path"]: r for r in analysis["parameters"]}
        # Analytical beam: S(E) = +0.5, S(rho) = -0.5 (for small ±5% perturbation, exact central avg ~ ±0.500)
        for m in ("V1", "V2"):
            self.assertAlmostEqual(by_p["materials.C40.E"]["sensitivities"][m], 0.5, delta=0.02)
            self.assertAlmostEqual(by_p["materials.C40.rho"]["sensitivities"][m], -0.5, delta=0.02)
        self.assertAlmostEqual(by_p["materials.C40.rho"]["rf_change_plus"], 0.05, delta=1e-4)

        # Collinearity: E and rho are antiparallel -> cosine ~ -1.0, gamma > 10 (indistinguishable)
        self.assertEqual(len(analysis["pairs"]), 1)
        pair = analysis["pairs"][0]
        self.assertAlmostEqual(pair["cosine"], -1.0, delta=0.02)
        self.assertTrue(pair["indistinguishable"])
        self.assertIn("不可区分", analysis["conclusion_zh"])

    def _design(self, params):
        self._post("/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 20, "max_no_improve": 5, "reason": "test budget",
        })
        st, res = self._post("/fem/tasks/calibration/batches", {
            "task": TASK_ID, "run": RUN_ID, "params": params,
            "base": {"kind": "model", "id": "initial.inp", "model_sha256": self.base_sha},
        })
        self.assertEqual(st, 200, res)
        return res["batch"]

    def _upload(self, batch, raw):
        return self._post_bytes("/fem/tasks/calibration/batches/results", raw, headers={
            "X-Task": TASK_ID, "X-Run": RUN_ID, "X-Batch-Id": batch["batch_id"],
        })

    def test_results_need_approval_and_usable_modes(self):
        batch = self._design(["materials.C40.E"])
        s1, s2 = batch["samples"]
        good = make_result_zip(s1["model_sha256"], BASE_FREQS)
        st, res = self._upload(batch, good)
        self.assertEqual((st, res.get("code")), (409, "batch_not_approved"), res)
        st, res = self._post(f"/fem/tasks/calibration/batches/{batch['batch_id']}/decision", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "reason": "go",
        })
        self.assertEqual(st, 200, res)
        # An empty modal result must be recorded as failed, never as solved.
        st, res = self._upload(batch, make_result_zip(s2["model_sha256"], {}))
        self.assertEqual(st, 200, res)
        self.assertEqual([f["sample_id"] for f in res["failed"]], [s2["sample_id"]])
        self.assertEqual(res["stored"], [])
        st, res = self._upload(batch, good)
        self.assertEqual(res["stored"], [s1["sample_id"]], res)
        self.assertEqual(res["analysis"]["mode_basis"], "plan")
        self.assertEqual(res["analysis"]["effective_modes"], ["V1", "V2"])
        # Same frequencies as the base: the parameter has no effect, which is not collinearity.
        self.assertEqual(res["analysis"]["insensitive_params"], ["materials.C40.E"])

    def test_unmodelled_parameter_is_not_solved(self):
        p = json.loads((self.model_dir / "params.json").read_text(encoding="utf-8"))
        p["unused"] = 10.0
        (self.model_dir / "params.json").write_text(json.dumps(p), encoding="utf-8")
        st, res = self._post("/fem/tasks/calibration/params", {
            "task": TASK_ID, "run": RUN_ID, "path": "unused", "kind": "uncertain",
            "lower": 5.0, "upper": 20.0, "unit": "m", "basis": "not read by the script",
        })
        self.assertEqual(st, 200, res)
        batch = self._design(["unused"])
        self.assertEqual({s["build_status"] for s in batch["samples"]}, {"no_effect"})
        self.assertEqual((batch["planned_solves"], batch["build_failed_count"]), (0, 0))

    def test_calculated_modes_are_not_presented_as_measured(self):
        modal = {"modelSha256": "x", "freqs": {n: float(n) for n in range(1, 31)}}
        tracked, _, basis = connector._fem_cal_batch_mode_map(self.run_dir, modal, None)
        self.assertEqual((basis, len(tracked), next(iter(tracked))), ("calculated", 10, "calc-1"))

    def test_run_batch_reads_real_step_records(self):
        sys.path.insert(0, str(connector.SOLVE_KIT_DIR))
        try:
            import run_batch
        finally:
            sys.path.pop(0)
        steps = [{"step": "modal", "status": "pass"}, {"step": "selfweight", "status": "fail"}]
        self.assertTrue(run_batch._sample_ok_from_manifest({"model_sha256": "a", "steps": steps})[0])
        steps[0]["status"] = "fail"
        self.assertFalse(run_batch._sample_ok_from_manifest({"model_sha256": "a", "steps": steps})[0])

    def test_run_batch_script_fake_abaqus_and_resume(self):
        with tempfile.TemporaryDirectory(prefix="sb_run_batch_test_") as td:
            root = Path(td)
            # Copy unmodified run_solve.py and run_batch.py
            (root / "run_solve.py").write_bytes((ROOT / "public" / "abaqus" / "solve-kit" / "run_solve.py").read_bytes())
            (root / "run_batch.py").write_bytes((ROOT / "public" / "abaqus" / "solve-kit" / "run_batch.py").read_bytes())

            # Track how many times fake abaqus is invoked per sample
            counter_file = root / "abq_calls.log"
            fake_abq = root / "fake_abaqus.py"
            fake_abq.write_text(f"""#!/usr/bin/env python3
import os, sys
from pathlib import Path
cwd = Path(os.getcwd())
if any(a.startswith("information=version") for a in sys.argv[1:]):
    print("Abaqus 2024 (fake)")
    sys.exit(0)
if any("job=" in a for a in sys.argv[1:]):
    with open({str(counter_file)!r}, "a", encoding="utf-8") as cf:
        cf.write(cwd.name + "\\n")
    if cwd.name == "S002":
        print("Simulated solver failure on S002", file=sys.stderr)
        sys.exit(1)
    for a in sys.argv[1:]:
        if a.startswith("job="):
            jname = a.split("=", 1)[1]
            (cwd / (jname + ".sta")).write_text("THE ANALYSIS HAS COMPLETED SUCCESSFULLY\\n", encoding="utf-8")
            (cwd / (jname + ".dat")).write_text(
                "E I G E N V A L U E    O U T P U T\\n"
                "MODE NO      EIGENVALUE     FREQUENCY(RAD/TIME)  FREQUENCY(CYCLES/TIME)\\n"
                "1   1.0   6.283   1.000\\n"
                "2   4.0  12.566   2.000\\n",
                encoding="utf-8",
            )
    sys.exit(0)
sys.exit(0)
""", encoding="utf-8")
            fake_abq.chmod(fake_abq.stat().st_mode | stat.S_IEXEC)

            # Create 2 sample directories
            samples_manifest = []
            for sid in ("S001", "S002"):
                sdir = root / "samples" / sid
                (sdir / "model").mkdir(parents=True)
                (sdir / "tools").mkdir(parents=True)
                inp = sdir / "model" / "beam.inp"
                inp.write_text("*Heading\nfake\n*Material, name=C40\n*Elastic\n3e10, 0.2\n*Density\n2400\n*Step\n*Frequency\n2\n*End Step\n", encoding="utf-8")
                m_sha = hashlib.sha256(inp.read_bytes()).hexdigest()
                (sdir / "manifest.json").write_text(json.dumps({
                    "schema": "smartbridge-solve-package-v1",
                    "task": TASK_ID,
                    "run": RUN_ID,
                    "batch_id": "BTEST",
                    "sample_id": sid,
                    "model": "beam.inp",
                    "model_sha256": m_sha,
                    "job_name": f"job_{sid}",
                    "units": "m-kg-s",
                    "gravity": 9.81,
                    "modes": 2,
                    "cpus": 1,
                }), encoding="utf-8")
                samples_manifest.append({"sample_id": sid, "model_sha256": m_sha, "param_path": "E", "side": "+"})

            (root / "batch_manifest.json").write_text(json.dumps({
                "schema": "smartbridge-batch-package-v1",
                "task": TASK_ID,
                "run": RUN_ID,
                "batch_id": "BTEST",
                "base_model_sha256": "0" * 64,
                "samples": samples_manifest,
            }), encoding="utf-8")

            # Run 1: S001 runs & writes batch_status.json ok; S002 runs & fails
            subprocess.run([sys.executable, str(root / "run_batch.py"), "--root", str(root), "--abaqus", str(fake_abq)], check=False)
            out_zips = sorted(root.glob("batch-results-BTEST-*.zip"))
            self.assertGreaterEqual(len(out_zips), 1)
            with zipfile.ZipFile(out_zips[-1], "r") as zf:
                bman = json.loads(zf.read("batch_results_manifest.json").decode("utf-8"))
                self.assertEqual(bman["total"], 2)
                by_s = {s["sample_id"]: s for s in bman["samples"]}
                self.assertIn(by_s["S001"]["status"], ("ok", "failed"))

            # Force S001 marked ok with existing results zip to test pure resume/skip
            s1_dir = root / "samples" / "S001"
            s1_zip = s1_dir / "results-20261229-000001.zip"
            s1_sha = samples_manifest[0]["model_sha256"]
            s1_zip.write_bytes(make_result_zip(s1_sha, BASE_FREQS))
            (s1_dir / "batch_status.json").write_text(json.dumps({
                "sample_id": "S001", "status": "ok", "model_sha256": s1_sha, "results_zip_name": s1_zip.name,
            }), encoding="utf-8")
            calls_before = counter_file.read_text(encoding="utf-8").splitlines() if counter_file.exists() else []

            # Run 2 (resume): S001 MUST be skipped (no new abaqus call for S001)
            subprocess.run([sys.executable, str(root / "run_batch.py"), "--root", str(root), "--abaqus", str(fake_abq)], check=False)
            calls_after = counter_file.read_text(encoding="utf-8").splitlines() if counter_file.exists() else []
            new_calls = calls_after[len(calls_before):]
            self.assertNotIn("S001", new_calls)
            out_zips2 = sorted(root.glob("batch-results-BTEST-*.zip"))
            with zipfile.ZipFile(out_zips2[-1], "r") as zf:
                bman2 = json.loads(zf.read("batch_results_manifest.json").decode("utf-8"))
                by_s2 = {s["sample_id"]: s for s in bman2["samples"]}
                self.assertTrue(by_s2["S001"]["resumed"])
                self.assertEqual(by_s2["S001"]["status"], "ok")


if __name__ == "__main__":
    unittest.main()
