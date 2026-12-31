#!/usr/bin/env python3
"""模拟简支板和合成加速度记录，调用真实连接器与插件。不调用 Abaqus。
Use a temporary Python with numpy, scipy, pandas and openpyxl and FEM_PLUGIN set
to the plugin checkout. Add --write-fixture to refresh the browser test data.
"""
import base64
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import io
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = Path(os.environ.get("FEM_PLUGIN", Path.home() / "Downloads/python/Engineer-AI-DigitalTwinning"))
TASK, RUN = "sb-fem-123456789abc", "R20261229-000123"
TARGET = {"task": TASK, "run": RUN}
RESULT = "simulated-plate-01"
TEST, BLIND = "walk_test_01.csv", "walk_blind_99.csv"
CRITERIA = {"B1_peak_err_pct": 3.0, "B2_sensor_err": 0.2, "B2_share": 0.8,
            "C1_log_scatter": 0.3, "C1_scatter_factor": 1.5, "C1_group_dev": 0.25,
            "C2_share": 0.8, "band_hz": [1.0, 14.0], "min_snr": 3.0}
SIMULATION = "模拟简支板，模拟模态及广义质量，合成行走记录。实际调用 walk.py，未进行 Abaqus 求解。"
TABLE = (
    "file_name,subject_mass_kg,motion_start_time_s,motion_end_time_s,x_start_in,x_end_in,"
    "path_offset_from_west_in,speed_in_s,direction,speed,footwear,trial_id\n"
    f"{TEST},72,2,10,0,440,48,55,S,normal,shoes,T01\n"
    f"{BLIND},68,2,10,440,0,48,55,N,normal,shoes,B99\n"
)
WRITE_FIXTURE = "--write-fixture" in sys.argv
if WRITE_FIXTURE:
    sys.argv.remove("--write-fixture")


def load_connector():
    spec = importlib.util.spec_from_file_location("walking_connector", ROOT / "public/abaqus/smartbridge_connector.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def plate():
    """A 4 x 2 shell mesh with simply supported ends and two synthetic vertical modes."""
    nodes = [(1 + i * 3 + j, 110 * i, 48 * j) for i in range(5) for j in range(3)]
    elements = [(2 * i + j + 1, 3 * i + j + 1) for i in range(4) for j in range(2)]
    inp = ["*HEADING", "Simulated simply supported plate (not solved)", "*NODE"]
    inp += [f"{k},{x},{y},0" for k, x, y in nodes]
    inp += ["*ELEMENT,TYPE=S4R,ELSET=PLATE"] + [f"{i},{k},{k+3},{k+4},{k+1}" for i, k in elements]
    inp += ["*MATERIAL,NAME=CONCRETE", "*ELASTIC", "4000000,0.2", "*DENSITY", "0.000225",
            "*SHELL SECTION,ELSET=PLATE,MATERIAL=CONCRETE", "6.", "*BOUNDARY", "1,1,2", "3,1,1"]
    inp += [f"{k},3,3" for k, x, _ in nodes if x in (0, 440)]
    inp += ["*STEP", "*FREQUENCY", "2,", "*END STEP"]
    files = {
        "modal_frequencies.csv": "mode_number,frequency_hz\n1,4\n2,16\n",
        "modal_nodes.csv": "instance_name,node_label,x,y,z\n" +
                           "".join(f"PLATE,{k},{x},{y},0\n" for k, x, y in nodes),
        "modal_shapes.csv": "mode_number,instance_name,node_label,U1,U2,U3\n" +
                            "".join(f"{m},PLATE,{k},0,0,{math.sin(m * math.pi * x / 440):.10f}\n"
                                    for m in (1, 2) for k, x, _ in nodes),
        "modal_gm.csv": "mode_number,generalized_mass\n1,28.512\n2,28.512\n",
    }
    return "\n".join(inp) + "\n", files


def measured():
    # Use millimetres so the test also exercises mapping to inch model coordinates.
    return {"units_length": "mm", "modes": [{
        "label": "V1", "type": "vertical", "frequency": 4.0,
        "damping_ratio": 0.012, "damping_min": 0.009, "damping_max": 0.016,
        "shape": [{"sensor": f"S{i}", "x": i * 110 * 25.4, "y": 48 * 25.4, "z": 0,
                   "direction": "Z", "value": math.sin(i * math.pi / 4)} for i in (1, 2, 3)],
    }]}


def signal(blind=False):
    # Impacts are amplitude-modulated at the step rate. The measured response
    # is synthetic and independent of the random load draws used by walk.py.
    lines = ["time,S1,S2,S3"]
    for i in range(13 * 512):
        t = i / 512
        theta = 2 * math.pi * t
        phase = theta * (1.875 if blind else 2.0)
        a = 0.0001 * math.sin(7.3 * theta)
        if 2 <= t <= 10:
            a += math.sin(math.pi * (t - 2) / 8) * (
                3.5 * math.sin(4 * theta) + 0.3 * math.sin(phase)
                + 0.2 * (1 + math.cos(phase)) * math.sin(70 * theta)
            )
        lines.append(f"{t},{0.7*a:.10f},{a:.10f},{0.73*a:.10f}")
    return "\n".join(lines) + "\n"


def package(sha, files, model="initial.inp"):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(dict(TARGET, model=model, model_sha256=sha,
                                                     units="in-lbf-s", source="simulated")))
        for name, text in files.items():
            # Same names; picking the first occurrence by basename breaks the prediction.
            z.writestr("results/selfweight/" + name, text.splitlines()[0] + "\n")
            z.writestr("results/modal/" + name, text)
    return stream.getvalue()


