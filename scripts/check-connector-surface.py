#!/usr/bin/env python3
"""Tests for F45 (response-surface calibration via plugin tools/rsm.py) and F61 (assumption variants in batches).

All solves in this test are SIMULATED analytical functions (f ~ sqrt(E / rho) etc.) - never real Abaqus results.
Never touches ~/SmartBridge-FEM, plugin files, or ports 4278/8790.
"""
import hashlib
import importlib.util
import io
import json
import math
import os
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN_DIR = Path.home() / "Downloads/python/Engineer-AI-DigitalTwinning"
TASK_ID = "sb-fem-111122223333"
RUN_ID = "R20261230-000001"
HOLDOUT_SECRET_HZ = 17.654321

BUILD_SCRIPT = """import json, sys
params = json.load(open(sys.argv[1], encoding="utf-8"))
job = sys.argv[2]
E = params["materials"]["C40"]["E"]
rho = params["materials"]["C40"]["rho"]
nu = params["materials"]["C40"]["nu"]
bc = params.get("support_mode", "hinged")
text = f\"\"\"** simulated analytical beam
*Heading
Surface Test Beam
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
*Material, name=C40
*Elastic
{E:.6e}, {nu:.4f}
*Density
{rho:.4f}
*Spring, elset=SUPPORT
2
{1.0e8 if bc == "fixed" else 1.0e5:.1f}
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
    "support_mode": "hinged",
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


def detect_rsm_python():
    walk = Path("/tmp/walkenv/bin/python")
    candidates = [str(walk)] if walk.is_file() else []
    candidates.append(sys.executable)
    for exe in candidates:
        try:
            r = subprocess.run([exe, "-c", "import numpy"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            if r.returncode == 0:
                return exe
        except Exception:
            continue
    return None


def make_result_zip(model_sha, freqs, shapes=BASE_SHAPES, nodes=NODES, rf=1.0, corrupt_csv=False):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps({
            "schema": "smartbridge-solve-results-v1",
            "task": TASK_ID,
            "run": RUN_ID,
            "model_sha256": model_sha,
            "actual_model_sha256": model_sha,
            "units": "m-kg-s",
            "rf_z_over_weight": rf,
            "source": "simulated",
        }))
        if corrupt_csv:
            zf.writestr("results/modal/modal_frequencies.csv", "bad,header\n")
            zf.writestr("results/modal/modal_nodes.csv", "bad\n")
            zf.writestr("results/modal/modal_shapes.csv", "bad\n")
        else:
            f_lines = ["mode_number,frequency_hz"] + [f"{m},{f:.8f}" for m, f in sorted(freqs.items())]
            n_lines = ["instance_name,node_label,x,y,z"] + [f"{inst},{lab},{c[0]},{c[1]},{c[2]}" for (inst, lab), c in sorted(nodes.items())]
            s_lines = ["mode_number,instance_name,node_label,u1,u2,u3"]
            for m, shp in sorted(shapes.items()):
                for (inst, lab), u in sorted(shp.items()):
                    s_lines.append(f"{m},{inst},{lab},{u[0]},{u[1]},{u[2]}")
            zf.writestr("results/modal/modal_frequencies.csv", "\n".join(f_lines) + "\n")
            zf.writestr("results/modal/modal_nodes.csv", "\n".join(n_lines) + "\n")
            zf.writestr("results/modal/modal_shapes.csv", "\n".join(s_lines) + "\n")
    return buf.getvalue()


def make_batch_results_zip(entries):
    buf = io.BytesIO()
    manifest = {"schema": "smartbridge-batch-results-v1", "samples": []}
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for sid, sha, status, inner_bytes in entries:
            if status == "ok" and inner_bytes is not None:
                arc = f"samples/{sid}/results.zip"
                zf.writestr(arc, inner_bytes)
                manifest["samples"].append({"sample_id": sid, "model_sha256": sha, "status": "ok", "results_zip": arc})
            else:
                manifest["samples"].append({"sample_id": sid, "model_sha256": sha, "status": "failed", "reason": "simulated failure"})
        zf.writestr("batch_results_manifest.json", json.dumps(manifest))
    return buf.getvalue()


def analytical_freqs(params, bad_noise=False):
    E = float(params["materials"]["C40"]["E"])
    rho = float(params["materials"]["C40"]["rho"])
    bc = params.get("support_mode", "hinged")
    scale = math.sqrt((E / 3.0e10) / (rho / 2400.0))
    bc_mult = 1.15 if bc == "fixed" else 1.0
    if bad_noise:
        scale *= 1.0 + 0.35 * math.sin(E / 1.0e9)
    return {
        1: 2.0 * scale * bc_mult,
        2: 5.0 * scale * bc_mult,
        3: HOLDOUT_SECRET_HZ * scale,
    }


def snapshot(folder):
    return {str(p.relative_to(folder)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(folder.rglob("*")) if p.is_file()}


class SurfaceAndVariantsTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("surface_connector", ROOT / "public/abaqus/smartbridge_connector.py")
        self.c = c = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(c)
        self.root = Path(tempfile.mkdtemp(prefix="sb-surface-")).resolve()
        self.addCleanup(shutil.rmtree, self.root, True)
        c.FEM_TASKS = self.root / "tasks"
        c.ASSISTANT = True
        c.fem_plugin = lambda *a, **k: str(PLUGIN_DIR) if PLUGIN_DIR.is_dir() else None
        c.fem_task_port = lambda *a, **k: None
        c.fem_request = lambda *a, **k: {"ok": True}

        base = c.FEM_TASKS / TASK_ID / "workspace"
        self.run_dir = base / "runs" / RUN_ID
        for sub in ("inputs", "ledger", "model", ".fem", "site/calibration"):
            (self.run_dir / sub).mkdir(parents=True)
        (base / "fem-workspace.json").write_text(json.dumps({"active_run": RUN_ID, "title": "Surface Test"}))
        (self.run_dir / ".fem" / "state.json").write_text(json.dumps({"state": "waiting"}))
        (self.run_dir / "ledger" / "evidence.json").write_text(json.dumps({
            "project": {"name": "Surface Test"},
            "assumptions": [
                {
                    "id": "A1",
                    "title": "Boundary condition at abutments",
                    "statement": "Modelled as hinged at both ends.",
                    "alternatives": ["Fixed ends", "Elastic bearing pads"],
                    "impact": "Raises bending frequencies by ~15% if fixed",
                    "param": "support_mode",
                    "status": "open",
                },
                {
                    "id": "A2",
                    "title": "String alternatives format",
                    "statement": "Semicolon delimited.",
                    "alternatives": "Option alpha；Option beta",
                    "status": "open",
                },
            ],
            "questions": [],
        }))
        (self.run_dir / "model" / "params.json").write_text(json.dumps(BASE_PARAMS))
        (self.run_dir / "model" / "build_model.py").write_text(BUILD_SCRIPT)
        subprocess.run([sys.executable, "build_model.py", "params.json", "initial"], cwd=str(self.run_dir / "model"), check=True)
        self.base_sha = c.fem_sha256_file(self.run_dir / "model" / "initial.inp")

        # Stop A signoff so measured.json is allowed
        signoff = {
            "signoff_id": "SA-test",
            "action": "approve",
            "reason": "test baseline",
            "by": "engineer",
            "model_sha256": self.base_sha,
            "modelSha256": self.base_sha,
            "model_file": "initial.inp",
            "created": "2026-12-30T00:00:00Z",
        }
        (self.run_dir / "site" / "stopa").mkdir(parents=True, exist_ok=True)
        (self.run_dir / "site" / "stopa" / "signoffs.jsonl").write_text(json.dumps(signoff) + "\n")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), c.Handler)
        c.ADDRESS = ("127.0.0.1", self.server.server_address[1])
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

        # Upload simulated baseline result, sign off Stop A, upload measured.json, freeze VP plan, register params
        base_zip = make_result_zip(self.base_sha, analytical_freqs(BASE_PARAMS))
        st, data = self.call_raw("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", base_zip, {
            "Content-Type": "application/zip",
        })
        self.assertEqual(st, 200, data)
        self.base_result_ver = json.loads(data.decode("utf-8"))["record"]["version"]

        st_sa, res_sa = self.call("POST", "/fem/tasks/stopa/signoff", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "basis": "Simulated test Stop A approval",
            "modelSha256": self.base_sha,
        })
        self.assertEqual(st_sa, 200, res_sa)

        measured = {
            "schema": "smartbridge-measured-v1",
            "units_length": "m",
            "source_name": "simulated.json",
            "modes": [
                {"label": "V1", "type": "vertical", "frequency": 2.0, "std": 0.02, "shape": [
                    {"sensor": "S1", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.7},
                    {"sensor": "S2", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 1.0},
                    {"sensor": "S3", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.7},
                ]},
                {"label": "V2", "type": "vertical", "frequency": 5.0, "std": 0.05, "shape": [
                    {"sensor": "S1", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 1.0},
                    {"sensor": "S2", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.0},
                    {"sensor": "S3", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": -1.0},
                ]},
                {"label": "V3", "type": "lateral", "frequency": HOLDOUT_SECRET_HZ, "std": 0.15, "shape": [
                    {"sensor": "S1", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Y", "value": 1.0},
                    {"sensor": "S2", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Y", "value": 0.5},
                    {"sensor": "S3", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Y", "value": 1.0},
                ]},
            ],
        }
        st, mdata = self.call("POST", "/fem/tasks/calibration/measured", {"task": TASK_ID, "run": RUN_ID, "measured": measured})
        self.assertEqual(st, 200, mdata)
        self.measured_sha = mdata["measured"]["sha256"]

        plan_body = {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": None,
            "modes": [
                {"label": "V1", "role": "required", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
                {"label": "V2", "role": "required", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
                {"label": "V3", "role": "holdout", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
            ],
            "locked_params": ["materials.C40.nu"],
            "reason": "freeze test VP plan",
            "idempotencyKey": "plan-init-1",
        }
        st, pdata = self.call("POST", "/fem/tasks/calibration/plan", plan_body)
        self.assertEqual(st, 200, pdata)
        self.plan_id = pdata["plan"]["plan_id"]

        # Evaluate baseline so mode_map knows V1, V2
        st, edata = self.call("POST", "/fem/tasks/calibration/evaluate", {"task": TASK_ID, "run": RUN_ID, "result_version": self.base_result_ver})
        self.assertEqual(st, 200, edata)

        # Raise budget so batches/RSM fit inside
        st, bdata = self.call("POST", "/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 100, "max_no_improve": 5, "reason": "test budget",
        })
        self.assertEqual(st, 200, bdata)

        # Register uncertain params E and rho
        for path, lo, hi, unit in (
            ("materials.C40.E", 2.4e10, 3.6e10, "Pa"),
            ("materials.C40.rho", 2000.0, 2800.0, "kg/m3"),
        ):
            st, rdata = self.call("POST", "/fem/tasks/calibration/params", {
                "task": TASK_ID, "run": RUN_ID, "path": path, "kind": "uncertain",
                "lower": lo, "upper": hi, "unit": unit, "basis": "simulated test range",
            })
            self.assertEqual(st, 200, rdata)

    def call(self, method, path, body=None, **headers):
        raw = None if body is None else json.dumps(body).encode("utf-8")
        extra = {"Content-Type": "application/json"} if raw is not None else {}
        extra.update(headers)
        st, data = self.call_raw(method, path, raw, extra)
        try:
            return st, json.loads(data.decode("utf-8"))
        except Exception:
            return st, data

    def call_raw(self, method, path, body=None, headers=None):
        conn = HTTPConnection("127.0.0.1", self.c.ADDRESS[1], timeout=60)
        sent = {"Host": "%s:%d" % self.c.ADDRESS, "Origin": self.c.ORIGIN, "Authorization": "Bearer " + self.c.TOKEN}
        if headers:
            sent.update(headers)
        conn.request(method, path, body, sent)
        res = conn.getresponse()
        out = res.status, res.read()
        conn.close()
        return out

    def test_f61_assumption_variants_in_batch(self):
        # Lists alternatives from ledger (both list and semicolon string formats)
        st, bstat = self.call("GET", f"/fem/tasks/calibration/batches?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(st, 200, bstat)
        alts = {a["assumption_id"]: a for a in bstat["assumptionAlternatives"]}
        self.assertIn("A1", alts)
        self.assertIn("A2", alts)
        self.assertEqual(len(alts["A1"]["alternatives"]), 2)
        self.assertEqual(len(alts["A2"]["alternatives"]), 2)

        # Rejects unrecorded assumption
        st, err = self.call("POST", "/fem/tasks/calibration/batches", {
            "task": TASK_ID, "run": RUN_ID, "base": {"kind": "model"}, "params": [],
            "variants": [{"assumption_id": "A99", "alternative_index": 0, "param_path": "support_mode", "value": "fixed"}],
        })
        self.assertEqual(st, 400, err)

        # Rejects locked parameter in variant
        st, err = self.call("POST", "/fem/tasks/calibration/batches", {
            "task": TASK_ID, "run": RUN_ID, "base": {"kind": "model"}, "params": [],
            "variants": [{"assumption_id": "A1", "alternative_index": 0, "param_path": "materials.C40.nu", "value": 0.25}],
        })
        self.assertEqual(st, 400, err)

        # Create combined batch: ±5% E + discrete variant A1 -> fixed
        st, created = self.call("POST", "/fem/tasks/calibration/batches", {
            "task": TASK_ID, "run": RUN_ID, "base": {"kind": "model"},
            "params": ["materials.C40.E"],
            "variants": [{"assumption_id": "A1", "alternative_index": 0, "param_path": "support_mode", "value": "fixed"}],
        })
        self.assertEqual(st, 200, created)
        batch = created["batch"]
        bid = batch["batch_id"]
        self.assertEqual(batch["sample_count"], 3)
        kinds = {s["sample_kind"] for s in batch["samples"]}
        self.assertEqual(kinds, {"perturb", "variant"})

        # Approve batch
        st, dec = self.call("POST", f"/fem/tasks/calibration/batches/{bid}/decision", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "reason": "approve F61 test", "idempotencyKey": "bd-1",
        })
        self.assertEqual(st, 200, dec)

        # Export package contains both perturb and variant samples
        st, pkg_bytes = self.call_raw("GET", f"/fem/tasks/calibration/batches/package?task={TASK_ID}&run={RUN_ID}&batch={bid}")
        self.assertEqual(st, 200)
        with zipfile.ZipFile(io.BytesIO(pkg_bytes), "r") as zf:
            bman = json.loads(zf.read("batch_manifest.json").decode("utf-8"))
        self.assertEqual({s["sample_kind"] for s in bman["samples"]}, {"perturb", "variant"})

        # Upload simulated results matched by model_sha256
        entries = []
        for s in batch["samples"]:
            sp = json.loads((self.run_dir / "site/calibration/batches" / bid / s["sample_id"] / "params.json").read_text())
            entries.append((s["sample_id"], s["model_sha256"], "ok", make_result_zip(s["model_sha256"], analytical_freqs(sp))))
        outer = make_batch_results_zip(entries)
        st, up = self.call_raw("POST", "/fem/tasks/calibration/batches/results", outer, {
            "Content-Type": "application/zip", "X-Task": TASK_ID, "X-Run": RUN_ID, "X-Batch-Id": bid,
        })
        self.assertEqual(st, 200, up)
        up_json = json.loads(up.decode("utf-8"))
        self.assertEqual(len(up_json["stored"]), 3)
        analysis = up_json["analysis"]
        self.assertTrue(analysis["ready"])
        self.assertEqual(len(analysis["parameters"]), 1)
        self.assertEqual(len(analysis["variants"]), 1)
        var_row = analysis["variants"][0]
        self.assertEqual(var_row["assumption_id"], "A1")
        self.assertAlmostEqual(var_row["deltas_pct"]["V1"], 15.0, places=1)
        # Holdout value never leaks
        self.assertNotIn(str(HOLDOUT_SECRET_HZ), json.dumps(up_json))

    def test_f45_missing_dependency_reports_cleanly(self):
        old_env = os.environ.get("FEM_RSM_PYTHON")
        os.environ["FEM_RSM_PYTHON"] = sys.executable
        self.addCleanup(lambda: os.environ.__setitem__("FEM_RSM_PYTHON", old_env) if old_env is not None else os.environ.pop("FEM_RSM_PYTHON", None))
        if detect_rsm_python() == sys.executable:
            self.skipTest("current Python has numpy installed; cannot simulate missing numpy")
        st, stat = self.call("GET", f"/fem/tasks/calibration/rsm?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(st, 200, stat)
        self.assertFalse(stat["env"]["ready"])
        self.assertIn("numpy", stat["env"]["missing"])
        st, err = self.call("POST", "/fem/tasks/calibration/rsm", {
            "task": TASK_ID, "run": RUN_ID, "params": ["materials.C40.E"], "n_fit": 6,
        })
        self.assertEqual(st, 409, err)
        self.assertEqual(err.get("code"), "missing_dependency")

    def test_f45_rsm_end_to_end_simulated(self):
        rsm_py = detect_rsm_python()
        if not rsm_py:
            self.skipTest("no Python with numpy found (expected /tmp/walkenv/bin/python or numpy in .venv)")
        if not (PLUGIN_DIR / "tools" / "rsm.py").is_file():
            self.skipTest("plugin tools/rsm.py not found")
        old_env = os.environ.get("FEM_RSM_PYTHON")
        os.environ["FEM_RSM_PYTHON"] = rsm_py
        self.addCleanup(lambda: os.environ.__setitem__("FEM_RSM_PYTHON", old_env) if old_env is not None else os.environ.pop("FEM_RSM_PYTHON", None))

        # Snapshot plugin model/ and ledger/ — must remain untouched
        model_before = snapshot(self.run_dir / "model")
        ledger_before = snapshot(self.run_dir / "ledger")

        # 1. Rejects locked parameter
        st, err = self.call("POST", "/fem/tasks/calibration/rsm", {
            "task": TASK_ID, "run": RUN_ID, "params": ["materials.C40.nu"], "n_fit": 8,
        })
        self.assertEqual(st, 400, err)

        # 2. Design samples (1 param E -> 1 fit + 3 val, use n_fit=8)
        st, d_res = self.call("POST", "/fem/tasks/calibration/rsm", {
            "task": TASK_ID, "run": RUN_ID, "params": ["materials.C40.E"], "n_fit": 8, "seed": 1,
        })
        self.assertEqual(st, 200, d_res)
        rsm_id = d_res["rsm"]["rsm_id"]
        samples = d_res["rsm"]["samples"]
        self.assertEqual(len(samples), d_res["rsm"]["n_fit"] + d_res["rsm"]["n_validation"])

        # 3. Approve with requestId deduplication
        st, a1 = self.call("POST", "/fem/tasks/calibration/rsm/decision", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm_id, "action": "approve",
            "reason": "approve RSM range and sample count", "requestId": "rsm-dec-1",
        })
        self.assertEqual(st, 200, a1)
        self.assertFalse(a1["duplicate"])
        st, a2 = self.call("POST", "/fem/tasks/calibration/rsm/decision", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm_id, "action": "approve",
            "reason": "approve RSM range and sample count", "requestId": "rsm-dec-1",
        })
        self.assertEqual(st, 200, a2)
        self.assertTrue(a2["duplicate"])

        # 4. Export batch solve package ZIP reusing run_batch.py
        st, pkg = self.call_raw("GET", f"/fem/tasks/calibration/rsm/package?task={TASK_ID}&run={RUN_ID}&rsm={rsm_id}")
        self.assertEqual(st, 200)
        with zipfile.ZipFile(io.BytesIO(pkg), "r") as zf:
            names = set(zf.namelist())
            self.assertIn("run_batch.py", names)
            self.assertIn("batch_manifest.json", names)

        # 5. Missing samples -> fit refuses
        st, miss = self.call("POST", "/fem/tasks/calibration/rsm/fit", {"task": TASK_ID, "run": RUN_ID, "rsm_id": rsm_id})
        self.assertEqual(st, 409, miss)
        self.assertEqual(miss.get("code"), "insufficient_samples")

        # 6. Bad sample zip rejected
        s0 = samples[0]
        bad_outer = make_batch_results_zip([(s0["sample_id"], s0["model_sha256"], "ok", make_result_zip(s0["model_sha256"], {}, corrupt_csv=True))])
        st, bad_up = self.call_raw("POST", "/fem/tasks/calibration/rsm/results", bad_outer, {
            "Content-Type": "application/zip", "X-Task": TASK_ID, "X-Run": RUN_ID, "X-Rsm-Id": rsm_id,
        })
        self.assertEqual(st, 200, bad_up)
        self.assertEqual(len(json.loads(bad_up.decode("utf-8"))["failed"]), 1)

        # 7. Upload NOISY validation samples -> validation error exceeds limit -> NO candidates
        rsm_dir = self.run_dir / "site/calibration/rsm" / rsm_id
        noisy_entries = []
        for s in samples:
            sp = json.loads((rsm_dir / s["sample_id"] / "params.json").read_text())
            noisy_entries.append((s["sample_id"], s["model_sha256"], "ok", make_result_zip(s["model_sha256"], analytical_freqs(sp, bad_noise=True))))
        st, n_up = self.call_raw("POST", "/fem/tasks/calibration/rsm/results", make_batch_results_zip(noisy_entries), {
            "Content-Type": "application/zip", "X-Task": TASK_ID, "X-Run": RUN_ID, "X-Rsm-Id": rsm_id,
        })
        self.assertEqual(st, 200, n_up)
        st, bad_fit = self.call("POST", "/fem/tasks/calibration/rsm/fit", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm_id, "max_val_err_pct": 1.0,
        })
        self.assertEqual(st, 409, bad_fit)
        self.assertEqual(bad_fit.get("code"), "validation_error_exceeded", bad_fit)
        self.assertEqual(bad_fit["rsm"]["candidates"], [])
        self.assertIsNone(bad_fit["rsm"]["calibration"])

        # 8. New clean RSM run with accurate analytical solves (SIMULATED)
        st, d2 = self.call("POST", "/fem/tasks/calibration/rsm", {
            "task": TASK_ID, "run": RUN_ID, "params": ["materials.C40.E"], "n_fit": 8, "seed": 2,
        })
        self.assertEqual(st, 200, d2)
        rsm2 = d2["rsm"]["rsm_id"]
        s2 = d2["rsm"]["samples"]
        self.assertEqual(self.call("POST", "/fem/tasks/calibration/rsm/decision", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "action": "approve", "reason": "clean sim", "requestId": "rsm2-dec",
        })[0], 200)
        rdir2 = self.run_dir / "site/calibration/rsm" / rsm2
        clean_entries = []
        for s in s2:
            sp = json.loads((rdir2 / s["sample_id"] / "params.json").read_text())
            clean_entries.append((s["sample_id"], s["model_sha256"], "ok", make_result_zip(s["model_sha256"], analytical_freqs(sp))))
        st, c_up = self.call_raw("POST", "/fem/tasks/calibration/rsm/results", make_batch_results_zip(clean_entries), {
            "Content-Type": "application/zip", "X-Task": TASK_ID, "X-Run": RUN_ID, "X-Rsm-Id": rsm2,
        })
        self.assertEqual(st, 200, c_up)
        st, good_fit = self.call("POST", "/fem/tasks/calibration/rsm/fit", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "max_val_err_pct": 5.0,
        })
        self.assertEqual(st, 200, good_fit)
        self.assertTrue(good_fit["ok"])
        self.assertTrue(good_fit["rsm"]["fit"]["val_passed"])
        # Holdout mode V3 must be hidden before reveal!
        self.assertTrue(good_fit["rsm"]["fit"]["modes"]["V3"]["hidden"])
        self.assertNotIn("f_meas", good_fit["rsm"]["fit"]["modes"]["V3"])
        self.assertNotIn(str(HOLDOUT_SECRET_HZ), json.dumps(good_fit))
        self.assertGreaterEqual(len(good_fit["rsm"]["candidates"]), 1)

        # 9. Candidate unsolved -> CANNOT promote to calibration round (even with reason)
        st, prom_fail = self.call("POST", "/fem/tasks/calibration/rsm/promote", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "candidate_id": "C1",
            "reason": "attempt promote before solve", "requestId": "prom-1",
        })
        self.assertEqual(st, 409, prom_fail)
        self.assertEqual(prom_fail.get("code"), "candidate_not_solved")

        # 10. Export candidate verification package, upload real (simulated) solve matching model_sha256
        st, cpkg = self.call_raw("GET", f"/fem/tasks/calibration/rsm/candidate-package?task={TASK_ID}&run={RUN_ID}&rsm={rsm2}&candidate=C1")
        self.assertEqual(st, 200)
        with zipfile.ZipFile(io.BytesIO(cpkg), "r") as zf:
            cman = json.loads(zf.read("manifest.json").decode("utf-8"))
        c_sha = cman["model_sha256"]
        c_params = json.loads((rdir2 / "cand_C1" / "params.json").read_text())
        cand_zip = make_result_zip(c_sha, analytical_freqs(c_params))
        st, r_up = self.call_raw("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", cand_zip, {
            "Content-Type": "application/zip",
        })
        self.assertEqual(st, 200, r_up)

        # 10b. Reveal BEFORE promote -> 409 candidate_not_promoted (must NOT run rsm.py reveal)
        st, rev_pre = self.call("POST", "/fem/tasks/calibration/rsm/reveal", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "candidate_id": "C1",
            "expected_plan_id": self.plan_id, "reason": "too early", "requestId": "rev-early",
        })
        self.assertEqual(st, 409, rev_pre)
        self.assertEqual(rev_pre.get("code"), "candidate_not_promoted")

        # 10c. Promote without reason -> 400
        st, prom_noreason = self.call("POST", "/fem/tasks/calibration/rsm/promote", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "candidate_id": "C1", "requestId": "prom-noreason",
        })
        self.assertEqual(st, 400, prom_noreason)

        # 10d. Promote when matching result is NOT bound -> 409 result_not_bound
        r_idx_path = self.run_dir / "results" / "index.json"
        orig_idx_text = r_idx_path.read_text(encoding="utf-8")
        try:
            idx_data = json.loads(orig_idx_text)
            vers_list = (idx_data.get("versions") if isinstance(idx_data, dict) else idx_data) or []
            for ent in reversed(vers_list):
                if isinstance(ent, dict) and ent.get("modelSha256") == c_sha:
                    ent["bindingStatus"] = "unbound"
                    break
            r_idx_path.write_text(json.dumps(idx_data), encoding="utf-8")
            st, prom_unbound = self.call("POST", "/fem/tasks/calibration/rsm/promote", {
                "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "candidate_id": "C1",
                "reason": "should fail unbound", "requestId": "prom-unbound",
            })
            self.assertEqual(st, 409, prom_unbound)
            self.assertEqual(prom_unbound.get("code"), "result_not_bound")
        finally:
            r_idx_path.write_text(orig_idx_text, encoding="utf-8")

        # 10e. Promote while paused -> 409 run_paused
        state_path = self.run_dir / ".fem" / "state.json"
        orig_state = state_path.read_text(encoding="utf-8")
        try:
            state_path.write_text(json.dumps({"state": "paused"}), encoding="utf-8")
            st, prom_paused = self.call("POST", "/fem/tasks/calibration/rsm/promote", {
                "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "candidate_id": "C1",
                "reason": "should fail paused", "requestId": "prom-paused",
            })
            self.assertEqual(st, 409, prom_paused)
            self.assertEqual(prom_paused.get("code"), "run_paused")
        finally:
            state_path.write_text(orig_state, encoding="utf-8")

        # 11. Now promote succeeds (and is idempotent on duplicate requestId)
        st, prom_ok = self.call("POST", "/fem/tasks/calibration/rsm/promote", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "candidate_id": "C1",
            "reason": "Promote verified RSM candidate C1", "requestId": "prom-2",
        })
        self.assertEqual(st, 200, prom_ok)
        self.assertFalse(prom_ok["duplicate"])
        rid = prom_ok["roundId"]
        self.assertRegex(rid, self.c.FEM_CAL_ROUND_ID_RE)
        self.assertRegex(rid, self.c.FEM_CRED_VERSION_RE)
        r_rec = prom_ok["round"]
        self.assertIsInstance(r_rec["parent"], dict)
        self.assertEqual(set(r_rec["parent"].keys()), {"kind", "id", "model_file", "model_sha256"})
        self.assertIsInstance(r_rec["changes"], list)
        self.assertTrue(len(r_rec["changes"]) >= 1)
        self.assertIn("old", r_rec["changes"][0])
        self.assertIn("new", r_rec["changes"][0])
        self.assertEqual(r_rec["status"], "approved")
        self.assertEqual(r_rec["solve_status"], "solved")

        # 11b. Downstream endpoints all return 200 and reflect the promoted round cleanly
        for ep in (
            f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}",
            f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}",
            f"/fem/tasks/audit?task={TASK_ID}&run={RUN_ID}",
            f"/fem/tasks/stopc?task={TASK_ID}&run={RUN_ID}",
            f"/fem/tasks/versions?task={TASK_ID}&run={RUN_ID}",
        ):
            st_ep, data_ep = self.call("GET", ep)
            self.assertEqual(st_ep, 200, f"{ep} -> {st_ep}: {data_ep}")
        st_r, rounds_data = self.call("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        self.assertTrue(any(r.get("round_id") == rid for r in rounds_data.get("rounds", [])))
        st_v, vers_data = self.call("GET", f"/fem/tasks/versions?task={TASK_ID}&run={RUN_ID}")
        v_list = vers_data.get("items") or vers_data.get("versions") or []
        self.assertTrue(any(v.get("id") == rid or v.get("version") == rid or v.get("round_id") == rid for v in v_list), v_list)

        # 12. Reveal enforces VP plan gate
        st, rev_bad = self.call("POST", "/fem/tasks/calibration/rsm/reveal", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "candidate_id": "C1",
            "expected_plan_id": "VP-WRONG", "reason": "wrong plan", "requestId": "rev-bad",
        })
        self.assertEqual(st, 409, rev_bad)
        st, rev_ok = self.call("POST", "/fem/tasks/calibration/rsm/reveal", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm2, "candidate_id": "C1",
            "expected_plan_id": self.plan_id, "reason": "reveal after real solve", "requestId": "rev-ok",
        })
        self.assertEqual(st, 200, rev_ok)
        self.assertTrue(rev_ok["reveal"]["checks"])
        self.assertIsNotNone(rev_ok.get("webReveal"))

        # Plugin model/ and ledger/ untouched
        self.assertEqual(snapshot(self.run_dir / "model"), model_before)
        self.assertEqual(snapshot(self.run_dir / "ledger"), ledger_before)

    def test_f45_review_guards_stale_missing_val_and_no_leak(self):
        rsm_py = detect_rsm_python()
        if not rsm_py:
            self.skipTest("no Python with numpy found")
        if not (PLUGIN_DIR / "tools" / "rsm.py").is_file():
            self.skipTest("plugin tools/rsm.py not found")
        old_env = os.environ.get("FEM_RSM_PYTHON")
        os.environ["FEM_RSM_PYTHON"] = rsm_py
        self.addCleanup(lambda: os.environ.__setitem__("FEM_RSM_PYTHON", old_env) if old_env is not None else os.environ.pop("FEM_RSM_PYTHON", None))

        # 1. Design a fresh RSM run and approve it
        st, d_res = self.call("POST", "/fem/tasks/calibration/rsm", {
            "task": TASK_ID, "run": RUN_ID, "params": ["materials.C40.E"], "n_fit": 8, "seed": 3,
        })
        self.assertEqual(st, 200, d_res)
        rsm_id = d_res["rsm"]["rsm_id"]
        samples = d_res["rsm"]["samples"]
        self.assertEqual(self.call("POST", "/fem/tasks/calibration/rsm/decision", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm_id, "action": "approve",
            "reason": "guard test", "requestId": "guard-dec-1",
        })[0], 200)
        rdir = self.run_dir / "site/calibration/rsm" / rsm_id
        entries = []
        for s in samples:
            sp = json.loads((rdir / s["sample_id"] / "params.json").read_text())
            entries.append((s["sample_id"], s["model_sha256"], "ok", make_result_zip(s["model_sha256"], analytical_freqs(sp))))
        st, _ = self.call_raw("POST", "/fem/tasks/calibration/rsm/results", make_batch_results_zip(entries), {
            "Content-Type": "application/zip", "X-Task": TASK_ID, "X-Run": RUN_ID, "X-Rsm-Id": rsm_id,
        })
        self.assertEqual(st, 200)

        # 2. Stale plan SHA / locked param on fit -> 409
        st, p2 = self.call("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": self.plan_id,
            "modes": [
                {"label": "V1", "role": "required", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
                {"label": "V2", "role": "required", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
                {"label": "V3", "role": "holdout", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
            ],
            "locked_params": ["materials.C40.nu", "materials.C40.E"],
            "reason": "lock E after design",
            "idempotencyKey": "plan-lock-e",
        })
        self.assertEqual(st, 200, p2)
        st, stale_fit = self.call("POST", "/fem/tasks/calibration/rsm/fit", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm_id,
        })
        self.assertEqual(st, 409, stale_fit)
        self.assertEqual(stale_fit.get("code"), "plan_changed")

        # 3. Missing val_max_pct must FAIL with "没有验证数据" (never treated as 0.0)
        # Design with unlocked rho and point plan_id back to current
        plan_cur = p2["plan"]["plan_id"]
        st, p3 = self.call("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": plan_cur,
            "modes": [
                {"label": "V1", "role": "required", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
                {"label": "V2", "role": "required", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
                {"label": "V3", "role": "holdout", "freq_tol_pct": 5, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
            ],
            "locked_params": ["materials.C40.nu"],
            "reason": "unlock E for fake rsm tests",
            "idempotencyKey": "plan-unlock-e",
        })
        self.assertEqual(st, 200, p3)
        st, d3 = self.call("POST", "/fem/tasks/calibration/rsm", {
            "task": TASK_ID, "run": RUN_ID, "params": ["materials.C40.E"], "n_fit": 8, "seed": 4,
        })
        self.assertEqual(st, 200, d3)
        rsm3 = d3["rsm"]["rsm_id"]
        self.assertEqual(self.call("POST", "/fem/tasks/calibration/rsm/decision", {
            "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm3, "action": "approve",
            "reason": "fake rsm tests", "requestId": "fake-dec-1",
        })[0], 200)
        rdir3 = self.run_dir / "site/calibration/rsm" / rsm3
        entries3 = []
        for s in d3["rsm"]["samples"]:
            sp = json.loads((rdir3 / s["sample_id"] / "params.json").read_text())
            entries3.append((s["sample_id"], s["model_sha256"], "ok", make_result_zip(s["model_sha256"], analytical_freqs(sp))))
        self.assertEqual(self.call_raw("POST", "/fem/tasks/calibration/rsm/results", make_batch_results_zip(entries3), {
            "Content-Type": "application/zip", "X-Task": TASK_ID, "X-Run": RUN_ID, "X-Rsm-Id": rsm3,
        })[0], 200)

        # 3a. Deliberately make rsm.py fail printing HOLDOUT_SECRET_HZ -> MUST NOT leak into HTTP response!
        fake_plugin = self.root / "fake_plugin"
        (fake_plugin / "tools").mkdir(parents=True, exist_ok=True)
        fake_rsm = fake_plugin / "tools" / "rsm.py"
        fake_rsm.write_text(f"import sys\nsys.stderr.write('secret holdout leak: {HOLDOUT_SECRET_HZ}\\n')\nsys.exit(1)\n", encoding="utf-8")
        old_plugin = self.c.fem_plugin
        self.c.fem_plugin = lambda *a, **k: str(fake_plugin)
        try:
            st, leak_resp = self.call("POST", "/fem/tasks/calibration/rsm/fit", {
                "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm3,
            })
            self.assertEqual(st, 409, leak_resp)
            self.assertEqual(leak_resp.get("code"), "rsm_failed")
            self.assertNotIn(str(HOLDOUT_SECRET_HZ), json.dumps(leak_resp))
            log_file = leak_resp.get("logFile") or (leak_resp.get("detail") or {}).get("logFile")
            self.assertTrue(log_file, leak_resp)
            self.assertTrue((rdir3 / "sandbox" / "logs" / log_file).is_file())

            # 3b. Fake rsm.py writes surface.json missing val_max_pct -> MUST fail with 没有验证数据
            fake_rsm.write_text(
                "import json, os, pathlib\n"
                "d = pathlib.Path(os.environ['FEM_RUN_DIR']) / 'results' / 'rs' / 'A'\n"
                "d.mkdir(parents=True, exist_ok=True)\n"
                "json.dump({'labels': ['V1','V2','V3'], 'modes': {"
                "'V1': {'ok': True, 'loo_rmse_pct': 0.1}, "
                "'V2': {'ok': True, 'val_max_pct': None, 'loo_rmse_pct': 0.1}, "
                "'V3': {'ok': True, 'val_max_pct': 0.2}}, 'n_fit': 8, 'n_validation': 3}, "
                "(d / 'surface.json').open('w'))\n",
                encoding="utf-8",
            )
            st, noval_resp = self.call("POST", "/fem/tasks/calibration/rsm/fit", {
                "task": TASK_ID, "run": RUN_ID, "rsm_id": rsm3,
            })
            self.assertEqual(st, 409, noval_resp)
            self.assertEqual(noval_resp.get("code"), "validation_error_exceeded")
            self.assertIn("没有验证数据", json.dumps(noval_resp, ensure_ascii=False))
            self.assertEqual(noval_resp["rsm"]["candidates"], [])
        finally:
            self.c.fem_plugin = old_plugin


if __name__ == "__main__":
    unittest.main()
