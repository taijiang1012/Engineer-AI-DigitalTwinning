"""Tests for M3-A nine credibility checks (F51-F59), F65 overall status codes,
and hold-out reveal (F62, T10-T12) with strict leakage prevention, idempotency,
concurrency, and independence_lost tracking.

Uses a temporary tasks directory and ephemeral loopback ports.
Never touches ~/SmartBridge-FEM or ports 4278/8790.
"""

import hashlib
import http.client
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
SECRET = "ef" * 32
TASK_ID = "sb-fem-abcdef012345"
RUN_ID = "run-20261229-m3a"
HOLDOUT_SECRET_HZ = 7.65432

NODES = {
    ("DECK", 1): (0.0, 0.0, 0.0),
    ("DECK", 2): (25.0, 0.0, 0.0),
    ("DECK", 3): (50.0, 0.0, 0.0),
    ("DECK", 4): (75.0, 0.0, 0.0),
    ("DECK", 5): (100.0, 0.0, 0.0),
}

BASE_PARAMS = {
    "_units": "m-kg-s",
    "materials": {"C40": {"E": 3.0e10, "rho": 2400.0, "nu": 0.2}},
    "springs": {"bearing_k": 1000.0},
    "deck_mass": 500.0,
}

BUILD_SCRIPT = """import json, sys
p = json.load(open(sys.argv[1], encoding="utf-8"))
job = sys.argv[2]
E = p["materials"]["C40"]["E"]
rho = p["materials"]["C40"]["rho"]
text = f\"\"\"*Heading
M3A fixture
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
{E:.6e}, 0.2
*Density
{rho:.4f}
*Boundary
1, 1, 6
*Step
*Frequency, eigensolver=Lanczos
10,
*End Step
\"\"\"
open(f"{job}.inp", "w", encoding="utf-8").write(text)
json.dump({"file": f"{job}.inp", "build_script": "build_model.py"}, open(f"{job}.build.json", "w", encoding="utf-8"))
"""


def make_result_zip(
    model_sha,
    freqs=None,
    shapes=None,
    static_rf_csv=None,
    reaction_sum=None,
    model_file="initial.inp",
):
    if freqs is None:
        freqs = [(1, 2.0), (2, 4.0), (3, 7.5), (4, 15.0)]
    if shapes is None:
        shapes = {
            1: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 0, 0.7), ("DECK", 3): (0, 0, 1.0), ("DECK", 4): (0, 0, 0.7), ("DECK", 5): (0, 0, 0)},
            2: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 0, 1.0), ("DECK", 3): (0, 0, 0.0), ("DECK", 4): (0, 0, -1.0), ("DECK", 5): (0, 0, 0)},
            3: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 0, 0.5), ("DECK", 3): (0, 0, -1.0), ("DECK", 4): (0, 0, 0.5), ("DECK", 5): (0, 0, 0)},
            4: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 0, 0.2), ("DECK", 3): (0, 0, 0.4), ("DECK", 4): (0, 0, -0.3), ("DECK", 5): (0, 0, 0)},
        }

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps({
            "task": TASK_ID,
            "run": RUN_ID,
            "model_sha256": model_sha,
            "model": model_file,
            "units": "m-kg-s",
        }))
        freq_lines = ["mode_number,frequency_hz"] + [f"{m},{f}" for m, f in freqs]
        zf.writestr("results/modal/modal_frequencies.csv", "\n".join(freq_lines) + "\n")

        node_lines = ["instance_name,node_label,x,y,z"]
        for (inst, nid), (x, y, z) in sorted(NODES.items()):
            node_lines.append(f"{inst},{nid},{x},{y},{z}")
        zf.writestr("results/modal/modal_nodes.csv", "\n".join(node_lines) + "\n")

        shape_lines = ["mode_number,instance_name,node_label,U1,U2,U3"]
        for m_num, smap in sorted(shapes.items()):
            for (inst, nid), (u1, u2, u3) in sorted(smap.items()):
                shape_lines.append(f"{m_num},{inst},{nid},{u1},{u2},{u3}")
        zf.writestr("results/modal/modal_shapes.csv", "\n".join(shape_lines) + "\n")

        if static_rf_csv is not None:
            zf.writestr("results/selfweight/static_rf.csv", static_rf_csv)
        if reaction_sum is not None:
            zf.writestr("results/selfweight/static_summary.json", json.dumps({
                "step": "SelfWeight",
                "reaction_sum": reaction_sum,
            }))
    return buf.getvalue()


