"""Tests for M2-B calibration proposals, approvals, round records, packages & stop conditions.

Uses a temporary HOME/tasks directory, a real small modeling script fixture, real
modal_frequencies/nodes/shapes CSV results, and ephemeral loopback ports.
Never touches ~/SmartBridge-FEM or ports 4278/8790.
"""

import hashlib
import http.client
from http.server import BaseHTTPRequestHandler
import io
import json
from pathlib import Path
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
SECRET = "cd" * 32
TASK_ID = "sb-fem-0123456789ab"
RUN_ID = "run-20261229-m2b"
HOLDOUT_SECRET_HZ = 9.87654

BUILD_SCRIPT = """import json, sys
params = json.load(open(sys.argv[1], encoding="utf-8"))
job = sys.argv[2]
E = params["materials"]["C40"]["E"]
rho = params["materials"]["C40"]["rho"]
nu = params["materials"]["C40"]["nu"]
k0 = params["springs"][0]
nseg = params.get("mesh_segments", 8)
text = f\"\"\"** fixture model (segments={nseg})
*Heading
M2B fixture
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
{E:.6e}, {nu:.4f}
*Density
{rho:.4f}
*Spring, elset=S0
1
{k0:.4f}
*Boundary
1, 1, 6
*Mass, elset=DECK
1000.
*Step
*Frequency, eigensolver=Lanczos
10,
*End Step
\"\"\"
open(f"{job}.inp", "w", encoding="utf-8").write(text)
json.dump({"file": f"{job}.inp", "build_script": "build_model.py"}, open(f"{job}.build.json", "w", encoding="utf-8"))
"""

BASE_PARAMS = {
    "_units": "m-kg-s",
    "mesh_segments": 8,
    "materials": {"C40": {"E": 3.0e10, "nu": 0.2, "rho": 2400.0}},
    "springs": [100.0, 200.0],
    "unused_flag": 1.0,
}

NODES = {
    ("DECK", 1): (0.0, 0.0, 0.0),
    ("DECK", 2): (25.0, 0.0, 0.0),
    ("DECK", 3): (50.0, 0.0, 0.0),
    ("DECK", 4): (75.0, 0.0, 0.0),
    ("DECK", 5): (100.0, 0.0, 0.0),
}

MEASURED_PAYLOAD = {
    "schema": "smartbridge-measured-v1",
    "units_length": "m",
    "source_name": "fixture.json",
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
            "type": "vertical",
            "frequency": HOLDOUT_SECRET_HZ,
            "std": None,
            "shape": [
                {"sensor": "S1", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 1.0},
                {"sensor": "S2", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": -1.0},
                {"sensor": "S3", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 1.0},
            ],
        },
    ],
}

DEFAULT_SHAPES = {
    1: {
        ("DECK", 1): (0.0, 0.0, 0.0),
        ("DECK", 2): (0.0, 0.0, 0.7),
        ("DECK", 3): (0.0, 0.0, 1.0),
        ("DECK", 4): (0.0, 0.0, 0.7),
        ("DECK", 5): (0.0, 0.0, 0.0),
    },
    2: {
        ("DECK", 1): (0.0, 0.0, 0.0),
        ("DECK", 2): (0.0, 0.0, 1.0),
        ("DECK", 3): (0.0, 0.0, 0.0),
        ("DECK", 4): (0.0, 0.0, -1.0),
        ("DECK", 5): (0.0, 0.0, 0.0),
    },
    3: {
        ("DECK", 1): (0.0, 0.0, 0.0),
        ("DECK", 2): (0.0, 0.0, 1.0),
        ("DECK", 3): (0.0, 0.0, -1.0),
        ("DECK", 4): (0.0, 0.0, 1.0),
        ("DECK", 5): (0.0, 0.0, 0.0),
    },
}