def trial(blind=False):
    return dict(TARGET, fileName=BLIND if blind else TEST, group="blind" if blind else "test",
                sampleRateHz=512, units="in/s^2", content=signal(blind))


def record_table(xlsx=False):
    params = dict(TARGET, group="metadata", xOrigin="north", yOrigin="west", bridgeLengthIn=440, bridgeWidthIn=96)
    if not xlsx:
        return dict(params, fileName="table.csv", content=TABLE)
    from openpyxl import Workbook
    workbook = Workbook()
    workbook.active.title = "ExperimentMetadata"
    for row in TABLE.splitlines():
        workbook.active.append(row.split(","))
    stream = io.BytesIO()
    workbook.save(stream)
    return dict(params, fileName="table.xlsx", contentBase64=base64.b64encode(stream.getvalue()).decode())


def write_fixture(status, stage, tmp):
    # Separately exercise the plugin's legacy "unknown units" branch in a private
    # copy of the simulation. A real connector upload must always specify in/s².
    copy = tmp / "legacy"
    shutil.copytree(stage, copy)
    path = copy / "results/walk/inputs.json"
    obj = json.loads(path.read_text())
    obj["manifest"]["units"] = "unknown"
    path.write_text(json.dumps(obj))
    subprocess.run([sys.executable, "-B", str(PLUGIN / "tools/walk.py"), "reveal", "--group", "test"],
                   cwd=copy, env=dict(os.environ, FEM_RUN_DIR=str(copy)), check=True, timeout=120, capture_output=True)
    c2 = json.loads((copy / "results/walk/calibrated/reveal_test.json").read_text())["checks"]["C2"]
    assert c2["pass"] is None
    data = {"simulation": SIMULATION, "prediction": status["prediction"], "testReveal": status["testReveal"],
            "blindReveal": status["blindReveal"], "unknownUnitsC2": c2}
    path = ROOT / "scripts/fixtures/walk-simulated.json"
    path.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n",
                    encoding="utf-8")


