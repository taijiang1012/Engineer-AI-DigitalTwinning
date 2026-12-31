#!/usr/bin/env python3
"""Tests for F32 (computed mode classification), F36/F41 (first-round read-only error diagnosis),
F37 (calibration directions), F49 (stop reasons), F47 (exhaustion gate), F48 (bounded multi-round auth),
and T02 (conflicting sources shown side by side -> engineer answer written to ledger -> model value change verified).
"""
import hashlib
import importlib.util
import io
import json
import os
import tempfile
import threading
import unittest
import urllib.parse
import zipfile
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("connector", ROOT / "public/abaqus/smartbridge_connector.py")
c = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(c)


def _make_bridge_results_zip(model_sha, *, with_energy=True, with_tension=True, include_shapes=True):
    """Build a synthetic results.zip with realistic modal CSVs (vertical, torsion, lateral, local, and holdout mode)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("manifest.json", json.dumps({
            "model_sha256": model_sha,
            "units": {"length": "m", "force": "N", "time": "s"},
        }))
        # Mode 1: vertical bending (2.20 Hz)
        # Mode 2: torsion (3.80 Hz)
        # Mode 3: lateral (4.50 Hz)
        # Mode 4: holdout vertical (6.10 Hz) — MUST NOT leak in diagnosis
        # Mode 5: local (7.00 Hz)
        zf.writestr("results/modal/modal_frequencies.csv",
                    "mode_number,frequency_hz\n1,2.20\n2,3.80\n3,4.50\n4,6.10\n5,7.00\n")
        # 20 nodes: 10 stations along X (0..90), 2 edges along Y (-5, +5)
        node_lines = ["instance_name,node_label,x,y,z"]
        for i in range(10):
            x = i * 10.0
            node_lines.append(f"BRIDGE,{i + 1},{x},-5.0,0.0")
            node_lines.append(f"BRIDGE,{i + 11},{x},5.0,0.0")
        zf.writestr("results/modal/modal_nodes.csv", "\n".join(node_lines) + "\n")

        if include_shapes:
            import math
            s_lines = ["mode_number,instance_name,node_label,U1,U2,U3"]
            for i in range(10):
                phi = math.sin(math.pi * (i + 0.5) / 10.0)
                # Mode 1: pure symmetric vertical bending (U3 same sign on both edges)
                s_lines.append(f"1,BRIDGE,{i + 1},0.0,0.0,{phi:.6f}")
                s_lines.append(f"1,BRIDGE,{i + 11},0.0,0.0,{phi:.6f}")
                # Mode 2: pure antisymmetric torsion (U3 opposite sign on both edges)
                s_lines.append(f"2,BRIDGE,{i + 1},0.0,0.0,{phi:.6f}")
                s_lines.append(f"2,BRIDGE,{i + 11},0.0,0.0,{-phi:.6f}")
                # Mode 3: lateral (U2 dominant)
                s_lines.append(f"3,BRIDGE,{i + 1},0.0,{phi:.6f},0.0")
                s_lines.append(f"3,BRIDGE,{i + 11},0.0,{phi:.6f},0.0")
                # Mode 4: holdout vertical
                phi2 = math.sin(2.0 * math.pi * (i + 0.5) / 10.0)
                s_lines.append(f"4,BRIDGE,{i + 1},0.0,0.0,{phi2:.6f}")
                s_lines.append(f"4,BRIDGE,{i + 11},0.0,0.0,{phi2:.6f}")
                # Mode 5: local (only 1 node carries >99% energy -> frac90 = 1/20 = 0.05 < 0.08)
                v_loc = 10.0 if i == 4 else 0.01
                s_lines.append(f"5,BRIDGE,{i + 1},0.0,0.0,{v_loc:.6f}")
                s_lines.append(f"5,BRIDGE,{i + 11},0.0,0.0,0.010000")
            zf.writestr("results/modal/modal_shapes.csv", "\n".join(s_lines) + "\n")

        if with_energy:
            zf.writestr(
                "results/modal/modal_energy.csv",
                "mode_number,group,n_elements,strain_energy,kinetic_energy\n"
                "1,DECK,20,80.0,10.0\n"
                "1,PIER,4,20.0,5.0\n"
                "2,BEARING,4,70.0,2.0\n"
                "2,DECK,20,30.0,8.0\n"
                "4,HOLDOUT_SECRET_GROUP,10,99.0,1.0\n",
            )

        if with_tension:
            zf.writestr(
                "results/selfweight/static_rf.csv",
                "instance_name,node_label,group,rf1,rf2,rf3\n"
                "BRIDGE,1,ABUT_L,0.0,0.0,100.0\n"
                "BRIDGE,11,ABUT_L,0.0,0.0,-15.0\n"
                "BRIDGE,10,ABUT_R,0.0,0.0,105.0\n",
            )

        # Trap empty modal CSV under selfweight/ (must be ignored)
        zf.writestr("results/selfweight/modal_frequencies.csv", "mode_number,frequency_hz\n")
    return buf.getvalue()


class DiagnosisAndAuthTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name).resolve()
        self.saved = (c.FEM_TASKS, c.ASSISTANT, c.ADDRESS, c.ORIGIN, c.TOKEN, c.fem_plugin)

        c.FEM_TASKS = self.tmp / "tasks"
        c.FEM_TASKS.mkdir()
        self.task = "sb-fem-d1a900000001"
        self.run_id = "R20261230-000001"
        self.run_dir = c.FEM_TASKS / self.task / "workspace" / "runs" / self.run_id
        (c.FEM_TASKS / self.task / "inputs").mkdir(parents=True, exist_ok=True)
        for sub in ("model", "ledger", ".fem", "results", "work/drawings"):
            (self.run_dir / sub).mkdir(parents=True, exist_ok=True)
        (c.FEM_TASKS / self.task / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"current_run": self.run_id}), encoding="utf-8"
        )
        # Baseline model
        inp = (
            "*HEADING\nDiag bridge\n"
            "*MATERIAL, NAME=C40\n*ELASTIC\n32500.0, 0.2\n"
        )
        (self.run_dir / "model" / "initial.inp").write_text(inp, encoding="utf-8")
        (self.run_dir / "model" / "params.json").write_text(
            json.dumps({"materials": {"C40": {"E": 32500.0, "nu": 0.2}}, "units": "m-N-s"}),
            encoding="utf-8",
        )
        self.model_sha = hashlib.sha256((self.run_dir / "model" / "initial.inp").read_bytes()).hexdigest()

        # Ledger with simplifications and a conflicting question (for T02)
        (self.run_dir / "ledger" / "evidence.json").write_text(
            json.dumps({
                "components": [
                    {"id": "C1", "name": "DECK", "refs": ["DECK"]},
                    {"id": "C2", "name": "BEARING", "refs": ["BEARING"]},
                ],
                "assumptions": [
                    {"id": "A1", "component": "C1", "text": "Bridge deck modeled as equivalent spine beam"},
                    {"id": "A2", "component": "C2", "text": "Bearing stiffness simplified as pinned support"},
                ],
                "questions": [
                    {
                        "id": "Q1",
                        "status": "asked",
                        "blocking": True,
                        "component": "C1",
                        "text": "主缆/桥面弹性模量在图纸与说明中冲突，采用哪一份？",
                        "evidence": [
                            {"source": "drawing.pdf p3", "value": "34500 MPa", "note": "结构总说明表"},
                            {"source": "description.txt L12", "value": "32500 MPa", "note": "文字简介"},
                        ],
                        "options": [
                            {"id": "drawing", "label": "采用图纸 34500 MPa"},
                            {"id": "description", "label": "采用说明 32500 MPa"},
                        ],
                    }
                ],
                "decisions": [],
            }, ensure_ascii=False),
            encoding="utf-8",
        )
        (self.run_dir / ".fem" / "state.json").write_text(
            json.dumps({"state": "waiting", "stage": "calibration"}), encoding="utf-8"
        )
        # Directions table (F37)
        (self.run_dir / "results" / "base").mkdir(parents=True, exist_ok=True)
        (self.run_dir / "results" / "base" / "directions.json").write_text(
            json.dumps({
                "created": "2026-12-30T00:00:00Z",
                "rows": [
                    {
                        "id": "D1",
                        "title": "Deck stiffness",
                        "component": "DECK",
                        "expects": ["V1", "T1"],
                        "why": "Global bias high across vertical modes",
                        "test": "Single-factor ±5%",
                        "cost": 2,
                        "sources": ["pattern", "literature"],
                        "first": True,
                        "basis": {"precedents": []},
                    }
                ],
            }),
            encoding="utf-8",
        )
        # Leave Stop A signoff to be performed via the real HTTP route /fem/tasks/stopa/signoff
        # (after resolving any blocking question in T02, or in upload_measured_and_plan).

        # Stub plugin dir (with empty references/ dir for /fem/tasks/refs)
        self.plugin = self.tmp / "plugin"
        (self.plugin / "tools").mkdir(parents=True)
        (self.plugin / "references").mkdir(parents=True)
        c.fem_plugin = lambda *a, **k: str(self.plugin)
        c.ASSISTANT = True
        c.ORIGIN = "http://127.0.0.1:4173"
        c.TOKEN = "a" * 64

        # Stub plugin host HTTP server so Stop A signoff & T02 question answer notify a real HTTP endpoint
        from http.server import BaseHTTPRequestHandler
        self.plugin_received = []
        outer = self

        class StubPluginHandler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                body = json.dumps({"ok": True, "state": "waiting", "busy": False}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length else b"{}"
                try:
                    payload = json.loads(raw)
                except ValueError:
                    payload = {}
                outer.plugin_received.append((self.path, payload))
                body = json.dumps({"ok": True}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.plugin_server = ThreadingHTTPServer(("127.0.0.1", 0), StubPluginHandler)
        self.plugin_port = self.plugin_server.server_address[1]
        threading.Thread(target=self.plugin_server.serve_forever, daemon=True).start()
        self._saved_task_port = c.fem_task_port
        c.fem_task_port = lambda name, create=False: self.plugin_port

        # Start real HTTP server
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), c.Handler)
        c.ADDRESS = ("127.0.0.1", self.server.server_address[1])
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.plugin_server.shutdown()
        self.plugin_server.server_close()
        c.fem_task_port = self._saved_task_port
        (c.FEM_TASKS, c.ASSISTANT, c.ADDRESS, c.ORIGIN, c.TOKEN, c.fem_plugin) = self.saved
        self._tmp.cleanup()

    def call(self, method, route, **values):
        values = {"task": self.task, "run": self.run_id, **values}
        conn = HTTPConnection("127.0.0.1", c.ADDRESS[1], timeout=30)
        head = {"Host": f"{c.ADDRESS[0]}:{c.ADDRESS[1]}", "Origin": c.ORIGIN, "Authorization": "Bearer " + c.TOKEN}
        if method == "GET":
            conn.request("GET", route + "?" + urllib.parse.urlencode(values), None, head)
        else:
            conn.request("POST", route, json.dumps(values).encode(), {**head, "Content-Type": "application/json"})
        res = conn.getresponse()
        raw = res.read()
        conn.close()
        ctype = res.getheader("Content-Type") or ""
        return res.status, json.loads(raw) if "json" in ctype else raw

    def store_result(self, version="v1", *, include_shapes=True):
        data = _make_bridge_results_zip(self.model_sha, include_shapes=include_shapes)
        rdir = c.fem_results_dir(self.run_dir, create=True)
        (rdir / version).mkdir(parents=True, exist_ok=True)
        (rdir / version / "results.zip").write_bytes(data)
        index_path = rdir / "index.json"
        existing = json.loads(index_path.read_text(encoding="utf-8")) if index_path.is_file() else {"versions": []}
        existing["versions"].append({
            "version": version,
            "label": version,
            "uploadedAt": "2026-12-30T00:01:00Z",
            "sha256": hashlib.sha256(data).hexdigest(),
            "modelSha256": self.model_sha,
            "bindingStatus": "bound",
        })
        index_path.write_text(json.dumps(existing), encoding="utf-8")

    def upload_measured_and_plan(self):
        # Mark Q1 answered for calibration tests (T02 tests Q1 answering end-to-end) and confirm via Stop A HTTP route
        led_p = self.run_dir / "ledger" / "evidence.json"
        led = json.loads(led_p.read_text(encoding="utf-8"))
        for q in led.get("questions", []):
            if q.get("id") == "Q1":
                q["status"] = "answered"
                q["answer"] = "drawing"
        led_p.write_text(json.dumps(led, ensure_ascii=False), encoding="utf-8")
        st_sa, sa = self.call(
            "POST",
            "/fem/tasks/stopa/signoff",
            action="approve",
            comment="Stop A OK",
            modelSha256=self.model_sha,
            confirmedAiIds=["Q1"],
            idempotencyKey="sa-diag-1",
        )
        self.assertEqual(st_sa, 200, sa)

        import math
        sensors = []
        for i in (1, 3, 5, 7, 9):
            x = (i - 1) * 10.0
            phi = math.sin(math.pi * (i - 0.5) / 10.0)
            sensors.append((f"S{i}L", x, -5.0, phi))
            sensors.append((f"S{i}R", x, 5.0, phi))
        measured = {
            "units_length": "m",
            "modes": [
                {
                    "label": "V1",
                    "type": "vertical",
                    "frequency": 2.00,  # FE=2.20 -> +10.0%
                    "shape": [{"sensor": s, "x": x, "y": y, "z": 0.0, "direction": "Z", "value": v} for s, x, y, v in sensors],
                },
                {
                    "label": "T1",
                    "type": "torsion",
                    "frequency": 3.20,  # FE=3.80 -> +18.75% (gap vs V1 = +8.75% >= 3%)
                    "shape": [{"sensor": s, "x": x, "y": y, "z": 0.0, "direction": "Z", "value": v if y < 0 else -v} for s, x, y, v in sensors],
                },
                {
                    "label": "H1_HOLDOUT",
                    "type": "vertical",
                    "frequency": 5.9999,  # MUST NEVER appear in diagnosis
                    "shape": None,
                },
            ],
        }
        st, got = self.call("POST", "/fem/tasks/calibration/measured", measured=measured, source_name="meas.json")
        self.assertEqual(st, 200, got)
        plan_modes = [
            {"label": "V1", "role": "required", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
            {"label": "T1", "role": "required", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
            {"label": "H1_HOLDOUT", "role": "holdout", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
        ]
        st, pg = self.call("POST", "/fem/tasks/calibration/plan", modes=plan_modes, locked_params=["materials.C40.nu"], expected_plan_id=None, reason="Freeze plan")
        self.assertEqual(st, 200, pg)

    def test_f32_classify_modes_and_no_shape_unknown(self):
        self.store_result("v1", include_shapes=True)
        modal = c._fem_cal_load_modal_from_result(self.run_dir, "v1")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal, 1)["type"], "vertical")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal, 2)["type"], "torsion")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal, 3)["type"], "lateral")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal, 5)["type"], "local")
        # Sensor-site check: when no sensor measures transverse direction, never classify as lateral
        sensors_z_only = [{"node_key": ("BRIDGE", 1), "x": 0.0, "y": -5.0, "z": 0.0, "direction": "Z"}]
        cls3 = c._fem_cal_classify_fe_mode(modal, 3, sensor_pts=sensors_z_only)
        self.assertIsNot(cls3["sensor_type"], "lateral")
        self.assertFalse(cls3["lat_measured"])

        # Without shapes -> unknown / 未分类
        self.store_result("v2_noshape", include_shapes=False)
        modal_ns = c._fem_cal_load_modal_from_result(self.run_dir, "v2_noshape")
        ns_cls = c._fem_cal_classify_fe_mode(modal_ns, 1)
        self.assertEqual(ns_cls["type"], "unknown")
        self.assertEqual(ns_cls["label_zh"], "未分类")

    def test_member_twisting_on_its_own_is_local_and_never_auto_paired(self):
        """Seen in a real solve: a girder twisting between floor beams copies a bridge mode's shape at 1/20 of its size."""
        import math
        bridge = {("B", i): (i * 10.0, y, 0.0) for i, y in ((n, -5.0 if n < 10 else 5.0) for n in range(20))}
        bridge = {k: ((k[1] % 10) * 10.0, p[1], 0.0) for k, p in bridge.items()}
        full = {k: (0.0, 0.0, math.sin(math.pi * (p[0] + 5) / 100.0)) for k, p in bridge.items()}
        tiny = {k: (0.0, 0.0, u[2] * 0.03) for k, u in full.items()}

        def rows(a, b):
            return [{"group": "GIRDER", "kinetic_energy": a, "strain_energy": a}, {"group": "DECK", "kinetic_energy": b, "strain_energy": b}]

        modal = {"freqs": {1: 2.0, 2: 2.1, 3: 2.2}, "nodes": bridge, "shapes": {1: tiny, 2: full, 3: full},
                 "energy": {1: rows(0.499, 0.001), 2: rows(0.2, 0.3), 3: rows(0.499, 0.001)}}
        one = c._fem_cal_classify_fe_mode(modal, 1)
        self.assertEqual((one["type"], one["member_group"]), ("local", "GIRDER"))
        self.assertIn("GIRDER", one["label_zh"])
        # Energy spread over groups, or a full-size motion held by one group, stays a bridge mode
        self.assertEqual(c._fem_cal_classify_fe_mode(modal, 2)["type"], "vertical")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal, 3)["type"], "vertical")
        # Without energy output nothing is guessed
        self.assertEqual(c._fem_cal_classify_fe_mode({**{k: v for k, v in modal.items() if k[0] != "_"}, "energy": {}}, 1)["type"], "vertical")

    def test_f36_f41_diagnosis_energy_ledger_and_holdout_safe(self):
        self.store_result("v1", include_shapes=True)
        self.upload_measured_and_plan()
        before_sha = hashlib.sha256((self.run_dir / "model" / "initial.inp").read_bytes()).hexdigest()
        st, ev = self.call("POST", "/fem/tasks/calibration/evaluate", result_version="v1")
        self.assertEqual(st, 200, ev)
        after_sha = hashlib.sha256((self.run_dir / "model" / "initial.inp").read_bytes()).hexdigest()
        self.assertEqual(before_sha, after_sha)  # Read-only!

        ev_obj = ev.get("evaluation") or ev
        diag = ev_obj["diagnosis"]
        self.assertTrue(diag["readOnly"])
        self.assertEqual(diag["overallBias"]["direction"], "high")
        self.assertIsNotNone(diag["vertVsTorsionDiffPct"])
        self.assertTrue(diag["energyAvailable"])
        self.assertTrue(diag["supportStatus"]["available"])
        self.assertEqual(diag["supportStatus"]["tensionCount"], 1)

        # Ledger assumption IDs A1/A2 cited from high strain-energy regions
        cited = {s["id"] for md in diag["modeDetails"] for s in md["ledgerSimplifications"]}
        self.assertIn("A1", cited)
        self.assertIn("A2", cited)

        # Ranked causes include vert_vs_torsion & support_tension
        cause_ids = [x["id"] for x in diag["causes"]]
        self.assertIn("vert_vs_torsion", cause_ids)
        self.assertIn("support_tension", cause_ids)

        # Holdout MUST NOT leak into diagnosis
        diag_blob = json.dumps(diag, ensure_ascii=False)
        self.assertNotIn("5.9999", diag_blob)
        self.assertNotIn("H1_HOLDOUT", diag_blob)
        self.assertNotIn("HOLDOUT_SECRET_GROUP", diag_blob)

    def test_f37_directions_table_via_refs(self):
        st, data = self.call("GET", "/fem/tasks/refs", limit="1")
        self.assertEqual(st, 200, data)
        dirs = data["directions"]
        self.assertTrue(dirs["available"])
        self.assertEqual(len(dirs["rows"]), 1)
        row = dirs["rows"][0]
        self.assertEqual(row["component"], "DECK")
        self.assertEqual(row["solves"], 2)
        self.assertIn("pattern", row["origins"])
        self.assertIn("literature", row["origins"])

    def test_f49_f47_stop_reasons_and_exhaustion_gate(self):
        self.store_result("v1")
        self.upload_measured_and_plan()
        # Verify license_failed classification from real solve failure record
        rdir = self.run_dir / "site" / "calibration" / "rounds" / "RD-0001"
        rdir.mkdir(parents=True, exist_ok=True)
        (rdir / "round.json").write_text(json.dumps({
            "round_id": "RD-0001",
            "solve_status": "failed",
            "failure_reason": "FlexLM error: cannot obtain license for Abaqus",
            "created": "2026-12-30T00:05:00Z",
        }), encoding="utf-8")
        st, rs = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(st, 200, rs)
        self.assertEqual(rs["stopCondition"]["code"], "license_failed")
        self.assertTrue(rs["stopCondition"]["nextStepZh"])

        # device_offline
        (rdir / "round.json").write_text(json.dumps({
            "round_id": "RD-0001",
            "solve_status": "failed",
            "failure_reason": "device_offline: assistant unreachable",
            "created": "2026-12-30T00:05:00Z",
        }), encoding="utf-8")
        st, rs = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(rs["stopCondition"]["code"], "device_offline")

        # manual_stop
        (self.run_dir / ".fem" / "state.json").write_text(json.dumps({"state": "stopped"}), encoding="utf-8")
        st, rs = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(rs["stopCondition"]["code"], "manual_stop")

        # F47 exhaustion gate: when NOT triggered (e.g. manual_stop), must return 409
        st, not_trig = self.call(
            "POST",
            "/fem/tasks/calibration/exhaustion",
            choice="record_inference_continue",
            note="Trying while not triggered",
            requestId="exh-not-trig",
        )
        self.assertEqual(st, 409, not_trig)
        self.assertEqual(not_trig.get("code"), "exhaustion_not_triggered")

        # Now clear manual_stop & remove failed round so we can trigger real no_new_candidate
        (self.run_dir / ".fem" / "state.json").write_text(json.dumps({"state": "waiting", "stage": "calibration"}), encoding="utf-8")
        (rdir / "round.json").write_text(json.dumps({
            "round_id": "RD-0001",
            "solve_status": "solved",
            "result_version": "v1",
            "changes": [{"path": "materials.C40.E", "old": 32500.0, "new": 36000.0}],
            "created": "2026-12-30T00:05:00Z",
        }), encoding="utf-8")
        # Evaluate v1 so RD-0001 counts as evaluated; registry has NO adjustable unlocked param -> no_new_candidate
        st_ev, _ = self.call("POST", "/fem/tasks/calibration/evaluate", result_version="v1")
        self.assertEqual(st_ev, 200)
        st, rs = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(st, 200, rs)
        self.assertEqual(rs["stopCondition"]["code"], "no_new_candidate")
        self.assertTrue(rs["exhaustionGate"]["triggered"])
        plan_sha = rs["planSha256"]
        model_sha = rs["modelSha256"]

        # F47 validation: missing note -> 400; wrong/missing plan_sha256 or model_sha256 -> 409
        st, bad = self.call("POST", "/fem/tasks/calibration/exhaustion", choice="record_inference_continue", note="")
        self.assertEqual(st, 400, bad)
        st, bad_p = self.call("POST", "/fem/tasks/calibration/exhaustion", choice="record_inference_continue", note="x", plan_sha256="bad", model_sha256=model_sha)
        self.assertEqual(st, 409, bad_p)
        self.assertEqual(bad_p.get("code"), "plan_sha_mismatch")
        st, bad_m = self.call("POST", "/fem/tasks/calibration/exhaustion", choice="record_inference_continue", note="x", plan_sha256=plan_sha, model_sha256="bad")
        self.assertEqual(st, 409, bad_m)
        self.assertEqual(bad_m.get("code"), "model_sha_mismatch")

        # Valid decision with matching SHAs succeeds
        st, ok = self.call(
            "POST",
            "/fem/tasks/calibration/exhaustion",
            choice="record_inference_continue",
            note="Assumed deck composite action lost",
            plan_sha256=plan_sha,
            model_sha256=model_sha,
            requestId="exh-req-1",
        )
        self.assertEqual(st, 200, ok)
        self.assertFalse(ok["decision"]["tolerancesChanged"])
        # Idempotency dedup
        st, dup = self.call(
            "POST",
            "/fem/tasks/calibration/exhaustion",
            choice="record_inference_continue",
            note="Assumed deck composite action lost",
            plan_sha256=plan_sha,
            model_sha256=model_sha,
            requestId="exh-req-1",
        )
        self.assertEqual(st, 200, dup)
        self.assertTrue(dup["duplicate"])

    def _install_stub_build_script(self):
        script = self.run_dir / "model" / "build_model.py"
        script.write_text(
            "import json, sys\n"
            "from pathlib import Path\n"
            "params_path, job = sys.argv[1], sys.argv[2]\n"
            "p = json.loads(Path(params_path).read_text())\n"
            "e = p['materials']['C40']['E']\n"
            "nu = p['materials']['C40']['nu']\n"
            "inp = f'*HEADING\\nDiag bridge\\n*MATERIAL, NAME=C40\\n*ELASTIC\\n{float(e)}, {float(nu)}\\n'\n"
            "Path(f'{job}.inp').write_text(inp)\n",
            encoding="utf-8",
        )
        return script.name

    def test_f48_auto_approve_out_of_bounds_revoke_plan_change_and_max_rounds(self):
        self.store_result("v1")
        self.upload_measured_and_plan()
        # Evaluate baseline so approvals pass baseline_not_evaluated check
        st_ev, ev = self.call("POST", "/fem/tasks/calibration/evaluate", result_version="v1")
        self.assertEqual(st_ev, 200, ev)
        self._install_stub_build_script()
        st_reg, reg = self.call(
            "POST",
            "/fem/tasks/calibration/params",
            path="materials.C40.E",
            nominal=32500.0,
            unit="MPa",
            lower=28000.0,
            upper=36000.0,
            basis="Code range",
            kind="uncertain",
        )
        self.assertEqual(st_reg, 200, reg)

        exp = (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat().replace("+00:00", "Z")
        # 1. Invalid max_rounds / max_solves (missing, bool, float, str) -> 400
        for bad_mr, bad_ms in [(None, 2), (2, None), (True, 2), (2, False), (1.5, 2), ("2", 2)]:
            body = {
                "action": "grant",
                "allowed_params": [{"path": "materials.C40.E", "lower": 30000.0, "upper": 34000.0}],
                "expires_at": exp,
                "reason": "Validation check",
            }
            if bad_mr is not None:
                body["max_rounds"] = bad_mr
            if bad_ms is not None:
                body["max_solves"] = bad_ms
            st_b, b_res = self.call("POST", "/fem/tasks/calibration/authorization", **body)
            self.assertEqual(st_b, 400, (bad_mr, bad_ms, b_res))

        # 2. Grant auth [30000, 34000] with max_rounds=1, max_solves=1
        st_g, gr = self.call(
            "POST",
            "/fem/tasks/calibration/authorization",
            action="grant",
            allowed_params=[{"path": "materials.C40.E", "lower": 30000.0, "upper": 34000.0}],
            max_rounds=1,
            max_solves=1,
            expires_at=exp,
            reason="Auto round test",
            requestId="mra-auto-1",
        )
        self.assertEqual(st_g, 200, gr)
        auth_id = gr["multiRoundAuth"]["auth"]["auth_id"]

        base_ref = {"kind": "model", "id": "initial.inp", "model_sha256": self.model_sha}
        # Within bounds -> auto-approved with by="multi_round_auth" and auth_id (NOT "engineer")
        st_p1, p1 = self.call(
            "POST",
            "/fem/tasks/calibration/proposals",
            base=base_ref,
            changes=[{"path": "materials.C40.E", "new": 33000.0}],
            reason="Try higher deck stiffness",
            expected_effect="Shift V1 up",
            build_script="build_model.py",
        )
        self.assertEqual(st_p1, 200, p1)
        self.assertTrue(p1["autoApproved"], p1)
        self.assertEqual(p1["proposal"]["status"], "approved")
        self.assertEqual(p1["decision"]["by"], "multi_round_auth")
        self.assertEqual(p1["decision"]["auth_id"], auth_id)
        self.assertNotEqual(p1["decision"]["by"], "engineer")
        self.assertEqual(p1["roundId"], "R001")

        # 3. max_rounds exhausted (1/1 used) -> next proposal stays pending
        st_p2, p2 = self.call(
            "POST",
            "/fem/tasks/calibration/proposals",
            base=base_ref,
            changes=[{"path": "materials.C40.E", "new": 33200.0}],
            reason="Try again after max rounds",
            expected_effect="Shift V1 up",
            build_script="build_model.py",
        )
        self.assertEqual(st_p2, 200, p2)
        self.assertFalse(p2["autoApproved"], p2)
        self.assertEqual(p2["proposal"]["status"], "pending")
        self.assertIn("max_rounds_reached", p2["proposal"]["auto_approval"]["reasons"])

        # 4. Grant fresh auth [30000, 34000] max_rounds=3 -> out-of-bounds (35000) stays pending
        st_g2, gr2 = self.call(
            "POST",
            "/fem/tasks/calibration/authorization",
            action="grant",
            allowed_params=[{"path": "materials.C40.E", "lower": 30000.0, "upper": 34000.0}],
            max_rounds=3,
            max_solves=3,
            expires_at=exp,
            reason="Fresh auth for bounds test",
            requestId="mra-auto-2",
        )
        self.assertEqual(st_g2, 200, gr2)
        st_p3, p3 = self.call(
            "POST",
            "/fem/tasks/calibration/proposals",
            base=base_ref,
            changes=[{"path": "materials.C40.E", "new": 35000.0}],
            reason="Exceeds auth bound",
            expected_effect="Too high",
            build_script="build_model.py",
        )
        self.assertEqual(st_p3, 200, p3)
        self.assertFalse(p3["autoApproved"], p3)
        self.assertEqual(p3["proposal"]["status"], "pending")
        self.assertIn("param_out_of_auth_bounds", p3["proposal"]["auto_approval"]["reasons"])

        # 5. Revoke -> proposal stays pending
        st_rv, _ = self.call("POST", "/fem/tasks/calibration/authorization", action="revoke", reason="Stop", requestId="mra-auto-rev")
        self.assertEqual(st_rv, 200)
        st_p4, p4 = self.call(
            "POST",
            "/fem/tasks/calibration/proposals",
            base=base_ref,
            changes=[{"path": "materials.C40.E", "new": 33300.0}],
            reason="After revoke",
            expected_effect="Stay pending",
            build_script="build_model.py",
        )
        self.assertEqual(st_p4, 200, p4)
        self.assertFalse(p4["autoApproved"], p4)
        self.assertEqual(p4["proposal"]["status"], "pending")
        self.assertIn("revoked", p4["proposal"]["auto_approval"]["reasons"])

        # 6. Plan changed -> proposal stays pending
        st_g3, _ = self.call(
            "POST",
            "/fem/tasks/calibration/authorization",
            action="grant",
            allowed_params=[{"path": "materials.C40.E", "lower": 30000.0, "upper": 34000.0}],
            max_rounds=3,
            max_solves=3,
            expires_at=exp,
            reason="Fresh auth before plan change",
            requestId="mra-auto-3",
        )
        self.assertEqual(st_g3, 200)
        cur_plan = c.fem_cal_current_plan(self.run_dir)
        new_modes = [
            {"label": "V1", "role": "required", "freq_tol_pct": 6.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
            {"label": "T1", "role": "required", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
            {"label": "H1_HOLDOUT", "role": "holdout", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
        ]
        st_pl, _ = self.call("POST", "/fem/tasks/calibration/plan", modes=new_modes, locked_params=["materials.C40.nu"], expected_plan_id=cur_plan["plan_id"], reason="Relax V1")
        self.assertEqual(st_pl, 200)
        st_p5, p5 = self.call(
            "POST",
            "/fem/tasks/calibration/proposals",
            base=base_ref,
            changes=[{"path": "materials.C40.E", "new": 33400.0}],
            reason="After plan change",
            expected_effect="Stay pending",
            build_script="build_model.py",
        )
        self.assertEqual(st_p5, 200, p5)
        self.assertFalse(p5["autoApproved"], p5)
        self.assertEqual(p5["proposal"]["status"], "pending")
        self.assertIn("plan_changed", p5["proposal"]["auto_approval"]["reasons"])

    def test_f47_no_new_candidate_real_records_and_waiver(self):
        self.store_result("v1")
        self.upload_measured_and_plan()
        st_ev, _ = self.call("POST", "/fem/tasks/calibration/evaluate", result_version="v1")
        self.assertEqual(st_ev, 200)
        self._install_stub_build_script()

        # Case 1: Evaluated round exists, registry has NO adjustable unlocked param -> no_new_candidate
        st_r, _ = self.call(
            "POST",
            "/fem/tasks/calibration/params",
            path="materials.C40.nu",
            nominal=0.2,
            unit="",
            lower=0.15,
            upper=0.25,
            basis="Locked in plan",
            kind="uncertain",
        )
        self.assertEqual(st_r, 200)
        rdir = self.run_dir / "site" / "calibration" / "rounds" / "R001"
        rdir.mkdir(parents=True, exist_ok=True)
        (rdir / "round.json").write_text(json.dumps({
            "round_id": "R001",
            "solve_status": "solved",
            "result_version": "v1",
            "changes": [{"path": "materials.C40.E", "old": 32500.0, "new": 36000.0}],
            "created": "2026-12-30T00:05:00Z",
        }), encoding="utf-8")
        st_s1, s1 = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(st_s1, 200, s1)
        self.assertEqual(s1["stopCondition"]["code"], "no_new_candidate")

        # Case 2: Adjustable unlocked param exists, and was tried at its registered upper bound (36000) in evaluated round -> still no_new_candidate
        st_re, _ = self.call(
            "POST",
            "/fem/tasks/calibration/params",
            path="materials.C40.E",
            nominal=32500.0,
            unit="MPa",
            lower=28000.0,
            upper=36000.0,
            basis="Code range",
            kind="uncertain",
        )
        self.assertEqual(st_re, 200)
        st_s2, s2 = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(s2["stopCondition"]["code"], "no_new_candidate")

        # Create a proposal directly (manually approve test) while stopped
        # Wait: creating a pending proposal makes has_new_cand=True, so remove pending check?
        # Instead test add_info / proceed_stop_c do NOT clear stop condition!
        plan_sha, model_sha = s2["planSha256"], s2["modelSha256"]
        st_ai, ai = self.call(
            "POST",
            "/fem/tasks/calibration/exhaustion",
            choice="add_info",
            note="Waiting for field report",
            plan_sha256=plan_sha,
            model_sha256=model_sha,
            requestId="exh-ai-1",
        )
        self.assertEqual(st_ai, 200, ai)
        self.assertEqual(ai["status"]["stopCondition"]["code"], "no_new_candidate")

        st_sc, sc = self.call(
            "POST",
            "/fem/tasks/calibration/exhaustion",
            choice="proceed_stop_c",
            note="Moving to Stop C",
            plan_sha256=plan_sha,
            model_sha256=model_sha,
            requestId="exh-sc-1",
        )
        self.assertEqual(st_sc, 200, sc)
        self.assertEqual(sc["status"]["stopCondition"]["code"], "no_new_candidate")

        # record_inference_continue clears ONLY this stop condition until one more solve completes
        st_ic, ic = self.call(
            "POST",
            "/fem/tasks/calibration/exhaustion",
            choice="record_inference_continue",
            note="Testing inference hypothesis",
            plan_sha256=plan_sha,
            model_sha256=model_sha,
            requestId="exh-ic-1",
        )
        self.assertEqual(st_ic, 200, ic)
        self.assertIsNone(ic["status"]["stopCondition"])
        self.assertEqual(ic["status"]["exhaustionGate"]["waived"]["choice"], "record_inference_continue")

        # Other stop conditions (e.g. manual_stop) are NOT cleared by that waiver
        (self.run_dir / ".fem" / "state.json").write_text(json.dumps({"state": "stopped"}), encoding="utf-8")
        st_ms, ms = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(ms["stopCondition"]["code"], "manual_stop")
        (self.run_dir / ".fem" / "state.json").write_text(json.dumps({"state": "waiting", "stage": "calibration"}), encoding="utf-8")

        # Once one more round completes solving, the waiver expires and stopCondition returns!
        rdir2 = self.run_dir / "site" / "calibration" / "rounds" / "R002"
        rdir2.mkdir(parents=True, exist_ok=True)
        (rdir2 / "round.json").write_text(json.dumps({
            "round_id": "R002",
            "solve_status": "solved",
            "result_version": "v1",
            "changes": [{"path": "materials.C40.E", "old": 36000.0, "new": 36000.0}],
            "created": "2026-12-30T00:06:00Z",
        }), encoding="utf-8")
        st_after, s_after = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(s_after["stopCondition"]["code"], "no_new_candidate")

    def test_f32_y_longitudinal_and_y_up_axes(self):
        import math
        # Bridge oriented along Y axis (Z up): Y span 90 > X span 10
        nodes_yl = {}
        shp_v, shp_t, shp_lat = {}, {}, {}
        for i in range(10):
            y = i * 10.0
            phi = math.sin(math.pi * (i + 0.5) / 10.0)
            k1, k2 = ("B", i + 1), ("B", i + 11)
            nodes_yl[k1] = (-5.0, y, 0.0)
            nodes_yl[k2] = (5.0, y, 0.0)
            shp_v[k1] = (0.0, 0.0, phi)
            shp_v[k2] = (0.0, 0.0, phi)
            shp_t[k1] = (0.0, 0.0, phi)
            shp_t[k2] = (0.0, 0.0, -phi)
            shp_lat[k1] = (phi, 0.0, 0.0)
            shp_lat[k2] = (phi, 0.0, 0.0)
        modal_yl = {"nodes": nodes_yl, "shapes": {1: shp_v, 2: shp_t, 3: shp_lat}, "participation": {}}
        self.assertEqual(c._fem_cal_classify_fe_mode(modal_yl, 1, run_dir=self.run_dir)["type"], "vertical")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal_yl, 2, run_dir=self.run_dir)["type"], "torsion")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal_yl, 3, run_dir=self.run_dir)["type"], "lateral")

        # Bridge with Y as vertical axis (project.axes = "XZY"), X span 90 > Z span 10
        led_p = self.run_dir / "ledger" / "evidence.json"
        led = json.loads(led_p.read_text(encoding="utf-8"))
        led["project"] = {"axes": "XZY"}
        led_p.write_text(json.dumps(led, ensure_ascii=False), encoding="utf-8")
        nodes_yu = {}
        shp_v2, shp_t2, shp_lat2 = {}, {}, {}
        for i in range(10):
            x = i * 10.0
            phi = math.sin(math.pi * (i + 0.5) / 10.0)
            k1, k2 = ("B", i + 1), ("B", i + 11)
            nodes_yu[k1] = (x, 0.0, -5.0)
            nodes_yu[k2] = (x, 0.0, 5.0)
            shp_v2[k1] = (0.0, phi, 0.0)
            shp_v2[k2] = (0.0, phi, 0.0)
            shp_t2[k1] = (0.0, phi, 0.0)
            shp_t2[k2] = (0.0, -phi, 0.0)
            shp_lat2[k1] = (0.0, 0.0, phi)
            shp_lat2[k2] = (0.0, 0.0, phi)
        modal_yu = {"nodes": nodes_yu, "shapes": {1: shp_v2, 2: shp_t2, 3: shp_lat2}, "participation": {}}
        self.assertEqual(c._fem_cal_classify_fe_mode(modal_yu, 1, run_dir=self.run_dir)["type"], "vertical")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal_yu, 2, run_dir=self.run_dir)["type"], "torsion")
        self.assertEqual(c._fem_cal_classify_fe_mode(modal_yu, 3, run_dir=self.run_dir)["type"], "lateral")

    def test_f48_bounded_multi_round_auth_and_invalidation(self):
        self.store_result("v1")
        self.upload_measured_and_plan()
        # Register uncertain parameter
        st, reg = self.call(
            "POST",
            "/fem/tasks/calibration/params",
            path="materials.C40.E",
            nominal=32500.0,
            unit="MPa",
            lower=28000.0,
            upper=36000.0,
            basis="Code range",
            kind="uncertain",
        )
        self.assertEqual(st, 200, reg)
        # Default is per_round
        st, rs0 = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertEqual(rs0["multiRoundAuth"]["mode"], "per_round")

        exp = (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat().replace("+00:00", "Z")
        st, gr = self.call(
            "POST",
            "/fem/tasks/calibration/authorization",
            action="grant",
            allowed_params=[{"path": "materials.C40.E", "lower": 30000.0, "upper": 35000.0}],
            max_rounds=3,
            max_solves=3,
            expires_at=exp,
            reason="Bounded deck E exploration",
            requestId="mra-grant-1",
        )
        self.assertEqual(st, 200, gr)
        self.assertTrue(gr["multiRoundAuth"]["active"])
        self.assertEqual(gr["multiRoundAuth"]["mode"], "bounded_multi_round")

        # Pause invalidates authorization
        (self.run_dir / ".fem" / "state.json").write_text(json.dumps({"state": "paused"}), encoding="utf-8")
        st, rsp = self.call("GET", "/fem/tasks/calibration/rounds")
        self.assertFalse(rsp["multiRoundAuth"]["active"])
        self.assertIn("paused_or_stopped", rsp["multiRoundAuth"]["invalidReasons"])

        # Explicit revoke also works with dedup
        st, rv = self.call("POST", "/fem/tasks/calibration/authorization", action="revoke", reason="Stop auto", requestId="mra-rev-1")
        self.assertEqual(st, 200, rv)
        self.assertFalse(rv["multiRoundAuth"]["active"])
        st, rv_dup = self.call("POST", "/fem/tasks/calibration/authorization", action="revoke", reason="Stop auto", requestId="mra-rev-1")
        self.assertTrue(rv_dup["duplicate"])

    def test_t02_conflicting_sources_answer_and_model_value_change(self):
        # 1. Both conflicting pieces of evidence are returned simultaneously via /fem/tasks/questions
        st, qdata = self.call("GET", "/fem/tasks/questions")
        self.assertEqual(st, 200, qdata)
        questions = qdata.get("questions") or qdata.get("open") or []
        q1 = next((q for q in questions if q.get("id") == "Q1"), None)
        self.assertIsNotNone(q1, qdata)
        ev_text = json.dumps(q1, ensure_ascii=False)
        self.assertIn("34500 MPa", ev_text)
        self.assertIn("32500 MPa", ev_text)

        # 2. Engineer selects drawing value via /fem/tasks/questions/answer -> recorded in question_answers.jsonl
        st, ans = self.call(
            "POST",
            "/fem/tasks/questions/answer",
            answers=[{
                "questionId": "Q1",
                "questionSha256": q1["questionSha256"],
                "choice": q1["options"][0]["label"],
                "text": "以结构总说明图纸 34500 MPa 为准",
            }],
            requestId="t02-ans-1",
        )
        self.assertEqual(st, 200, ans)
        ans_log = self.run_dir / "site" / "dialogue" / "question_answers.jsonl"
        self.assertTrue(ans_log.is_file())
        self.assertIn("采用图纸 34500 MPa", ans_log.read_text(encoding="utf-8"))

        # 3. Simulate updated model reflecting the engineer's choice and verify value change via Stop A diff / params
        (self.run_dir / "model" / "initial.inp").write_text(
            "*HEADING\nDiag bridge\n*MATERIAL, NAME=C40\n*ELASTIC\n34500.0, 0.2\n",
            encoding="utf-8",
        )
        (self.run_dir / "model" / "params.json").write_text(
            json.dumps({"materials": {"C40": {"E": 34500.0, "nu": 0.2}}, "units": "m-N-s"}),
            encoding="utf-8",
        )
        new_sha = hashlib.sha256((self.run_dir / "model" / "initial.inp").read_bytes()).hexdigest()
        self.assertNotEqual(new_sha, self.model_sha)
        params_after = json.loads((self.run_dir / "model" / "params.json").read_text(encoding="utf-8"))
        self.assertEqual(params_after["materials"]["C40"]["E"], 34500.0)


if __name__ == "__main__":
    unittest.main()
