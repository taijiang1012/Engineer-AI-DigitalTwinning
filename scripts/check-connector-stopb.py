"""Tests for M2-A Stop B connector routes:
- Security: auth, traversal, symlink, NaN/Infinity rejection, invalid unit/frequency rejection
- T04: Stop A required gate before measured upload (409 stopa_required, no write, no echo, event logged)
- Measured ingestion: plugin-json (measured.ts format) -> contract smartbridge-measured-v1
- Plan freeze: validation, expected_plan_id concurrency (two threads, only first succeeds),
  reason required on modification, idempotencyKey, plan_sha256, visible_before_freeze
- T05: close-frequency ambiguity, few/out-of-threshold sensors, zero vector, frequency-only ("未验证振型"),
  shuffled node order invariance, pinned_mode across versions
- T06: exact boundary error=5% and MAC=0.8 under (<, >) vs (<=, >=) plans
- Hidden holdout does not leak any numeric value in HTTP response or persisted evaluation file
- Plan change preserves old plan and old evaluation files
- Coverage check (>= 1.5x max measured frequency) and overall verdict rules

Uses temporary directories and ephemeral loopback ports; never touches ~/SmartBridge-FEM or ports 4278/8790.
"""

import hashlib
import http.client
import io
import json
import math
import os
from pathlib import Path
import random
import sys
import tempfile
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
import smartbridge_connector as connector

ORIGIN = connector.ORIGIN
SECRET = "cd" * 32
TASK_ID = "sb-fem-0123456789ab"
SYMLINK_TASK_ID = "sb-fem-fedcba987654"
RUN_ID = "run-20261229-stopb"

INP_TEXT = """*Heading
Stop B test bridge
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
*Beam Section, elset=DECK, material=STEEL, section=RECT
1., 1.
*Material, name=STEEL
*Elastic
2.1e11, 0.3
*Density
7850.
*Boundary
1, 1, 6
5, 2, 3
*Step
*Frequency, eigensolver=Lanczos
10,
*End Step
"""


def make_result_zip(freqs, nodes, shapes, model_sha256, unit="m", shuffle_nodes=False):
    """Build a synthetic results.zip with modal_frequencies/nodes/shapes CSVs."""
    node_items = list(nodes.items())
    if shuffle_nodes:
        rng = random.Random(42)
        rng.shuffle(node_items)

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps({
            "schema": "smartbridge-solve-manifest-v1",
            "model_sha256": model_sha256,
            "units": {"length": unit},
        }))
        f_lines = ["mode_number,frequency_hz"]
        for m, hz in sorted(freqs.items()):
            f_lines.append(f"{m},{hz:.15g}")
        zf.writestr("results/modal/modal_frequencies.csv", "\n".join(f_lines) + "\n")

        n_lines = ["instance_name,node_label,x,y,z"]
        for (inst, lbl), (x, y, z) in node_items:
            n_lines.append(f"{inst},{lbl},{x},{y},{z}")
        zf.writestr("results/modal/modal_nodes.csv", "\n".join(n_lines) + "\n")

        s_lines = ["mode_number,instance_name,node_label,u1,u2,u3"]
        for m in sorted(shapes.keys()):
            shp = shapes[m]
            for (inst, lbl), _ in node_items:
                if (inst, lbl) in shp:
                    u1, u2, u3 = shp[(inst, lbl)]
                    s_lines.append(f"{m},{inst},{lbl},{u1:.15g},{u2:.15g},{u3:.15g}")
        zf.writestr("results/modal/modal_shapes.csv", "\n".join(s_lines) + "\n")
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


class StopBConnectorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.tasks_dir = self.root / "tasks"
        self.assistant_dir = self.root / "assistant"
        self.assistant_dir.mkdir(parents=True)
        (self.assistant_dir / "browser.sha256").write_text(hashlib.sha256(SECRET.encode()).hexdigest(), encoding="ascii")

        self.task_dir = self.tasks_dir / TASK_ID
        (self.task_dir / "inputs").mkdir(parents=True)
        self.run_dir = self.task_dir / "workspace" / "runs" / RUN_ID
        (self.run_dir / "ledger").mkdir(parents=True)
        (self.run_dir / "model").mkdir(parents=True)
        (self.run_dir / "work").mkdir(parents=True)
        (self.run_dir / ".fem").mkdir(parents=True)
        (self.task_dir / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"active_run": RUN_ID}), encoding="utf-8"
        )
        (self.run_dir / "work" / "model_sheet.json").write_text(
            json.dumps({"units": "m-kg-s (Pa)"}), encoding="utf-8"
        )
        self.inp_path = self.run_dir / "model" / "initial.inp"
        self.inp_path.write_text(INP_TEXT, encoding="utf-8")
        self.model_sha = hashlib.sha256(INP_TEXT.encode("utf-8")).hexdigest()
        (self.run_dir / "model" / "params.json").write_text(
            json.dumps({"_units": "m-kg-s (Pa)"}), encoding="utf-8"
        )
        (self.run_dir / "ledger" / "evidence.json").write_text(
            json.dumps({"project": {"name": "Stop B Test", "units": "m-kg-s (Pa)"}, "questions": [], "decisions": []}),
            encoding="utf-8",
        )

        self.plugin_srv = ThreadingHTTPServer(("127.0.0.1", 0), make_fake_plugin())
        self.plugin_port = self.plugin_srv.server_address[1]
        threading.Thread(target=self.plugin_srv.serve_forever, daemon=True).start()

        self.patches = [
            patch.object(connector, "ASSISTANT", True),
            patch.object(connector, "ASSISTANT_DIR", self.assistant_dir),
            patch.object(connector, "FEM_TASKS", self.tasks_dir),
            patch.object(connector, "ADDRESS", ("127.0.0.1", 0)),
            patch.object(connector, "fem_task_port", lambda name, create=False: self.plugin_port),
            patch.object(connector, "find_abaqus", lambda: None),
        ]
        for p in self.patches:
            p.start()

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), connector.Handler)
        self.port = self.srv.server_address[1]
        connector.ADDRESS = ("127.0.0.1", self.port)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.plugin_srv.shutdown()
        self.plugin_srv.server_close()
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def _req(self, method, path, body=None, raw_body=None, auth=True, origin=ORIGIN):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Host": f"127.0.0.1:{self.port}", "Origin": origin}
        if auth:
            headers["Authorization"] = "Bearer " + SECRET
        payload = raw_body
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif raw_body is not None:
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        conn.close()
        return resp.status, raw

    def _signoff_stopa(self):
        code, raw = self._req("POST", "/fem/tasks/stopa/signoff", {
            "task": TASK_ID,
            "run": RUN_ID,
            "action": "approve",
            "comment": "Stop A OK",
            "modelSha256": self.model_sha,
            "idempotencyKey": "sa-test-1",
        })
        self.assertEqual(code, 200, raw.decode("utf-8", errors="replace"))

    def _store_result(self, version, zip_bytes):
        results_dir = self.run_dir / "results"
        ver_dir = results_dir / version
        ver_dir.mkdir(parents=True, exist_ok=True)
        zpath = ver_dir / "results.zip"
        zpath.write_bytes(zip_bytes)
        idx_path = results_dir / "index.json"
        versions = []
        if idx_path.is_file():
            versions = json.loads(idx_path.read_text(encoding="utf-8")).get("versions", [])
        versions.append({
            "version": version,
            "label": version,
            "uploadedAt": "2026-12-29T00:00:00Z",
            "sha256": hashlib.sha256(zip_bytes).hexdigest(),
            "modelFile": "initial.inp",
            "modelSha256": self.model_sha,
            "bindingStatus": "bound",
        })
        idx_path.write_text(json.dumps({"schema": "smartbridge-results-index-v1", "versions": versions}), encoding="utf-8")

    def _base_nodes(self):
        return {
            ("DECK", 1): (0.0, 0.0, 0.0),
            ("DECK", 2): (25.0, 0.0, 0.0),
            ("DECK", 3): (50.0, 0.0, 0.0),
            ("DECK", 4): (75.0, 0.0, 0.0),
            ("DECK", 5): (100.0, 0.0, 0.0),
        }

    def test_security_and_invalid_inputs(self):
        code, _ = self._req("GET", f"/fem/tasks/calibration?task={TASK_ID}", auth=False)
        self.assertEqual(code, 403)
        code, _ = self._req("GET", "/fem/tasks/calibration?task=../escape")
        self.assertEqual(code, 400)

        ext = self.root / "outside"
        ext.mkdir()
        (self.tasks_dir / SYMLINK_TASK_ID).symlink_to(ext)
        code, _ = self._req("GET", f"/fem/tasks/calibration?task={SYMLINK_TASK_ID}")
        self.assertEqual(code, 403)

        self._signoff_stopa()
        # NaN rejected
        raw_nan = b'{"task":"' + TASK_ID.encode() + b'","measured":{"units_length":"m","modes":[{"label":"V1","frequency":NaN}]}}'
        code, _ = self._req("POST", "/fem/tasks/calibration/measured", raw_body=raw_nan)
        self.assertEqual(code, 400)
        # Unknown unit rejected
        code, _ = self._req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID,
            "measured": {"units_length": "furlong", "modes": [{"label": "V1", "frequency": 1.2}]},
        })
        self.assertEqual(code, 400)
        # Non-positive frequency rejected
        code, _ = self._req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID,
            "measured": {"units_length": "m", "modes": [{"label": "V1", "frequency": 0}]},
        })
        self.assertEqual(code, 400)

    def test_package_exports_every_mode_the_model_asks_for(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            inp = Path(d) / "m.inp"
            inp.write_text("*Step\n*Frequency, eigensolver=Lanczos\n** all of them\n200, , , , ,\n*End Step\n")
            self.assertEqual(connector.fem_inp_mode_count(inp), 200)
            inp.write_text("*Step\n*Static\n0.1, 1.\n*End Step\n")
            self.assertEqual(connector.fem_inp_mode_count(inp), 60)

    def test_measured_file_in_the_plugins_own_words(self):
        """A real measured.json names the unit system and describes the direction in words."""
        sensor = {"name": "E2V", "x": 238.5, "y": 200.0, "z": 0.0, "dof": "U3", "value": 0.4, "std": 0.01}
        data = {"model_units": "in-lbf-s", "dof": "U3 (vertical) at each sensor",
                "modes": [{"label": "T1", "description": "Torsional1", "frequency_Hz": 6.8, "freq_std_Hz": 0.3, "sensors": [sensor]}]}
        out = connector._fem_cal_normalize_measured(data)
        mode = out["modes"][0]
        self.assertEqual((out["units_length"], mode["type"], mode["frequency"], mode["shape"][0]["direction"]), ("in", "torsion", 6.8, "Z"))
        for change in ({"model_units": "imperial"}, {"model_units": "in"}, {"dof": "sideways"}):
            with self.assertRaises(ValueError):
                connector._fem_cal_normalize_measured({**data, **change})

    def test_t04_stopa_gate_blocks_measured_without_leak(self):
        secret_freq = 3.1415926
        code, raw = self._req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID,
            "source_name": "field.json",
            "measured": {
                "coord_unit": "m",
                "dof": "U3",
                "modes": [{"label": "V1", "type": "vertical", "frequency_Hz": secret_freq}],
            },
        })
        self.assertEqual(code, 409)
        body_text = raw.decode("utf-8")
        data = json.loads(body_text)
        self.assertEqual(data.get("code"), "stopa_required")
        self.assertNotIn("3.14159", body_text)
        self.assertFalse((self.run_dir / "site" / "calibration" / "measured.json").exists())
        events_path = self.run_dir / "site" / "calibration" / "events.jsonl"
        self.assertTrue(events_path.is_file())
        events_text = events_path.read_text(encoding="utf-8")
        self.assertIn("measured_rejected", events_text)
        self.assertNotIn("3.14159", events_text)

    def test_t06_exact_boundaries_and_plan_history(self):
        self._signoff_stopa()
        # Construct vectors with exact MAC = 4 / 5 = 0.8 in IEEE-754:
        # v = [2, 1, 0, 0] (|v|^2 = 5), u = [1, 0, 0, 0] (|u|^2 = 1) -> dot^2 / (5*1) = 4/5 = 0.8
        measured = {
            "coord_unit": "m",
            "dof": "U3",
            "modes": [
                {
                    "label": "V1",
                    "type": "vertical",
                    "frequency_Hz": 2.0,
                    "sensors": [
                        {"name": "S1", "x": 0, "y": 0, "z": 0, "dof": "U3", "value": 2.0},
                        {"name": "S2", "x": 25, "y": 0, "z": 0, "dof": "U3", "value": 1.0},
                        {"name": "S3", "x": 50, "y": 0, "z": 0, "dof": "U3", "value": 0.0},
                        {"name": "S4", "x": 75, "y": 0, "z": 0, "dof": "U3", "value": 0.0},
                    ],
                },
            ],
        }
        code, raw = self._req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID, "source_name": "b.json", "measured": measured,
        })
        self.assertEqual(code, 200, raw.decode("utf-8"))

        # Exact error = +5.0% -> f_calc = 2.1 Hz
        nodes = self._base_nodes()
        shapes = {
            1: {
                ("DECK", 1): (0, 0, 1.0),
                ("DECK", 2): (0, 0, 0.0),
                ("DECK", 3): (0, 0, 0.0),
                ("DECK", 4): (0, 0, 0.0),
                ("DECK", 5): (0, 0, 0.0),
            }
        }
        self._store_result("v01", make_result_zip({1: 2.1}, nodes, shapes, self.model_sha))

        # Plan 1: strict (< 5%, > 0.8) -> FAIL / not_met
        code, raw = self._req("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": None,
            "modes": [{
                "label": "V1", "role": "required",
                "freq_tol_pct": 5.0, "freq_op": "<",
                "mac_min": 0.8, "mac_op": ">",
                "pinned_mode": None, "pinned_version": None,
            }],
            "locked_params": ["materials.STEEL.nu"],
            "idempotencyKey": "p1",
        })
        self.assertEqual(code, 200, raw.decode("utf-8"))
        plan1 = json.loads(raw)["plan"]

        # Verify plan_sha256 matches canonical contract rule
        body_wo = {k: v for k, v in plan1.items() if k != "plan_sha256"}
        expected_sha = hashlib.sha256(
            json.dumps(body_wo, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        self.assertEqual(plan1["plan_sha256"], expected_sha)

        code, raw = self._req("POST", "/fem/tasks/calibration/evaluate", {
            "task": TASK_ID, "run": RUN_ID, "result_version": "v01",
        })
        self.assertEqual(code, 200, raw.decode("utf-8"))
        ev1 = json.loads(raw)["evaluation"]
        self.assertEqual(ev1["overall"], "not_met")
        self.assertEqual(ev1["modes"][0]["status"], "fail")
        self.assertAlmostEqual(ev1["modes"][0]["error_pct"], 5.0, places=12)
        self.assertAlmostEqual(ev1["modes"][0]["mac"], 0.8, places=12)

        # Coverage check: 2.1 < 1.5 * 2.0 = 3.0 -> ok == False
        self.assertFalse(ev1["coverage"]["ok"])

        # Modifying frozen plan without reason -> 400
        code, _ = self._req("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": plan1["plan_id"],
            "modes": [{
                "label": "V1", "role": "required",
                "freq_tol_pct": 5.0, "freq_op": "<=",
                "mac_min": 0.8, "mac_op": ">=",
                "pinned_mode": None, "pinned_version": None,
            }],
            "locked_params": [],
        })
        self.assertEqual(code, 400)

        # Plan 2: inclusive (<= 5%, >= 0.8) -> PASS / met
        code, raw = self._req("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": plan1["plan_id"],
            "reason": "Use inclusive boundary operators",
            "modes": [{
                "label": "V1", "role": "required",
                "freq_tol_pct": 5.0, "freq_op": "<=",
                "mac_min": 0.8, "mac_op": ">=",
                "pinned_mode": None, "pinned_version": None,
            }],
            "locked_params": [],
            "idempotencyKey": "p2",
        })
        self.assertEqual(code, 200, raw.decode("utf-8"))
        plan2 = json.loads(raw)["plan"]
        self.assertEqual(plan2["version"], 2)

        # Idempotent retry returns duplicate
        code, raw = self._req("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": plan1["plan_id"],
            "reason": "Use inclusive boundary operators",
            "modes": plan2["modes"],
            "locked_params": [],
            "idempotencyKey": "p2",
        })
        self.assertEqual(code, 200)
        self.assertTrue(json.loads(raw)["duplicate"])

        code, raw = self._req("POST", "/fem/tasks/calibration/evaluate", {
            "task": TASK_ID, "run": RUN_ID, "result_version": "v01",
        })
        self.assertEqual(code, 200, raw.decode("utf-8"))
        ev2 = json.loads(raw)["evaluation"]
        self.assertEqual(ev2["overall"], "met")
        self.assertEqual(ev2["modes"][0]["status"], "pass")

        # Old plan and old evaluation are still preserved!
        ev_dir = self.run_dir / "site" / "calibration" / "evaluations"
        self.assertTrue((ev_dir / f"{ev1['evaluation_id']}.json").is_file())
        self.assertTrue((ev_dir / f"{ev2['evaluation_id']}.json").is_file())
        plans_lines = (self.run_dir / "site" / "calibration" / "plans.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(plans_lines), 2)

    def test_concurrent_freeze_only_first_succeeds(self):
        self._signoff_stopa()
        self._req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID,
            "measured": {"units_length": "m", "modes": [{"label": "V1", "frequency": 1.5}]},
        })
        results = []
        barrier = threading.Barrier(2)

        def worker(idx):
            barrier.wait()
            code, raw = self._req("POST", "/fem/tasks/calibration/plan", {
                "task": TASK_ID, "run": RUN_ID,
                "expected_plan_id": None,
                "modes": [{
                    "label": "V1", "role": "required",
                    "freq_tol_pct": 5.0, "freq_op": "<=",
                    "mac_min": 0.8, "mac_op": ">=",
                    "pinned_mode": None, "pinned_version": None,
                }],
                "locked_params": [],
                "idempotencyKey": f"race-{idx}",
            })
            results.append((code, json.loads(raw)))

        t1 = threading.Thread(target=worker, args=(1,))
        t2 = threading.Thread(target=worker, args=(2,))
        t1.start(); t2.start()
        t1.join(); t2.join()
        codes = sorted(r[0] for r in results)
        self.assertEqual(codes, [200, 409])
        conflict = next(r[1] for r in results if r[0] == 409)
        self.assertEqual(conflict.get("code"), "plan_conflict")

    def test_t05_ambiguity_few_sensors_freq_only_shuffled_and_hidden_holdout(self):
        self._signoff_stopa()
        holdout_secret_freq = 9.87654
        measured = {
            "units_length": "m",
            "modes": [
                {
                    "label": "V1", "type": "vertical", "frequency": 2.0,
                    "shape": [
                        {"sensor": "S1", "x": 0, "y": 0, "z": 0, "direction": "Z", "value": 1.0},
                        {"sensor": "S2", "x": 25, "y": 0, "z": 0, "direction": "Z", "value": 0.8},
                        {"sensor": "S3", "x": 50, "y": 0, "z": 0, "direction": "Z", "value": 0.2},
                    ],
                },
                {
                    "label": "V_FEW", "type": "vertical", "frequency": 3.0,
                    "shape": [
                        {"sensor": "S1", "x": 0, "y": 0, "z": 0, "direction": "Z", "value": 1.0},
                        {"sensor": "S_FAR", "x": 50, "y": 20, "z": 0, "direction": "Z", "value": 0.5},
                    ],
                },
                {
                    "label": "V_NO_SHAPE", "type": "vertical", "frequency": 4.0,
                    "shape": None,
                },
                {
                    "label": "V_HOLD", "type": "vertical", "frequency": holdout_secret_freq,
                    "shape": [
                        {"sensor": "S1", "x": 0, "y": 0, "z": 0, "direction": "Z", "value": 1.0},
                        {"sensor": "S2", "x": 25, "y": 0, "z": 0, "direction": "Z", "value": -1.0},
                        {"sensor": "S3", "x": 50, "y": 0, "z": 0, "direction": "Z", "value": 0.5},
                    ],
                },
            ],
        }
        code, raw = self._req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID, "measured": measured,
        })
        self.assertEqual(code, 200, raw.decode("utf-8"))

        # GET before freeze marks modes as visible_before_freeze
        code, raw = self._req("GET", f"/fem/tasks/calibration?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 200)
        self.assertIn("V_HOLD", json.loads(raw)["visibleBeforeFreeze"])

        plan_modes = [
            {"label": "V1", "role": "required", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">=", "pinned_mode": None, "pinned_version": None},
            {"label": "V_FEW", "role": "report", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">=", "pinned_mode": None, "pinned_version": None},
            {"label": "V_NO_SHAPE", "role": "report", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">=", "pinned_mode": None, "pinned_version": None},
            {"label": "V_HOLD", "role": "holdout", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">=", "pinned_mode": None, "pinned_version": None},
        ]
        code, raw = self._req("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID, "expected_plan_id": None, "modes": plan_modes, "locked_params": [],
        })
        self.assertEqual(code, 200, raw.decode("utf-8"))
        plan = json.loads(raw)["plan"]
        self.assertEqual(plan["visible_before_freeze"], ["V_HOLD"])

        nodes = self._base_nodes()
        freqs = {1: 2.01, 2: 2.03, 3: 4.02, 4: 9.90}
        shapes = {
            1: {("DECK", 1): (0, 0, 1.0), ("DECK", 2): (0, 0, 0.8), ("DECK", 3): (0, 0, 0.2), ("DECK", 4): (0, 0, 0.0), ("DECK", 5): (0, 0, 0.0)},
            2: {("DECK", 1): (0, 0, 1.0), ("DECK", 2): (0, 0, 0.78), ("DECK", 3): (0, 0, 0.25), ("DECK", 4): (0, 0, 0.0), ("DECK", 5): (0, 0, 0.0)},
            3: {("DECK", 1): (0, 0, 0.1), ("DECK", 2): (0, 0, 0.2), ("DECK", 3): (0, 0, 1.0), ("DECK", 4): (0, 0, 0.0), ("DECK", 5): (0, 0, 0.0)},
            4: {("DECK", 1): (0, 0, 1.0), ("DECK", 2): (0, 0, -1.0), ("DECK", 3): (0, 0, 0.5), ("DECK", 4): (0, 0, 0.0), ("DECK", 5): (0, 0, 0.0)},
        }
        self._store_result("v01", make_result_zip(freqs, nodes, shapes, self.model_sha, shuffle_nodes=False))
        self._store_result("v02", make_result_zip(freqs, nodes, shapes, self.model_sha, shuffle_nodes=True))

        code, raw1 = self._req("POST", "/fem/tasks/calibration/evaluate", {"task": TASK_ID, "run": RUN_ID, "result_version": "v01"})
        self.assertEqual(code, 200, raw1.decode("utf-8"))
        raw1_text = raw1.decode("utf-8")
        self.assertNotIn("9.87654", raw1_text)
        ev1 = json.loads(raw1_text)["evaluation"]

        # Persisted file must NOT leak holdout value either
        ev_file = self.run_dir / "site" / "calibration" / "evaluations" / f"{ev1['evaluation_id']}.json"
        self.assertNotIn("9.87654", ev_file.read_text(encoding="utf-8"))

        by_label = {m["label"]: m for m in ev1["modes"]}
        self.assertEqual(by_label["V1"]["status"], "ambiguous")
        self.assertEqual(len(by_label["V1"]["candidates"]), 4)
        self.assertEqual(by_label["V_FEW"]["status"], "not_comparable")
        self.assertEqual(by_label["V_NO_SHAPE"]["status"], "not_comparable")
        self.assertIn("未验证振型", by_label["V_NO_SHAPE"]["mac_reason"])
        self.assertEqual(by_label["V_HOLD"]["status"], "hidden")
        self.assertIsNone(by_label["V_HOLD"]["measured_hz"])
        self.assertEqual(by_label["V_HOLD"]["candidates"], [])
        self.assertEqual(ev1["overall"], "undetermined")

        # Shuffled node order gives identical candidates MACs
        code, raw2 = self._req("POST", "/fem/tasks/calibration/evaluate", {"task": TASK_ID, "run": RUN_ID, "result_version": "v02"})
        self.assertEqual(code, 200)
        ev2 = json.loads(raw2)["evaluation"]
        c1 = {m["label"]: m["candidates"] for m in ev1["modes"]}["V1"]
        c2 = {m["label"]: m["candidates"] for m in ev2["modes"]}["V1"]
        self.assertEqual(len(c1), len(c2))
        for a, b in zip(c1, c2):
            self.assertEqual(a["mode"], b["mode"])
            self.assertAlmostEqual(a["mac"], b["mac"], places=12)

        # Far sensor is excluded from mapping
        far = next(s for s in ev1["sensor_mapping"] if s["sensor"] == "S_FAR")
        self.assertFalse(far["included"])

    def test_pinned_mode_cross_version_and_zero_vector(self):
        self._signoff_stopa()
        measured = {
            "units_length": "m",
            "modes": [
                {
                    "label": "V1", "type": "vertical", "frequency": 2.0,
                    "shape": [
                        {"sensor": "S1", "x": 0, "y": 0, "z": 0, "direction": "Z", "value": 1.0},
                        {"sensor": "S2", "x": 25, "y": 0, "z": 0, "direction": "Z", "value": 0.5},
                        {"sensor": "S3", "x": 50, "y": 0, "z": 0, "direction": "Z", "value": -0.5},
                    ],
                },
                {
                    "label": "V_ZERO", "type": "vertical", "frequency": 3.0,
                    "shape": [
                        {"sensor": "S1", "x": 0, "y": 0, "z": 0, "direction": "Z", "value": 0.0},
                        {"sensor": "S2", "x": 25, "y": 0, "z": 0, "direction": "Z", "value": 0.0},
                        {"sensor": "S3", "x": 50, "y": 0, "z": 0, "direction": "Z", "value": 0.0},
                    ],
                },
            ],
        }
        code, _ = self._req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID, "measured": measured,
        })
        self.assertEqual(code, 200)

        nodes = self._base_nodes()
        shape_a = {("DECK", 1): (0, 0, 1.0), ("DECK", 2): (0, 0, 0.5), ("DECK", 3): (0, 0, -0.5), ("DECK", 4): (0, 0, 0.0), ("DECK", 5): (0, 0, 0.0)}
        shape_b = {("DECK", 1): (0, 0, 0.0), ("DECK", 2): (0, 0, -0.5), ("DECK", 3): (0, 0, 0.5), ("DECK", 4): (0, 0, 1.0), ("DECK", 5): (0, 0, 0.0)}
        # In v01, shape_a is mode 1; in v02, modes swap so shape_a is mode 2
        self._store_result("v01", make_result_zip({1: 2.0, 2: 2.5}, nodes, {1: shape_a, 2: shape_b}, self.model_sha))
        self._store_result("v02", make_result_zip({1: 2.5, 2: 2.02}, nodes, {1: shape_b, 2: shape_a}, self.model_sha))

        code, raw = self._req("POST", "/fem/tasks/calibration/plan", {
            "task": TASK_ID, "run": RUN_ID, "expected_plan_id": None,
            "modes": [
                {"label": "V1", "role": "required", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">=", "pinned_mode": 1, "pinned_version": "v01"},
                {"label": "V_ZERO", "role": "report", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">=", "pinned_mode": None, "pinned_version": None},
            ],
            "locked_params": [],
        })
        self.assertEqual(code, 200, raw.decode("utf-8"))

        # Evaluate on v02: pinned mode 1 of v01 must track to mode 2 of v02 via whole-model MAC
        code, raw = self._req("POST", "/fem/tasks/calibration/evaluate", {"task": TASK_ID, "run": RUN_ID, "result_version": "v02"})
        self.assertEqual(code, 200, raw.decode("utf-8"))
        ev = json.loads(raw)["evaluation"]
        by_label = {m["label"]: m for m in ev["modes"]}
        self.assertEqual(by_label["V1"]["calc_mode"], 2)
        self.assertEqual(by_label["V1"]["status"], "pass")
        self.assertEqual(by_label["V_ZERO"]["status"], "not_comparable")
        self.assertEqual(ev["overall"], "met")

    def test_plan_does_not_cover_replaced_measured_data(self):
        self._signoff_stopa()

        def upload(freq):
            code, raw = self._req("POST", "/fem/tasks/calibration/measured", {
                "task": TASK_ID, "run": RUN_ID,
                "measured": {"units_length": "m", "modes": [{"label": "V1", "frequency": 1.5}, {"label": "H1", "frequency": freq}]},
            })
            self.assertEqual(code, 200, raw)
            return json.loads(raw)["measured"]

        def freeze(expected, key, reason=None):
            code, raw = self._req("POST", "/fem/tasks/calibration/plan", {
                "task": TASK_ID, "run": RUN_ID, "expected_plan_id": expected, "reason": reason, "idempotencyKey": key,
                "modes": [{"label": "V1", "role": "required"}, {"label": "H1", "role": "holdout"}], "locked_params": [],
            })
            self.assertEqual(code, 200, raw)
            return json.loads(raw)["plan"]

        upload(3.0)
        # The upload already showed H1 to the engineer: not a blind check, whether or not the page was reloaded
        plan = freeze(None, "p1")
        self.assertEqual(plan["visible_before_freeze"], ["H1"])
        shown = {m["label"]: m for m in upload(3.3)["modes"]}
        self.assertEqual(shown["H1"]["frequency"], 3.3)
        code, raw = self._req("GET", f"/fem/tasks/calibration?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 200)
        self.assertFalse(json.loads(raw)["planMatchesMeasured"])
        code, raw = self._req("POST", "/fem/tasks/calibration/evaluate", {"task": TASK_ID, "run": RUN_ID, "result_version": "v01"})
        self.assertNotEqual(code, 200)
        with self.assertRaises(connector.FemResultMismatch) as caught:
            self._store_result("v01", b"")
            with patch.object(connector, "_fem_cal_load_modal_from_result", side_effect=AssertionError("must refuse first")):
                connector.fem_cal_evaluate(self.run_dir.resolve(), "v01")
        self.assertEqual(caught.exception.code, "plan_measured_mismatch")
        self.assertEqual(freeze(plan["plan_id"], "p2", "新实测数据")["visible_before_freeze"], ["H1"])
        self.assertEqual(len(list((self.run_dir / "site" / "calibration" / "measured").glob("*.json"))), 2)
        code, _ = self._req("POST", "/fem/tasks/calibration/evaluate", {
            "task": TASK_ID, "run": RUN_ID, "result_version": "v01", "reveal_holdout": True})
        self.assertEqual(code, 400)


if __name__ == "__main__":
    unittest.main()