GOOD_RF_CSV = """instance_name,node_label,RF1,RF2,RF3
SUP_A,1,0.0,0.0,50000.0
SUP_A,2,0.0,0.0,50000.0
SUP_B,5,0.0,0.0,100000.0
"""

TENSION_RF_CSV = """instance_name,node_label,RF1,RF2,RF3
SUP_A,1,0.0,0.0,80000.0
SUP_A,2,0.0,0.0,-1500.0
SUP_B,5,0.0,0.0,120000.0
"""


def make_measured(include_holdout=True, holdout_hz=HOLDOUT_SECRET_HZ):
    modes = [
        {
            "label": "V1",
            "type": "vertical",
            "frequency": 2.0,
            "std": None,
            "shape": [
                {"sensor": "S2", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.7},
                {"sensor": "S3", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 1.0},
                {"sensor": "S4", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.7},
            ],
        },
        {
            "label": "V2",
            "type": "vertical",
            "frequency": 4.0,
            "std": None,
            "shape": [
                {"sensor": "S2", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 1.0},
                {"sensor": "S3", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.0},
                {"sensor": "S4", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": -1.0},
            ],
        },
    ]
    if include_holdout:
        modes.append({
            "label": "V3",
            "type": "vertical",
            "frequency": holdout_hz,
            "std": None,
            "shape": [
                {"sensor": "S2", "x": 25.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.5},
                {"sensor": "S3", "x": 50.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": -1.0},
                {"sensor": "S4", "x": 75.0, "y": 0.0, "z": 0.0, "direction": "Z", "value": 0.5},
            ],
        })
    return {
        "schema": "smartbridge-measured-v1",
        "units_length": "m",
        "source_name": "measured-m3a.json",
        "modes": modes,
    }


def make_plan_modes(include_holdout=True, holdout_role="holdout"):
    modes = [
        {"label": "V1", "role": "required", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
        {"label": "V2", "role": "required", "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="},
    ]
    if include_holdout:
        modes.append({"label": "V3", "role": holdout_role, "freq_tol_pct": 5.0, "freq_op": "<=", "mac_min": 0.8, "mac_op": ">="})
    return modes


class CredibilityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tasks_root = Path(self.tmp.name) / "tasks"
        self.task_dir = self.tasks_root / TASK_ID
        self.run_dir = self.task_dir / "workspace" / "runs" / RUN_ID
        (self.task_dir / "inputs").mkdir(parents=True)
        (self.run_dir / "model").mkdir(parents=True)
        (self.run_dir / "ledger").mkdir(parents=True)
        (self.task_dir / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"active_run": RUN_ID}), encoding="utf-8"
        )
        (self.run_dir / "model" / "params.json").write_text(json.dumps(BASE_PARAMS), encoding="utf-8")
        (self.run_dir / "model" / "build_model.py").write_text(BUILD_SCRIPT, encoding="utf-8")
        (self.run_dir / "model" / "initial.inp").write_text(
            "*Heading\nM3A\n*Material, name=C40\n*Elastic\n3.0e10, 0.2\n*Density\n2400.\n*Step\n*Frequency\n10,\n*End Step\n",
            encoding="utf-8",
        )
        (self.run_dir / "ledger" / "evidence.json").write_text(
            json.dumps({"project": {"axes": "XYZ", "name": "M3A Test"}}), encoding="utf-8"
        )
        self.base_sha = hashlib.sha256((self.run_dir / "model" / "initial.inp").read_bytes()).hexdigest()

        self.patch_tasks = patch.object(connector, "FEM_TASKS", self.tasks_root)
        self.patch_token = patch.object(connector, "TOKEN", SECRET)
        self.patch_assistant = patch.object(connector, "ASSISTANT", True)
        self.patch_stopa = patch.object(
            connector,
            "_fem_cal_stopa_valid",
            return_value=(True, {"modelFile": "initial.inp", "modelSha256": self.base_sha, "signoff": {"action": "approve", "valid": True}}),
        )
        self.patch_tasks.start()
        self.patch_token.start()
        self.patch_assistant.start()
        self.patch_stopa.start()

        self.server = connector.ThreadingHTTPServer(("127.0.0.1", 0), connector.Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.patch_stopa.stop()
        self.patch_assistant.stop()
        self.patch_token.stop()
        self.patch_tasks.stop()
        self.tmp.cleanup()

    def req(self, method, path, body=None, content_type="application/json"):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        headers = {
            "Host": f"{connector.ADDRESS[0]}:{connector.ADDRESS[1]}",
            "Origin": ORIGIN,
            "Authorization": f"Bearer {SECRET}",
        }
        payload = None
        if body is not None:
            if isinstance(body, (bytes, bytearray)):
                payload = body
            else:
                payload = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = content_type
            headers["Content-Length"] = str(len(payload))
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        conn.close()
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            data = raw.decode("utf-8", errors="replace")
        return resp.status, data

    def upload_result(self, zbytes, label="base", round_id=None):
        q = f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&label={label}"
        if round_id:
            q += f"&round={round_id}"
        code, data = self.req("POST", q, zbytes, content_type="application/zip")
        self.assertEqual(code, 200, data)
        return data["record"]["version"]

    def upload_measured_and_plan(self, include_holdout=True, holdout_hz=HOLDOUT_SECRET_HZ, holdout_role="holdout", expected_plan_id=None, reason="freeze"):
        code, data = self.req("POST", "/fem/tasks/calibration/measured", {
            "task": TASK_ID, "run": RUN_ID, "measured": make_measured(include_holdout=include_holdout, holdout_hz=holdout_hz),
        })
        self.assertEqual(code, 200, data)
        body = {
            "task": TASK_ID, "run": RUN_ID,
            "expected_plan_id": expected_plan_id,
            "modes": make_plan_modes(include_holdout=include_holdout, holdout_role=holdout_role),
            "locked_params": [],
            "reason": reason,
        }
        code, pdata = self.req("POST", "/fem/tasks/calibration/plan", body)
        self.assertEqual(code, 200, pdata)
        return pdata["plan"]

    def write_claims(self, claims):
        (self.run_dir / "model" / "claims.json").write_text(json.dumps(claims), encoding="utf-8")

    def item_map(self, cred):
        return {it["id"]: it for it in cred["items"]}

    def assertNoLeak(self, obj, secret=str(HOLDOUT_SECRET_HZ)):
        blob = json.dumps(obj, ensure_ascii=False)
        self.assertNotIn(secret, blob, f"LEAKED holdout frequency {secret} in response!")
        self.assertNotIn(f"{HOLDOUT_SECRET_HZ:.4f}", blob)
        self.assertNotIn(f"{HOLDOUT_SECRET_HZ:.3f}", blob)
        self.assertNotIn(f"{HOLDOUT_SECRET_HZ:.2f}", blob)

    def test_empty_run_all_not_checked(self):
        code, cred = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=baseline")
        self.assertEqual(code, 200, cred)
        self.assertEqual(cred["overall"], "not_shown")  # nothing checked must never read as success
        self.assertEqual(len(cred["items"]), 9)
        self.assertEqual(len(cred["not_checked"]), 9)
        for it in cred["items"]:
            self.assertEqual(it["status"], "not_checked", it)

    def test_full_pass_success_and_check_pending_and_no_leak(self):
        self.upload_measured_and_plan(include_holdout=True)
        self.upload_result(make_result_zip(
            self.base_sha,
            static_rf_csv=GOOD_RF_CSV,
            reaction_sum=[0.0, 0.0, 200000.0],
        ))
        self.write_claims({
            "total_weight": 200000.0,
            "state_checks": [{"name": "cable_T", "model": 100.0, "design": 100.0, "unit": "kN", "model_sha256": self.base_sha, "target": True}],
        })
        # Write truly blind setup: no modes_displayed event for V3 before reveal
        ev_log = self.run_dir / "site" / "calibration" / "events.jsonl"
        if ev_log.is_file():
            kept = [ln for ln in ev_log.read_text(encoding="utf-8").splitlines() if "modes_displayed" not in ln]
            ev_log.write_text("\n".join(kept) + ("\n" if kept else ""), encoding="utf-8")
        # Clear visible_before_freeze on plan so this tests true blind check
        plans_path = self.run_dir / "site" / "calibration" / "plans.jsonl"
        plans = [json.loads(ln) for ln in plans_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
        plans[-1]["visible_before_freeze"] = []
        plans[-1]["plan_sha256"] = connector._fem_cal_plan_sha256(plans[-1])
        plans_path.write_text("\n".join(json.dumps(p) for p in plans) + "\n", encoding="utf-8")
        _, cred = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=baseline")
        self.assertEqual(cred["overall"], "check_pending")
        self.assertNoLeak(cred)
        im = self.item_map(cred)
        self.assertEqual(im["fit"]["status"], "pass")
        self.assertEqual(im["motion"]["status"], "pass")
        self.assertEqual(im["state"]["status"], "pass")
        self.assertEqual(im["check"]["status"], "pending_reveal")
        self.assertEqual(im["supports"]["status"], "pass")
        self.assertEqual(im["weight"]["status"], "pass")
        self.assertEqual(im["modes"]["status"], "pass")
        self.assertEqual(im["count"]["status"], "pass")
        self.assertEqual(im["ranges"]["status"], "not_checked")

        # Verify no leak across calibration & rounds routes too
        _, cal = self.req("GET", f"/fem/tasks/calibration?task={TASK_ID}&run={RUN_ID}")
        self.assertNoLeak(cal)
        _, rnds = self.req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")
        self.assertNoLeak(rnds)

        # Ordinary evaluate route MUST refuse reveal_holdout
        ev_code, ev_data = self.req("POST", "/fem/tasks/calibration/evaluate", {
            "task": TASK_ID, "run": RUN_ID, "result_version": cred["resultVersion"], "reveal_holdout": True,
        })
        self.assertEqual(ev_code, 400, ev_data)

        # Ordinary evaluate works without revealing
        ev_code2, ev_data2 = self.req("POST", "/fem/tasks/calibration/evaluate", {
            "task": TASK_ID, "run": RUN_ID, "result_version": cred["resultVersion"],
        })
        self.assertEqual(ev_code2, 200, ev_data2)
        self.assertNoLeak(ev_data2)

        # Now reveal with wrong plan id -> 409
        bad_code, _ = self.req("POST", "/fem/tasks/calibration/reveal", {
            "task": TASK_ID, "run": RUN_ID, "version": "baseline",
            "expected_plan_id": "VP-wrong", "reason": "check", "idempotencyKey": "rev-bad",
        })
        self.assertEqual(bad_code, 409)

        # Reveal properly
        rc, rdata = self.req("POST", "/fem/tasks/calibration/reveal", {
            "task": TASK_ID, "run": RUN_ID, "version": "baseline",
            "expected_plan_id": cred["planId"], "reason": "final check", "idempotencyKey": "rev-001",
        })
        self.assertEqual(rc, 200, rdata)
        self.assertFalse(rdata["duplicate"])
        self.assertTrue(rdata["reveal"]["passed"])
        self.assertEqual(rdata["reveal"]["visible_before_freeze"], [])
        self.assertTrue(rdata["reveal"]["blind_check"])
        self.assertFalse(rdata["reveal"]["independence_lost"])

        # Idempotent retry
        rc2, rdata2 = self.req("POST", "/fem/tasks/calibration/reveal", {
            "task": TASK_ID, "run": RUN_ID, "version": "baseline",
            "expected_plan_id": cred["planId"], "reason": "final check", "idempotencyKey": "rev-001",
        })
        self.assertEqual(rc2, 200, rdata2)
        self.assertTrue(rdata2["duplicate"])

        # Idempotency conflict with different reason
        rc3, _ = self.req("POST", "/fem/tasks/calibration/reveal", {
            "task": TASK_ID, "run": RUN_ID, "version": "baseline",
            "expected_plan_id": cred["planId"], "reason": "different reason", "idempotencyKey": "rev-001",
        })
        self.assertEqual(rc3, 409)

        # Verify reveals.jsonl has frozen_prediction BEFORE revealed
        lines = [json.loads(ln) for ln in (self.run_dir / "site" / "calibration" / "reveals.jsonl").read_text(encoding="utf-8").splitlines() if ln.strip()]
        self.assertEqual([ln["phase"] for ln in lines], ["frozen_prediction", "revealed"])

        # After reveal, credibility overall is "success"
        _, cred_after = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=baseline")
        self.assertEqual(cred_after["overall"], "success")
        self.assertEqual(self.item_map(cred_after)["check"]["status"], "pass")

        # T11: Freeze a new plan containing the same holdout mode -> independence_lost MUST be True!
        new_plan = self.upload_measured_and_plan(
            include_holdout=True,
            expected_plan_id=cred["planId"],
            reason="re-plan after reveal",
        )
        self.assertTrue(new_plan["independence_lost"])
        _, cred_lost = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=baseline")
        self.assertTrue(cred_lost["independenceLost"])

    def test_supports_tension_and_weight_and_modes_and_stale_state(self):
        self.upload_measured_and_plan(include_holdout=False)
        self.upload_result(make_result_zip(
            self.base_sha,
            freqs=[(1, 2.0), (2, 4.0), (3, 5.0)],  # max 5.0 < 1.5*4.0=6.0 -> modes fail
            static_rf_csv=TENSION_RF_CSV,          # node 2 negative -> supports fail
            reaction_sum=[0.0, 0.0, 198500.0],
        ))
        self.write_claims({
            "total_weight": 150000.0,              # deviation > 10% -> weight fail
            "state_checks": [{"name": "old_T", "model": 100.0, "design": 100.0, "model_sha256": "0" * 64, "target": True}],
        })
        code, cred = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=baseline")
        self.assertEqual(code, 200, cred)
        self.assertEqual(cred["overall"], "not_reached")
        im = self.item_map(cred)
        self.assertEqual(im["supports"]["status"], "fail")
        self.assertEqual(im["weight"]["status"], "fail")
        self.assertEqual(im["modes"]["status"], "fail")
        self.assertEqual(im["state"]["status"], "not_checked")  # stale SHA MUST NOT be reused!
        self.assertIn("其他模型版本", im["state"]["reason"])

    def test_motion_low_ratio_fails(self):
        self.upload_measured_and_plan(include_holdout=False)
        bad_shapes = {
            1: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 0, 0.01), ("DECK", 3): (0, 0, 0.02), ("DECK", 4): (0, 0, 0.01), ("DECK", 5): (0, 0, 1.0)},
            2: {("DECK", 1): (0, 0, 0), ("DECK", 2): (0, 0, 1.0), ("DECK", 3): (0, 0, 0.0), ("DECK", 4): (0, 0, -1.0), ("DECK", 5): (0, 0, 0)},
        }
        self.upload_result(make_result_zip(
            self.base_sha,
            freqs=[(1, 2.0), (2, 4.0), (3, 10.0)],
            shapes=bad_shapes,
            static_rf_csv=GOOD_RF_CSV,
            reaction_sum=[0.0, 0.0, 200000.0],
        ))
        _, cred = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=baseline")
        self.assertEqual(self.item_map(cred)["motion"]["status"], "fail")
        self.assertEqual(cred["overall"], "not_reached")

    def test_check_failed_and_undetermined(self):
        # Holdout mode far from predicted -> check_failed
        plan = self.upload_measured_and_plan(include_holdout=True, holdout_hz=12.0)
        self.upload_result(make_result_zip(
            self.base_sha,
            freqs=[(1, 2.0), (2, 4.0), (3, 7.0), (4, 25.0)],
            static_rf_csv=GOOD_RF_CSV,
            reaction_sum=[0.0, 0.0, 200000.0],
        ))
        rc, rdata = self.req("POST", "/fem/tasks/calibration/reveal", {
            "task": TASK_ID, "run": RUN_ID, "version": "baseline",
            "expected_plan_id": plan["plan_id"], "reason": "check fail", "idempotencyKey": "rev-fail",
        })
        self.assertEqual(rc, 200, rdata)
        self.assertFalse(rdata["reveal"]["passed"])
        _, cred = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=baseline")
        self.assertEqual(cred["overall"], "check_failed")

    def test_undetermined_prediction_interval(self):
        plan = self.upload_measured_and_plan(include_holdout=True, holdout_hz=HOLDOUT_SECRET_HZ)
        self.upload_result(make_result_zip(
            self.base_sha,
            static_rf_csv=GOOD_RF_CSV,
            reaction_sum=[0.0, 0.0, 200000.0],
        ))
        # Interval straddles [0.95*7.65432, 1.05*7.65432] = [7.27, 8.04]
        rc, rdata = self.req("POST", "/fem/tasks/calibration/reveal", {
            "task": TASK_ID, "run": RUN_ID, "version": "baseline",
            "expected_plan_id": plan["plan_id"], "reason": "check interval", "idempotencyKey": "rev-undet",
            "prediction_intervals": {"V3": {"lo": 7.5, "hi": 8.5}},
        })
        self.assertEqual(rc, 200, rdata)
        self.assertEqual(rdata["reveal"]["set_verdict"], "undetermined")
        _, cred = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=baseline")
        self.assertEqual(cred["overall"], "undetermined")

    def test_not_shown_and_known_fact_vs_uncertain_and_ranges(self):
        self.upload_measured_and_plan(include_holdout=False)
        self.upload_result(make_result_zip(
            self.base_sha,
            freqs=[(1, 2.0), (2, 4.0), (3, 10.0)],
            static_rf_csv=GOOD_RF_CSV,
            reaction_sum=[0.0, 0.0, 200000.0],
        ))
        # Register 2 uncertain params + 1 known_fact in params_registry.jsonl (exact M2-B format)
        cal_dir = self.run_dir / "site" / "calibration"
        cal_dir.mkdir(parents=True, exist_ok=True)
        reg_lines = [
            {"path": "materials.C40.E", "kind": "uncertain", "nominal": 3.0e10, "lower": 2.5e10, "upper": 3.5e10, "unit": "Pa", "basis": "design code"},
            {"path": "materials.C40.rho", "kind": "uncertain", "nominal": 2400.0, "lower": 2000.0, "upper": 2800.0, "unit": "kg/m3", "basis": "core test"},
            {"path": "deck_mass", "kind": "known_fact", "nominal": 500.0, "lower": 400.0, "upper": 600.0, "unit": "kg/m", "basis": "drawing fix"},
        ]
        (cal_dir / "params_registry.jsonl").write_text("\n".join(json.dumps(x) for x in reg_lines) + "\n", encoding="utf-8")
        # Create a round R001 modifying 1 uncertain + 1 known_fact -> count=1 < 2 -> PASS
        r1_dir = cal_dir / "rounds" / "R001"
        r1_dir.mkdir(parents=True, exist_ok=True)
        r1_sha = hashlib.sha256(b"r1").hexdigest()
        (r1_dir / "round.json").write_text(json.dumps({
            "round_id": "R001", "parent": {"kind": "model", "id": "baseline"},
            "model_sha256": r1_sha, "model_file": "r1.inp", "result_version": None,
            "changes": [
                {"path": "materials.C40.E", "old": 3.0e10, "new": 3.2e10},
                {"path": "deck_mass", "old": 500.0, "new": 520.0},
            ],
        }), encoding="utf-8")
        self.upload_result(make_result_zip(r1_sha, freqs=[(1, 2.0), (2, 4.0), (3, 10.0)], static_rf_csv=GOOD_RF_CSV, reaction_sum=[0, 0, 200000.0]), label="r1", round_id="R001")
        _, c1 = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=R001")
        self.assertEqual(self.item_map(c1)["count"]["status"], "pass")
        self.assertEqual(self.item_map(c1)["ranges"]["status"], "pass")
        self.assertEqual(c1["overall"], "success")

        # Create R002 modifying a 2nd uncertain param -> count=2 >= 2 -> not_shown!
        r2_dir = cal_dir / "rounds" / "R002"
        r2_dir.mkdir(parents=True, exist_ok=True)
        r2_sha = hashlib.sha256(b"r2").hexdigest()
        (r2_dir / "round.json").write_text(json.dumps({
            "round_id": "R002", "parent": {"kind": "round", "id": "R001"},
            "model_sha256": r2_sha, "model_file": "r2.inp", "result_version": None,
            "changes": [{"path": "materials.C40.rho", "old": 2400.0, "new": 2500.0}],
        }), encoding="utf-8")
        self.upload_result(make_result_zip(r2_sha, freqs=[(1, 2.0), (2, 4.0), (3, 10.0)], static_rf_csv=GOOD_RF_CSV, reaction_sum=[0, 0, 200000.0]), label="r2", round_id="R002")
        _, c2 = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=R002")
        self.assertEqual(self.item_map(c2)["count"]["status"], "fail")
        self.assertEqual(c2["overall"], "not_shown")

        # Create R003 hitting bound (< 2% from upper=3.5e10) -> ranges fail -> not_reached
        r3_dir = cal_dir / "rounds" / "R003"
        r3_dir.mkdir(parents=True, exist_ok=True)
        r3_sha = hashlib.sha256(b"r3").hexdigest()
        (r3_dir / "round.json").write_text(json.dumps({
            "round_id": "R003", "parent": {"kind": "round", "id": "R001"},
            "model_sha256": r3_sha, "model_file": "r3.inp", "result_version": None,
            "changes": [{"path": "materials.C40.E", "old": 3.2e10, "new": 3.495e10}],
        }), encoding="utf-8")
        self.upload_result(make_result_zip(r3_sha, freqs=[(1, 2.0), (2, 4.0), (3, 10.0)], static_rf_csv=GOOD_RF_CSV, reaction_sum=[0, 0, 200000.0]), label="r3", round_id="R003")
        _, c3 = self.req("GET", f"/fem/tasks/credibility?task={TASK_ID}&run={RUN_ID}&version=R003")
        self.assertEqual(self.item_map(c3)["ranges"]["status"], "fail")
        self.assertEqual(c3["overall"], "not_reached")

    def test_concurrent_reveal(self):
        plan = self.upload_measured_and_plan(include_holdout=True)
        self.upload_result(make_result_zip(
            self.base_sha,
            static_rf_csv=GOOD_RF_CSV,
            reaction_sum=[0.0, 0.0, 200000.0],
        ))
        results = []

        def worker(i):
            code, data = self.req("POST", "/fem/tasks/calibration/reveal", {
                "task": TASK_ID, "run": RUN_ID, "version": "baseline",
                "expected_plan_id": plan["plan_id"], "reason": "concurrent reveal", "idempotencyKey": f"rev-conc-{i}",
            })
            results.append((code, data))

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertTrue(all(c == 200 for c, _ in results), results)
        non_dup = [d for _, d in results if not d.get("duplicate")]
        self.assertEqual(len(non_dup), 1, f"Expected exactly 1 non-duplicate reveal, got {len(non_dup)}")
        lines = [json.loads(ln) for ln in (self.run_dir / "site" / "calibration" / "reveals.jsonl").read_text(encoding="utf-8").splitlines() if ln.strip()]
        self.assertEqual([ln["phase"] for ln in lines], ["frozen_prediction", "revealed"])


if __name__ == "__main__":
    unittest.main()