def make_plan_spec(locked=None, freq_tol=5.0, mac_min=0.8, include_holdout=True):
    modes = [
        {"label": "V1", "role": "required", "freq_tol_pct": freq_tol, "freq_op": "<=", "mac_min": mac_min, "mac_op": ">=", "pinned_mode": None, "pinned_version": None},
        {"label": "V2", "role": "required", "freq_tol_pct": freq_tol, "freq_op": "<=", "mac_min": mac_min, "mac_op": ">=", "pinned_mode": None, "pinned_version": None},
    ]
    if include_holdout:
        modes.append({"label": "H1", "role": "holdout", "freq_tol_pct": freq_tol, "freq_op": "<=", "mac_min": mac_min, "mac_op": ">=", "pinned_mode": None, "pinned_version": None})
    return {
        "modes": modes,
        "locked_params": locked if locked is not None else ["materials.C40.nu"],
        "reason": "test verification plan",
    }


def make_results_zip(task_id, run_id, model_file, model_sha, freqs, rf_z_over_weight=1.0, solve_failed=False, include_shapes=True, shapes=None, unit="m"):
    """Build a real-format results.zip with modal_frequencies/nodes/shapes CSVs."""
    buf = io.BytesIO()
    use_shapes = DEFAULT_SHAPES if shapes is None else shapes
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        manifest = {
            "schema": "smartbridge-solve-manifest-v1",
            "task": task_id,
            "run": run_id,
            "model": model_file,
            "model_sha256": model_sha,
            "units": {"length": unit},
            "source": "CAEN test",
        }
        if rf_z_over_weight is not None:
            manifest["rf_z_over_weight"] = rf_z_over_weight
        if solve_failed:
            manifest["status"] = "failed"
            manifest["solve_failed"] = True
        zf.writestr("manifest.json", json.dumps(manifest))

        f_lines = ["mode_number,frequency_hz"]
        for m, hz in sorted(freqs.items()):
            f_lines.append(f"{m},{hz:.15g}")
        zf.writestr("results/modal/modal_frequencies.csv", "\n".join(f_lines) + "\n")

        if include_shapes:
            n_lines = ["instance_name,node_label,x,y,z"]
            for (inst, lbl), (x, y, z) in NODES.items():
                n_lines.append(f"{inst},{lbl},{x},{y},{z}")
            zf.writestr("results/modal/modal_nodes.csv", "\n".join(n_lines) + "\n")

            s_lines = ["mode_number,instance_name,node_label,u1,u2,u3"]
            for m in sorted(use_shapes.keys()):
                if m not in freqs:
                    continue
                shp = use_shapes[m]
                for (inst, lbl) in NODES.keys():
                    if (inst, lbl) in shp:
                        u1, u2, u3 = shp[(inst, lbl)]
                        s_lines.append(f"{m},{inst},{lbl},{u1:.15g},{u2:.15g},{u3:.15g}")
            zf.writestr("results/modal/modal_shapes.csv", "\n".join(s_lines) + "\n")

        if rf_z_over_weight is not None:
            zf.writestr("results/selfweight/selfweight_check.json", json.dumps({"rf_z_over_weight": rf_z_over_weight}))
    return buf.getvalue()


def make_fake_plugin():
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _json(self, code, data):
            raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            path, _, _ = self.path.partition("?")
            if path == "/api/state":
                return self._json(200, {"run_id": RUN_ID, "stage": 3, "state": "waiting"})
            if path == "/api/progress":
                return self._json(200, {"steps": []})
            if path == "/api/host":
                return self._json(200, {"busy": False, "turn": 1, "elapsed_s": 1})
            self._json(404, {"error": "not found"})

        def do_POST(self):
            size = int(self.headers.get("Content-Length") or 0)
            _ = self.rfile.read(size)
            if self.path == "/api/note":
                return self._json(200, {"ok": True})
            self._json(404, {"error": "not found"})

    return Handler


class ConnectorRoundsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.tasks_dir = self.root / "tasks"
        self.assistant_dir = self.root / "assistant"
        self.assistant_dir.mkdir(parents=True)
        (self.assistant_dir / "browser.sha256").write_text(hashlib.sha256(SECRET.encode()).hexdigest(), encoding="ascii")
        self.plugin_dir = self.root / "plugin"
        self.tools_dir = self.plugin_dir / "tools"
        self.tools_dir.mkdir(parents=True)
        for tool in connector.FEM_SOLVE_TOOLS:
            (self.tools_dir / tool).write_text("# stub tool\n", encoding="utf-8")

        self.run_dir = (self.tasks_dir / TASK_ID / "workspace" / "runs" / RUN_ID).resolve()
        self.model_dir = self.run_dir / "model"
        self.work_dir = self.run_dir / "work"
        self.fem_dir = self.run_dir / ".fem"
        self.ledger_dir = self.run_dir / "ledger"
        for d in (self.model_dir, self.work_dir, self.fem_dir, self.ledger_dir):
            d.mkdir(parents=True)

        (self.tasks_dir / TASK_ID / "inputs").mkdir(parents=True, exist_ok=True)
        (self.tasks_dir / TASK_ID / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"active_run": RUN_ID}), encoding="utf-8"
        )
        (self.fem_dir / "state.json").write_text(json.dumps({"state": "waiting"}), encoding="utf-8")
        (self.work_dir / "model_sheet.json").write_text(json.dumps({"units": "m-kg-s (Pa)"}), encoding="utf-8")
        (self.ledger_dir / "evidence.json").write_text(json.dumps({"project": {"name": "M2B Test", "units": "m-kg-s (Pa)"}, "questions": [], "decisions": []}), encoding="utf-8")
        (self.model_dir / "params.json").write_text(json.dumps(BASE_PARAMS, indent=2), encoding="utf-8")
        (self.model_dir / "build_model.py").write_text(BUILD_SCRIPT, encoding="utf-8")

        res = connector.fem_cal_run_build(
            self.run_dir, self.model_dir, self.model_dir / "build_model.py", BASE_PARAMS, "initial", tools_dir=str(self.tools_dir)
        )
        self.assertTrue(res["ok"], res.get("error"))
        (self.model_dir / "initial.inp").write_bytes(res["inp_bytes"])
        (self.model_dir / "initial.build.json").write_bytes(res["build_json_bytes"])
        self.initial_sha = connector.fem_sha256_file(self.model_dir / "initial.inp")
        self.model_snapshot_before = self._dir_snapshot(self.model_dir)

        self.plugin_srv = connector.ThreadingHTTPServer(("127.0.0.1", 0), make_fake_plugin())
        self.plugin_port = self.plugin_srv.server_address[1]
        threading.Thread(target=self.plugin_srv.serve_forever, daemon=True).start()

        self.patches = [
            patch.object(connector, "ASSISTANT", True),
            patch.object(connector, "ASSISTANT_DIR", self.assistant_dir),
            patch.object(connector, "FEM_TASKS", self.tasks_dir),
            patch.object(connector, "ADDRESS", ("127.0.0.1", 0)),
            patch.object(connector, "fem_plugin", return_value=str(self.plugin_dir)),
            patch.object(connector, "fem_task_port", lambda name, create=False: self.plugin_port),
            patch.object(connector, "python_for_fem", return_value=sys.executable),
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

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.plugin_srv.shutdown()
        self.plugin_srv.server_close()
        for p in reversed(self.patches):
            p.stop()
        if hasattr(self, "model_snapshot_before"):
            self.assertEqual(self._dir_snapshot(self.model_dir), self.model_snapshot_before)
        self.tmp.cleanup()

    def _dir_snapshot(self, directory):
        return {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(directory.iterdir())
            if p.is_file() and not p.is_symlink()
        }

    def _req(self, method, path, body=None, headers=None, auth=True):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        hdrs = {"Host": f"127.0.0.1:{self.port}", "Origin": ORIGIN}
        if auth:
            hdrs["Authorization"] = f"Bearer {SECRET}"
        payload = None
        if isinstance(body, (dict, list)):
            payload = json.dumps(body).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
            hdrs["Content-Length"] = str(len(payload))
        elif isinstance(body, (bytes, bytearray)):
            payload = bytes(body)
            hdrs["Content-Length"] = str(len(payload))
        if headers:
            hdrs.update(headers)
        conn.request(method, path, body=payload, headers=hdrs)
        resp = conn.getresponse()
        data = resp.read()
        conn.close()
        return resp.status, data, dict(resp.getheaders())

    def _signoff_stopa(self):
        st, raw, _ = self._req("POST", "/fem/tasks/stopa/signoff", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve",
            "comment": "Model checked at Stop A.", "modelSha256": self.initial_sha,
            "idempotencyKey": "sa-test-1",
        })
        self.assertEqual(st, 200, raw.decode())

    def _upload_measured(self, payload=None):
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID, "source_name": "fixture.json",
            "measured": payload or MEASURED_PAYLOAD,
        })
        self.assertEqual(st, 200, raw.decode())
        return json.loads(raw)["measured"]

    def _freeze_plan(self, locked=None, freq_tol=5.0, mac_min=0.8, include_holdout=True):
        st_c, raw_c, _ = self._req("GET", f"/fem/tasks/calibration?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(st_c, 200, raw_c.decode())
        cal = json.loads(raw_c)
        cur_plan = cal.get("currentPlan")
        spec = make_plan_spec(locked=locked, freq_tol=freq_tol, mac_min=mac_min, include_holdout=include_holdout)
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": cur_plan["plan_id"] if cur_plan else None,
            "measured_sha256": cal["measured"]["sha256"],
            **spec,
        })
        self.assertEqual(st, 200, raw.decode())
        return json.loads(raw)["plan"]

    def _upload_and_eval_baseline(self, freqs=None, rf_z_over_weight=1.0):
        f = freqs or {1: 2.30, 2: 5.40, 3: 9.12345}
        z = make_results_zip(TASK_ID, RUN_ID, "initial.inp", self.initial_sha, f, rf_z_over_weight=rf_z_over_weight)
        st, raw, _ = self._req("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", z,
                               headers={"Content-Type": "application/zip"})
        self.assertEqual(st, 200, raw.decode())
        ver = json.loads(raw)["record"]["version"]
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/evaluate", {
            "task": TASK_ID, "run": RUN_ID, "result_version": ver,
        })
        self.assertEqual(st, 200, raw.decode())
        return ver, json.loads(raw)["evaluation"]

    def _setup_ready(self, locked=None, eval_baseline=True, baseline_freqs=None):
        self._signoff_stopa()
        self._upload_measured()
        plan = self._freeze_plan(locked=locked)
        if eval_baseline:
            self._upload_and_eval_baseline(freqs=baseline_freqs)
        return plan

    def _register(self, path, lower, upper, kind="uncertain", basis="code clause 1", unit="Pa"):
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/params", {
            "task": TASK_ID, "run": RUN_ID, "path": path,
            "lower": lower, "upper": upper, "unit": unit, "basis": basis, "kind": kind,
        })
        self.assertEqual(st, 200, raw.decode())

    def _propose(self, changes, reason="adjust E", expected="shift V1", expires_hours=24, base=None, idem=None, script=None):
        body = {
            "task": TASK_ID, "run": RUN_ID,
            "base": base or {"kind": "model", "id": "initial.inp", "model_sha256": self.initial_sha},
            "changes": changes, "reason": reason, "expected_effect": expected,
            "expires_hours": expires_hours,
        }
        if idem:
            body["idempotencyKey"] = idem
        if script:
            body["build_script"] = script
        return self._req("POST", "/fem/tasks/calibration/proposals", body)

    def _approve(self, pid, idem=None):
        body = {"task": TASK_ID, "run": RUN_ID, "action": "approve"}
        if idem:
            body["idempotencyKey"] = idem
        return self._req("POST", f"/fem/tasks/calibration/proposals/{pid}/decision", body)

    def test_auth_required(self):
        st, _, _ = self._req("GET", f"/fem/tasks/calibration/params?task={TASK_ID}&run={RUN_ID}", auth=False)
        self.assertIn(st, (401, 403))

    def test_params_flatten_parent_lock_and_int_preservation(self):
        # 2f: Lock parent path materials.C40 -> E, nu, rho all locked
        self._setup_ready(locked=["materials.C40"])
        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/params?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(st, 200)
        by_path = {p["path"]: p for p in json.loads(raw)["params"]}
        self.assertTrue(by_path["materials.C40.E"]["locked"])
        self.assertTrue(by_path["materials.C40.nu"]["locked"])
        self.assertTrue(by_path["materials.C40.rho"]["locked"])
        self.assertFalse(by_path["springs[0]"]["locked"])

        # Reject proposing child of locked parent
        self._register("materials.C40.E", 2.0e10, 4.0e10)
        st, _, _ = self._propose([{"path": "materials.C40.E", "new": 3.2e10}])
        self.assertEqual(st, 400)

        # 2g: fem_cal_set_path preserves int and rejects fractional values for int fields
        sample = {"mesh_segments": 8, "materials": {"C40": {"E": 3.0e10}}}
        connector.fem_cal_set_path(sample, "mesh_segments", 10.0)
        self.assertIs(type(sample["mesh_segments"]), int)
        self.assertEqual(sample["mesh_segments"], 10)
        with self.assertRaises(ValueError):
            connector.fem_cal_set_path(sample, "mesh_segments", 10.5)

        # Reject NaN in JSON
        st, _, _ = self._req(
            "POST", "/fem/tasks/calibration/params",
            b'{"task":"' + TASK_ID.encode() + b'","run":"' + RUN_ID.encode() + b'","path":"springs[0]","lower":NaN,"upper":500,"unit":"N/m","basis":"x","kind":"uncertain"}',
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(st, 400)

    def test_baseline_required_and_plan_measured_mismatch(self):
        # 2e: No frozen plan -> plan_measured_mismatch
        self._signoff_stopa()
        self._upload_measured()
        self._register("materials.C40.E", 2.0e10, 4.0e10)
        st, raw, _ = self._propose([{"path": "materials.C40.E", "new": 3.2e10}])
        self.assertEqual(st, 409)
        self.assertEqual(json.loads(raw)["code"], "plan_measured_mismatch")

        # Freeze plan, DO NOT evaluate baseline yet
        self._freeze_plan()
        st, raw, _ = self._propose([{"path": "materials.C40.E", "new": 3.2e10}])
        self.assertEqual(st, 200, raw.decode())
        pid = json.loads(raw)["proposal"]["proposal_id"]

        # 2a: Approve blocked with 409 baseline_not_evaluated
        st, raw, _ = self._approve(pid)
        self.assertEqual(st, 409)
        self.assertEqual(json.loads(raw)["code"], "baseline_not_evaluated")

        # 2e: Upload new measured -> plan no longer matches current measured -> approve blocked
        alt = json.loads(json.dumps(MEASURED_PAYLOAD))
        alt["modes"][0]["frequency"] = 2.05
        self._upload_measured(alt)
        st, raw, _ = self._propose([{"path": "materials.C40.E", "new": 3.3e10}])
        self.assertEqual(st, 409)
        self.assertEqual(json.loads(raw)["code"], "plan_measured_mismatch")

    def test_proposal_rejections_and_preview_diff(self):
        self._setup_ready()
        # Unregistered basis
        st, _, _ = self._propose([{"path": "materials.C40.E", "new": 3.2e10}])
        self.assertEqual(st, 400)
        # Locked param
        self._register("materials.C40.nu", 0.15, 0.25)
        st, _, _ = self._propose([{"path": "materials.C40.nu", "new": 0.22}])
        self.assertEqual(st, 400)
        # Known fact (F42)
        self._register("materials.C40.rho", 2300.0, 2500.0, kind="known_fact")
        st, _, _ = self._propose([{"path": "materials.C40.rho", "new": 2450.0}])
        self.assertEqual(st, 400)
        # Out of bounds & unchanged
        self._register("materials.C40.E", 2.0e10, 4.0e10)
        st, _, _ = self._propose([{"path": "materials.C40.E", "new": 5.0e10}])
        self.assertEqual(st, 400)
        st, _, _ = self._propose([{"path": "materials.C40.E", "new": 3.0e10}])
        self.assertEqual(st, 400)
        # No .inp change
        self._register("unused_flag", 0.0, 5.0)
        st, raw, _ = self._propose([{"path": "unused_flag", "new": 2.0}])
        self.assertEqual(st, 409)
        self.assertEqual(json.loads(raw)["code"], "no_inp_change")
        # Valid proposal
        st, raw, _ = self._propose([{"path": "materials.C40.E", "new": 3.3e10}])
        self.assertEqual(st, 200, raw.decode())
        prop = json.loads(raw)["proposal"]
        self.assertTrue(prop["inp_diff"]["changed"])
        self.assertEqual(prop["repro_mode"], "byte_exact")

    def test_concurrent_approve_recovery_and_plugin_pause(self):
        self._setup_ready()
        self._register("materials.C40.E", 2.0e10, 4.0e10)
        st, raw, _ = self._propose([{"path": "materials.C40.E", "new": 3.3e10}])
        pid = json.loads(raw)["proposal"]["proposal_id"]

        # Concurrent double approve -> exactly one round
        results = []
        def do_approve(idx):
            results.append(self._approve(pid, idem=f"idem-{idx}"))
        t1 = threading.Thread(target=do_approve, args=(1,))
        t2 = threading.Thread(target=do_approve, args=(2,))
        t1.start(); t2.start(); t1.join(); t2.join()
        self.assertTrue(all(r[0] == 200 for r in results))
        bodies = [json.loads(r[1]) for r in results]
        self.assertEqual(sum(1 for b in bodies if not b["duplicate"]), 1)
        round_id = bodies[0]["roundId"]
        self.assertEqual(round_id, "R001")

        # 2j: a pause made on the plugin's own dashboard (state.json history, local time without offset) invalidates the approval
        import datetime as dt
        later = (dt.datetime.now() + dt.timedelta(seconds=5)).isoformat(timespec="seconds")
        (self.fem_dir / "state.json").write_text(json.dumps({"state": "running", "history": [
            {"t": later, "from": "running", "to": "paused", "by": "engineer"},
            {"t": later, "from": "paused", "to": "running", "by": "engineer"}]}), encoding="utf-8")
        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(raw)["rounds"][0]["invalidatedByPause"])

        # 2h: Simulate partial approve (round dir exists, decision missing) -> recovers same round
        st, raw, _ = self._propose([{"path": "materials.C40.E", "new": 3.4e10}])
        pid2 = json.loads(raw)["proposal"]["proposal_id"]
        cal_dir = self.run_dir / "site" / "calibration"
        r2_dir = cal_dir / "rounds" / "R002"
        r2_dir.mkdir(parents=True)
        (r2_dir / "round.json").write_text(json.dumps({
            "round_id": "R002", "proposal_id": pid2, "parent": {"kind": "model", "id": "initial.inp", "model_sha256": self.initial_sha},
            "changes": [], "reason": "r", "expected_effect": "e", "plan_id": "x", "plan_sha256": "y",
            "model_file": "cand.inp", "model_sha256": "0" * 64, "status": "approved", "solve_status": "unsolved",
            "result_version": None, "evaluation_id": None, "rf_z_over_weight": None, "approval_epoch": 0, "created": "2026-12-29T00:00:00Z",
        }), encoding="utf-8")
        st, raw, _ = self._approve(pid2)
        self.assertEqual(st, 200, raw.decode())
        body = json.loads(raw)
        self.assertTrue(body.get("recovered"))
        self.assertEqual(body["roundId"], "R002")

    def test_reaction_missing_stale_plan_eval_error_and_holdout(self):
        # 2a, 2b, 2c, 2d, 2i
        self._setup_ready(baseline_freqs={1: 2.30, 2: 5.40, 3: 9.12345})
        self._register("materials.C40.E", 2.0e10, 4.0e10)
        st, _, _ = self._req("POST", "/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 10, "max_no_improve": 5, "reason": "test",
        })
        self.assertEqual(st, 200)

        def create_and_approve(val):
            st, raw, _ = self._propose([{"path": "materials.C40.E", "new": val}])
            self.assertEqual(st, 200, raw.decode())
            pid = json.loads(raw)["proposal"]["proposal_id"]
            st, raw, _ = self._approve(pid)
            self.assertEqual(st, 200, raw.decode())
            return json.loads(raw)["round"]

        # R001: worse than baseline -> baseline stays best, noImproveStreak = 1
        r1 = create_and_approve(3.1e10)
        z1 = make_results_zip(TASK_ID, RUN_ID, r1["model_file"], r1["model_sha256"], {1: 2.50, 2: 5.60, 3: 9.12345}, rf_z_over_weight=1.001)
        st, raw, _ = self._req("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&round={r1['round_id']}", z1,
                               headers={"Content-Type": "application/zip"})
        self.assertEqual(st, 200, raw.decode())
        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        data = json.loads(raw)
        self.assertEqual(data["bestFeasibleId"], "baseline")
        self.assertEqual(data["noImproveStreak"], 1)
        self.assertEqual(data["rounds"][0]["keepReason"], "no_improve_vs_baseline")
        # 2i: Holdout secret frequency must NEVER appear anywhere in rounds response
        self.assertNotIn(str(HOLDOUT_SECRET_HZ), raw.decode())

        # R002: numerically MET, but missing rf_z_over_weight -> reaction_missing (NOT met!)
        r2 = create_and_approve(3.2e10)
        z2 = make_results_zip(TASK_ID, RUN_ID, r2["model_file"], r2["model_sha256"], {1: 2.01, 2: 5.02, 3: 9.12345}, rf_z_over_weight=None)
        st, raw, _ = self._req("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&round={r2['round_id']}", z2,
                               headers={"Content-Type": "application/zip"})
        self.assertEqual(st, 200, raw.decode())
        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        data = json.loads(raw)
        self.assertEqual(data["stopCondition"]["code"], "reaction_missing")
        self.assertEqual(data["bestFeasibleId"], "R002")

        # 2b: Clear reaction_missing with budget update (after_solve_count = 2)
        st, _, _ = self._req("POST", "/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 10, "max_no_improve": 5, "reason": "checked reaction offline",
        })
        self.assertEqual(st, 200)

        # R003: upload new measured so plan mismatches measured -> eval fails and error is recorded (not silent null)
        r3 = create_and_approve(3.3e10)
        alt = json.loads(json.dumps(MEASURED_PAYLOAD))
        alt["modes"][0]["frequency"] = 2.09
        self._upload_measured(alt)
        z3 = make_results_zip(TASK_ID, RUN_ID, r3["model_file"], r3["model_sha256"], {1: 2.01, 2: 5.02}, rf_z_over_weight=1.0)
        st, raw, _ = self._req("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&round={r3['round_id']}", z3,
                               headers={"Content-Type": "application/zip"})
        self.assertEqual(st, 200, raw.decode())
        body3 = json.loads(raw)["record"]
        self.assertIsNotNone(body3.get("evaluationError"))
        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        r3_state = json.loads(raw)["rounds"][2]
        self.assertTrue(r3_state.get("evaluation_error"))
        # Restore original measured data to test re-freezing plan -> evaluationStale
        self._upload_measured(MEASURED_PAYLOAD)

        # 2d: Re-freeze plan with tighter tolerance -> previous evaluations become evaluationStale=True
        self._freeze_plan(freq_tol=2.0)
        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        data = json.loads(raw)
        self.assertTrue(data["rounds"][0]["evaluationStale"])
        self.assertTrue(data["rounds"][1]["evaluationStale"])
        self.assertIsNotNone(data["rounds"][1]["staleEvaluation"])
        # Re-evaluate R002 under current plan -> no longer stale
        r2_ver = data["rounds"][1]["result_version"]
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/evaluate", {
            "task": TASK_ID, "run": RUN_ID, "result_version": r2_ver,
        })
        self.assertEqual(st, 200, raw.decode())
        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        self.assertFalse(json.loads(raw)["rounds"][1]["evaluationStale"])

    def test_e2e_http_full_met_flow(self):
        """Full HTTP-only flow: Stop A -> measured -> plan -> baseline -> register -> propose -> approve -> package -> upload -> met."""
        self._signoff_stopa()
        self._upload_measured()
        self._freeze_plan()
        self._upload_and_eval_baseline(freqs={1: 2.30, 2: 5.40, 3: 9.12345}, rf_z_over_weight=1.0)
        self._register("materials.C40.E", 2.0e10, 4.0e10)

        st, raw, _ = self._propose([{"path": "materials.C40.E", "new": 3.4e10}])
        self.assertEqual(st, 200, raw.decode())
        pid = json.loads(raw)["proposal"]["proposal_id"]

        st, raw, _ = self._approve(pid)
        self.assertEqual(st, 200, raw.decode())
        rnd = json.loads(raw)["round"]
        rid = rnd["round_id"]

        st, pkg, hdrs = self._req("GET", f"/fem/tasks/calibration/round-package?task={TASK_ID}&run={RUN_ID}&round={rid}")
        self.assertEqual(st, 200, pkg[:200])
        self.assertEqual(hdrs.get("X-Round-Id"), rid)

        z = make_results_zip(TASK_ID, RUN_ID, rnd["model_file"], rnd["model_sha256"], {1: 2.02, 2: 5.01, 3: 9.12345}, rf_z_over_weight=1.001)
        st, raw, _ = self._req("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&round={rid}", z,
                               headers={"Content-Type": "application/zip"})
        self.assertEqual(st, 200, raw.decode())

        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        data = json.loads(raw)
        self.assertEqual(data["stopCondition"]["code"], "met")
        self.assertEqual(data["bestFeasibleId"], rid)
        self.assertNotIn(str(HOLDOUT_SECRET_HZ), raw.decode())

        # Engineer can explicitly continue after met by updating budget with a reason
        st, _, _ = self._req("POST", "/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 10, "max_no_improve": 2, "reason": "check another candidate after met",
        })
        self.assertEqual(st, 200)
        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        self.assertIsNone(json.loads(raw)["stopCondition"])

    def test_e2e_http_no_improve_stop_flow(self):
        """Full HTTP-only flow ending in no_improve stop with baseline retained as best."""
        self._signoff_stopa()
        self._upload_measured()
        self._freeze_plan()
        self._upload_and_eval_baseline(freqs={1: 2.20, 2: 5.30, 3: 9.12345}, rf_z_over_weight=1.0)
        self._register("materials.C40.E", 2.0e10, 4.0e10)

        st, _, _ = self._req("POST", "/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 10, "max_no_improve": 1, "reason": "stop on first no-improve",
        })
        self.assertEqual(st, 200)

        st, raw, _ = self._propose([{"path": "materials.C40.E", "new": 3.5e10}])
        self.assertEqual(st, 200, raw.decode())
        pid = json.loads(raw)["proposal"]["proposal_id"]

        st, raw, _ = self._approve(pid)
        self.assertEqual(st, 200, raw.decode())
        rnd = json.loads(raw)["round"]
        rid = rnd["round_id"]

        z = make_results_zip(TASK_ID, RUN_ID, rnd["model_file"], rnd["model_sha256"], {1: 2.40, 2: 5.50, 3: 9.12345}, rf_z_over_weight=1.0)
        st, raw, _ = self._req("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&round={rid}", z,
                               headers={"Content-Type": "application/zip"})
        self.assertEqual(st, 200, raw.decode())

        st, raw, _ = self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        data = json.loads(raw)
        self.assertEqual(data["stopCondition"]["code"], "no_improve")
        self.assertEqual(data["bestFeasibleId"], "baseline")
        self.assertEqual(data["noImproveStreak"], 1)

    def test_score_and_time_rules(self):
        E = lambda a, b, role="report": {"evaluation": {"modes": [
            {"label": "V1", "role": "required", "status": "fail", "error_pct": a, "mac": 0.9},
            {"label": "L1", "role": role, "status": "fail", "error_pct": b, "mac": 0.9}]}}
        # A report-only mode does not decide which version is best
        self.assertGreater(connector._fem_cal_round_score(E(6.0, 40.0)), connector._fem_cal_round_score(E(7.0, 1.0)))
        # A required mode that lost its pairing never looks better
        self.assertLess(connector._fem_cal_round_score(E(1.0, None, "required")), connector._fem_cal_round_score(E(9.0, 9.0, "required")))
        # Plugin times are local, connector times are UTC
        import datetime as dt
        now = dt.datetime.now().replace(microsecond=0)
        self.assertEqual(connector.fem_parse_iso_ts(now.isoformat()), now.timestamp())
        utc = dt.datetime.fromtimestamp(now.timestamp(), dt.timezone.utc).isoformat().replace("+00:00", "Z")
        self.assertEqual(connector.fem_parse_iso_ts(utc), now.timestamp())


if __name__ == "__main__":
    unittest.main()