class WalkingTest(unittest.TestCase):
    def setUp(self):
        c = self.c = load_connector()
        tmp = tempfile.TemporaryDirectory(prefix="sb-plate-")
        self.addCleanup(tmp.cleanup)
        c.FEM_TASKS = Path(tmp.name).resolve()
        # Never contact a live host for the simulated approvals.
        c.fem_task_port = lambda task: 0
        c.fem_request = lambda path, *args, **kw: {"ok": path == "/api/note"}
        c.python_for_fem = lambda: sys.executable
        c.fem_plugin = lambda: str(PLUGIN)
        isolated = patch.dict(os.environ, PYTHONDONTWRITEBYTECODE="1", FEM_ENGINEER_SIMULATED="1")
        isolated.start()
        self.addCleanup(isolated.stop)
        workspace = c.FEM_TASKS / TASK / "workspace"
        run = self.run = workspace / "runs" / RUN
        (run / "model").mkdir(parents=True)
        (run / "ledger").mkdir()
        (workspace / "fem-workspace.json").write_text(json.dumps({"active_run": RUN}))
        self.ledger = run / "ledger/evidence.json"
        self.ledger.write_text(json.dumps({"project": {"name": SIMULATION, "axes": "XYZ",
                                                        "verification_plan": {"walking_criteria": CRITERIA}}}))
        inp, self.files = plate()
        self.model = run / "model/initial.inp"
        self.model.write_text(inp)
        (run / "model/params.json").write_text(json.dumps({"_units": "in-lbf-s"}))
        self.sha = c.fem_model_sha256(run, None)
        c.fem_stopa_signoff(dict(TARGET, action="approve", modelSha256=self.sha))
        c.fem_cal_store_measured(dict(TARGET, measured=measured()))
        c.fem_cal_freeze_plan(dict(TARGET, expected_plan_id=None, modes=[{"label": "V1", "role": "required"}]))
        self.store_results(self.files)

    def store_results(self, files):
        data = package(self.sha, files)
        return self.c.fem_store_results(TASK, RUN, io.BytesIO(data), len(data), label=RESULT)["record"]

    def decide(self, action="accept", key=None, version="baseline"):
        status = self.c.fem_stopc_status(TASK, RUN, version)
        body = dict(TARGET, **status["binding"], action=action, idempotencyKey=key,
                    limitations=SIMULATION, reason=SIMULATION,
                    acknowledgedItems=[a["id"] for a in status["requiredAcknowledgements"]])
        return self.c.fem_stopc_decide(body)

    def test_stopc_binding(self):
        approved = self.decide(key="first")
        self.assertTrue(approved["status"]["accepted"])
        self.assertEqual(approved["status"]["credibility"]["resultVersion"], RESULT)
        c = self.c
        self.assertTrue(c.fem_walk_status(TASK, RUN)["structure"]["accepted"])
        self.decide("repair")
        self.assertIn("accepted_structure", c.fem_walk_status(TASK, RUN)["missing"])
        self.assertTrue(self.decide(key="first")["duplicate"])
        self.assertFalse(c.fem_walk_status(TASK, RUN)["structure"]["accepted"])
        self.decide(key="next")
        self.assertTrue(c.fem_walk_status(TASK, RUN)["structure"]["accepted"])
        new_result = self.store_results(self.files)
        self.assertNotEqual(new_result["version"], RESULT)
        self.assertFalse(c.fem_walk_status(TASK, RUN)["structure"]["accepted"])
        self.decide()
        self.assertEqual(c.fem_walk_status(TASK, RUN)["structure"]["resultVersion"], new_result["version"])

    def test_accepted_round_takes_precedence_over_later_baseline_results(self):
        c = self.c
        folder = self.run / "site/calibration/rounds/R001"
        folder.mkdir(parents=True)
        model = folder / "R001.inp"
        model.write_text(self.model.read_text().replace("4000000", "4100000"))
        sha = c.fem_sha256_file(model)
        shutil.copyfile(self.model.parent / "params.json", folder / "params.json")
        (folder / "round.json").write_text(json.dumps({
            "round_id": "R001", "model_file": model.name, "model_sha256": sha,
            "parent": {"kind": "model", "id": "baseline", "model_file": "initial.inp", "model_sha256": self.sha},
            "changes": [], "status": "approved",
        }))
        data = package(sha, self.files, model.name)
        result = c.fem_store_results(TASK, RUN, io.BytesIO(data), len(data), label="plate-round", round_id="R001")
        self.store_results(self.files)
        accepted = self.decide(version="R001")
        self.assertTrue(accepted["status"]["accepted"])
        structure = c.fem_walk_status(TASK, RUN)["structure"]
        self.assertTrue(structure["accepted"])
        self.assertEqual(structure["modelSha256"], sha)
        self.assertEqual(structure["resultVersion"], result["record"]["version"])
        model.write_text(model.read_text() + "** changed after acceptance\n")
        self.assertFalse(c.fem_walk_status(TASK, RUN)["structure"]["accepted"])

    def test_missing_generalized_mass_and_unsupported_units(self):
        self.files.pop("modal_gm.csv")
        self.store_results(self.files)
        self.decide()
        self.assertIn("modal_gm", self.c.fem_walk_status(TASK, RUN)["missing"])
        for params in ({"_units": "m-kg-s"}, {}):
            (self.run / "model/params.json").write_text(json.dumps(params))
            self.assertIn("model_units", self.c.fem_walk_status(TASK, RUN)["missing"])

    def prepare(self, xlsx=False):
        missing = [p for p in ("numpy", "scipy", "pandas", "openpyxl") if importlib.util.find_spec(p) is None]
        if not (PLUGIN / "tools/walk.py").is_file():
            missing.append("tools/walk.py")
        if missing:
            self.skipTest("跳过真实行人插件端到端测试，缺少 " + ", ".join(missing))
        self.decide()
        c = self.c
        c.fem_rlog_set_config(dict(TARGET, enabled=True))
        for upload in (record_table(xlsx), trial(), trial(True)):
            self.assertTrue(c.fem_walk_upload_record(upload)["ok"])
        status = c.fem_walk_status(TASK, RUN)
        self.assertTrue(status["ready"], (status["missing"], status.get("issues")))
        self.assertEqual(status["structure"]["modelSha256"], self.sha)
        self.assertEqual(status["structure"]["resultVersion"], RESULT)

    def freeze(self, key):
        response = self.c.fem_walk_predict(dict(TARGET, requestId=key))
        self.assertTrue(response["ok"], response.get("error"))
        prediction = response["status"]["prediction"]
        self.assertEqual(prediction["predictionId"], response["predictionId"])
        self.assertFalse(prediction["stale"])
        self.assertEqual(prediction["bandHz"], CRITERIA["band_hz"])
        self.assertEqual(prediction["damping"][0]["range"], [0.009, 0.016])
        self.assertEqual(prediction["damping"][0]["from"], "V1")
        self.assertEqual(len(prediction["records"]), 2)
        secret = next(r for r in prediction["records"] if r["group"] == "blind")
        self.assertEqual(secret, {"file": BLIND, "group": "blind", "hidden": True})
        return dict(TARGET, predictionId=response["predictionId"], predictionSha256=prediction["predictionSha256"])

    def stage(self, request):
        return self.run / "site/walking/staging" / request["predictionId"]

    def test_prediction_isolation_and_tampering(self):
        self.prepare(xlsx=True)
        c = self.c
        first = self.freeze("request-1")
        self.assertEqual(first, self.freeze("request-1"))
        snapshot = self.stage(first) / "results/walk/calibrated/prediction.json"
        before = snapshot.read_bytes()
        second = self.freeze("request-2")
        self.assertNotEqual(self.stage(first), self.stage(second))
        self.assertEqual(snapshot.read_bytes(), before)
        for upload in (record_table(), trial(), dict(trial(True), group="test")):
            with self.assertRaises(ValueError):
                c.fem_walk_upload_record(upload)
        request = dict(second, group="blind")
        with self.assertRaises(ValueError):
            c.fem_walk_reveal(dict(request, predictionSha256="a" * 64))
        for path in (self.run / "site/walking/records" / BLIND,
                     self.stage(second) / "results/walk/calibrated/prediction.json"):
            original = path.read_bytes()
            path.write_bytes(original + b"\n")
            with self.assertRaises(ValueError):
                c.fem_walk_reveal(request)
            path.write_bytes(original)
        self.decide("repair")
        with self.assertRaises(ValueError):
            c.fem_walk_reveal(request)
        self.assertIsNone(c.fem_walk_status(TASK, RUN)["blindReveal"])

    def test_real_walk_end_to_end(self):
        c = self.c
        ledger_before = self.ledger.read_bytes()
        self.prepare()
        binding = self.freeze("simulated-plate")
        stage = self.stage(binding)
        inp = json.loads((stage / "inputs/measured.json").read_text())
        self.assertAlmostEqual(inp["modes"][0]["sensors"][0]["x"], 110)
        self.assertAlmostEqual(inp["modes"][0]["sensors"][0]["y"], 48)
        self.assertEqual(inp["modes"][0]["damping_ratio"], 0.012)
        self.assertEqual((stage / "results/calibrated/modal_gm.csv").read_text(), self.files["modal_gm.csv"])
        result = c.fem_walk_reveal(dict(binding, group="test"))
        self.assertTrue(result["ok"])
        status = c.fem_walk_status(TASK, RUN)
        self.assertIsNone(status["blindReveal"])
        self.assertEqual(status["testReveal"]["records"][0]["file"], TEST)
        hidden = next(r for r in status["prediction"]["records"] if r["group"] == "blind")
        self.assertEqual(hidden, {"file": BLIND, "group": "blind", "hidden": True})
        request = dict(binding, group="blind")
        barrier = threading.Barrier(2)

        def reveal():
            barrier.wait(timeout=10)
            return c.fem_walk_reveal(request)

        with ThreadPoolExecutor(max_workers=2) as pool:
            replies = [pool.submit(reveal) for _ in range(2)]
            results = [r.result(timeout=150) for r in replies]
        self.assertEqual(sum(bool(r["ok"]) for r in results), 1)
        self.assertEqual([r["errorCode"] for r in results if not r["ok"]], ["already_revealed"])
        self.assertEqual(c.fem_walk_reveal(request)["errorCode"], "already_revealed")
        status = c.fem_walk_status(TASK, RUN)
        self.assertTrue(status["prediction"]["blindRevealed"])
        self.assertTrue(status["blindReveal"]["blind"])
        self.assertEqual(self.ledger.read_bytes(), ledger_before)
        for group, filename in (("test", TEST), ("blind", BLIND)):
            reveal = status[group + "Reveal"]
            row, = reveal["records"]
            self.assertEqual(row["file"], filename)
            self.assertEqual(reveal["criteria"], CRITERIA)
            self.assertEqual(set(reveal["checks"]), {"B1", "B2", "C1", "C2"})
            pred = next(r for r in status["prediction"]["records"] if r["file"] == filename)
            self.assertEqual(pred["fp_hz"], 2.0 if group == "test" else 1.875)
            self.assertGreater(pred["rms"]["p50"][1], 0)
            self.assertGreater(row["rms_meas"][1], 0)
            print(group, filename, "S2", json.dumps({
                "fp_hz": pred["fp_hz"],
                "rms": [pred["rms"][p][1] for p in ("p5", "p50", "p95")],
                "peak": [pred["peak"][p][1] for p in ("p5", "p50", "p95")],
                "rms_meas": row["rms_meas"][1], "peak_meas": row["peak_meas"][1],
                "checks": {key: check["pass"] for key, check in reveal["checks"].items()},
            }))
        for group in ("test", "blind"):
            with self.assertRaises(ValueError):
                c.fem_walk_upload_record(dict(trial(True), fileName="renamed.csv", group=group))
        with self.assertRaises(ValueError):
            c.fem_walk_predict(dict(TARGET, requestId="after-blind"))
        self.model.write_text(self.model.read_text().replace("4000000", "4100000"))
        stale = c.fem_walk_status(TASK, RUN)["prediction"]
        self.assertTrue(stale["stale"])
        self.assertIn("model_changed", stale["staleReasons"])
        if WRITE_FIXTURE:
            write_fixture(status, stage, c.FEM_TASKS)


if __name__ == "__main__":
    unittest.main(verbosity=2)
