"""Contract and ODB-reader checks using injected objects; no Abaqus is invoked."""

import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace as Obj
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
import extract_smartbridge as extractor
import run_smartbridge as runner


def job():
    return {
        "schema": "smartbridge-abaqus-job-v1", "bridgeId": "SB-0001", "revision": 4,
        "modelFingerprint": "sb1-0123456789abcdef",
        "components": [{"id": "G1", "x": 0, "z": 0, "parameters": {
            "length": 10, "width": 1, "height": 1, "offsetX": 0, "offsetZ": 0,
            "elasticModulus": 30000, "density": 2500, "poisson": 0.2,
        }}],
    }


def mapping():
    return {"schema": "smartbridge-abaqus-mapping-v1", "displacementUnit": "mm", "mappings": [{
        "componentId": "G1", "instance": "GIRDER-1", "region": {"type": "nodeSet", "name": "CHECK"},
        "step": "Load", "frameIndex": -1, "threshold": 4.5,
    }]}


class Field:
    componentLabels = ("U1", "U2", "U3", "UR1")
    isComplex = False

    def __init__(self, values):
        self.values = values
        self.regions = []

    def getSubset(self, region):
        self.regions.append(region)
        return self


def value(label, data, instance="GIRDER-1"):
    return Obj(instance=Obj(name=instance), nodeLabel=label, data=data, position="NODAL")


def odb():
    field = Field([value(1, (3, 4, 0, 9000)), value(2, (0, 0, 2, 10000)), value(1, (99, 99, 99, 0), "OTHER")])
    region = Obj(nodes=[Obj(label=1), Obj(label=2)])
    instance = Obj(nodeSets={"CHECK": region}, elementSets={"MEMBERS": Obj(elements=[Obj(connectivity=(1, 2))])})
    frame = Obj(frameValue=2.5, fieldOutputs={"U": field}, associatedFrame=None, loadCase=None)
    first = Obj(frameValue=0.0, fieldOutputs={"U": Field([value(1, (0, 0, 0, 0)), value(2, (0, 0, 0, 0))])}, associatedFrame=None, loadCase=None)
    return Obj(rootAssembly=Obj(instances={"GIRDER-1": instance}), steps={"Load": Obj(domain="TIME", frames=[first, frame])}, close=lambda: None)


class ExtractionChecks(unittest.TestCase):
    def test_hangers_cables_and_parameter_prefix_collisions(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "job.json"
            model = job()
            rod = model["components"][0]
            rod.update(id="H-N1", kind="hanger")
            rod["parameters"]["width"] = 0.0381
            cable = dict(rod, id="C-N", kind="cable", path=[[-0.5, 0.5], [0, -0.5], [0.5, 0.5]])
            model["components"].append(cable)
            path.write_text(json.dumps(model))
            values = runner.read_job(path)[2]
            self.assertEqual(values["h_n1_width"], 0.0381)
            self.assertEqual(values["c_n_point1_x"], -5)
            self.assertEqual(values["c_n_point2_y"], -0.5)
            cable["path"][0][0] = 0.6
            path.write_text(json.dumps(model))
            with self.assertRaises(ValueError):
                runner.read_job(path)
            cable["path"][0][0] = -0.5
            model["components"].append(dict(rod, id="h_n1"))
            path.write_text(json.dumps(model))
            with self.assertRaisesRegex(ValueError, "duplicate"):
                runner.read_job(path)

    def test_optional_vertical_centre(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "model.json"
            model = job()
            path.write_text(json.dumps(model))
            self.assertNotIn("g1_y", runner.read_job(path)[2])
            model["components"][0]["y"] = 7.25
            path.write_text(json.dumps(model))
            self.assertEqual(runner.read_job(path)[2]["g1_y"], 7.25)

    def result(self, changes=None, database=None):
        config = mapping()
        if changes:
            config["mappings"][0].update(changes)
        return extractor.extract_report(job(), config, database or odb(), "bridge.odb", True)

    def test_exact_maximum_and_full_provenance(self):
        database = odb()
        report = self.result(database=database)
        result = report["analysis"]["findings"][0]
        self.assertEqual((result["componentId"], result["actual"], result["limit"], result["unit"]), ("G1", 5.0, 4.5, "mm"))
        self.assertEqual(result["context"]["frame"], 1)
        self.assertEqual(result["context"]["frameValue"], 2.5)
        self.assertEqual(result["context"]["nodeLabel"], 1)
        self.assertEqual(result["context"]["setName"], "CHECK")
        self.assertEqual(report["modelFingerprint"], job()["modelFingerprint"])
        self.assertEqual(report["status"], "completed")
        self.assertEqual(len(database.steps["Load"].frames[-1].fieldOutputs["U"].regions), 1)
        json.dumps(report, allow_nan=False)

    def test_user_declared_m_units_are_not_guessed_or_converted(self):
        config = mapping()
        config["displacementUnit"] = "m"
        result = extractor.extract_report(job(), config, odb(), "bridge.odb", True)["analysis"]["findings"][0]
        self.assertEqual((result["actual"], result["limit"], result["unit"]), (5.0, 4.5, "m"))

    def test_element_set_uses_exact_connectivity(self):
        result = self.result({"region": {"type": "elementSet", "name": "MEMBERS"}})["analysis"]["findings"][0]
        self.assertEqual(result["actual"], 5)
        self.assertEqual(result["context"]["setType"], "elementSet")

    def test_case_sensitive_unknown_component_is_unresolved(self):
        findings = self.result({"componentId": "g1"})["analysis"]["findings"]
        self.assertTrue(all(row["componentId"] is None and row["actual"] is None for row in findings))

    def test_no_mapping_never_attributes_a_result(self):
        config = mapping()
        config["mappings"] = []
        result = extractor.extract_report(job(), config, odb(), "bridge.odb", True)["analysis"]["findings"][0]
        self.assertIsNone(result["componentId"])
        self.assertIsNone(result["actual"])

    def test_missing_region_instance_step_and_field_are_not_zero(self):
        for changes in ({"instance": "GIRDER"}, {"region": {"type": "nodeSet", "name": "CHECK-NOT"}}, {"step": "Load-NOT"}):
            result = self.result(changes)["analysis"]["findings"][0]
            self.assertEqual(result["componentId"], "G1")
            self.assertIsNone(result["actual"])
        database = odb()
        database.steps["Load"].frames[-1].fieldOutputs = {}
        self.assertIsNone(self.result(database=database)["analysis"]["findings"][0]["actual"])

    def test_missing_threshold_retains_measurement_without_pass_fail_claim(self):
        result = self.result({"threshold": None})["analysis"]["findings"][0]
        self.assertEqual(result["actual"], 5)
        self.assertIsNone(result["limit"])

    def test_nonfinite_or_incomplete_output_invalidates_maximum(self):
        for invalid in (float("nan"), float("inf")):
            database = odb()
            database.steps["Load"].frames[-1].fieldOutputs["U"].values[1].data = (invalid, 0, 0, 0)
            result = self.result(database=database)["analysis"]["findings"][0]
            self.assertIsNone(result["actual"])
            json.dumps(result, allow_nan=False)
        database = odb()
        database.steps["Load"].frames[-1].fieldOutputs["U"].values.pop(1)
        self.assertIsNone(self.result(database=database)["analysis"]["findings"][0]["actual"])

    def test_double_precision_data_fallback(self):
        class DoubleValue:
            instance = Obj(name="GIRDER-1")
            nodeLabel = 1
            position = "NODAL"
            dataDouble = (3.0, 4.0, 0.0, 9000.0)

            @property
            def data(self):
                raise RuntimeError("Use dataDouble for double precision")

        database = odb()
        database.steps["Load"].frames[-1].fieldOutputs["U"].values[0] = DoubleValue()
        self.assertEqual(self.result(database=database)["analysis"]["findings"][0]["actual"], 5)

    def test_invalid_thresholds_and_frames_are_rejected(self):
        for invalid in (0, -1, float("nan"), float("inf"), "4.5"):
            result = self.result({"threshold": invalid})["analysis"]["findings"][0]
            self.assertIsNone(result["actual"])
            self.assertIsNone(result["limit"])
        for invalid in (-2, 2, 1.5, True, None):
            self.assertIsNone(self.result({"frameIndex": invalid})["analysis"]["findings"][0]["actual"])
        self.assertEqual(self.result({"frameIndex": 0})["analysis"]["findings"][0]["actual"], 0)

    def test_complex_modal_and_loadcase_mismatch_not_treated_as_static(self):
        database = odb()
        database.steps["Load"].domain = "FREQUENCY"
        self.assertIsNone(self.result(database=database)["analysis"]["findings"][0]["actual"])
        database = odb()
        database.steps["Load"].frames[-1].fieldOutputs["U"].isComplex = True
        self.assertIsNone(self.result(database=database)["analysis"]["findings"][0]["actual"])
        self.assertIsNone(self.result({"loadCase": "Unverified"})["analysis"]["findings"][0]["actual"])

    def test_without_sta_verification_odb_read_is_not_completed_solver(self):
        self.assertEqual(extractor.extract_report(job(), mapping(), odb(), "bridge.odb")["status"], "failed")

    def test_cli_injects_odb_access_closes_database_and_writes_json(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            job_path, mapping_path = folder / "job.json", folder / "mapping.json"
            job_path.write_text(json.dumps(job()))
            mapping_path.write_text(json.dumps(mapping()))
            (folder / "bridge.sta").write_text("THE ANALYSIS HAS COMPLETED SUCCESSFULLY")
            database, closed = odb(), []
            database.close = lambda: closed.append(True)
            output = folder / "result.json"
            with patch.dict(sys.modules, {"odbAccess": Obj(openOdb=lambda **kw: database)}), patch.object(sys, "argv", ["extract", str(job_path), str(folder / "bridge.odb"), str(mapping_path), "--output", str(output)]), patch("sys.stdout", new=io.StringIO()):
                self.assertEqual(extractor.main(), 0)
            self.assertTrue(closed)
            self.assertEqual(json.loads(output.read_text())["analysis"]["findings"][0]["actual"], 5)


class RunnerChecks(unittest.TestCase):
    def run_fixture(self, use_mapping, extraction_failure=False):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            job_path, deck_path, mapping_path = folder / "job.json", folder / "deck.inp", folder / "mapping.json"
            job_path.write_text(json.dumps(job()))
            deck_path.write_text("*INCLUDE, INPUT=smartbridge_parameters.inc\n*ELASTIC\n<g1_elasticmodulus>, <g1_poisson>\n")
            mapping_path.write_text(json.dumps(mapping()))
            calls = []

            def run(command, cwd, **kwargs):
                cwd = Path(cwd)
                calls.append(command)
                if "python" in command:
                    if extraction_failure:
                        return Obj(returncode=1)
                    exported = json.loads((cwd / "smartbridge-job.json").read_text())
                    config = json.loads((cwd / "smartbridge-mapping.json").read_text())
                    report = extractor.extract_report(exported, config, odb(), "bridge.odb", True)
                    Path(command[-1]).write_text(json.dumps(report, allow_nan=False))
                else:
                    (cwd / "bridge.sta").write_text("THE ANALYSIS HAS COMPLETED SUCCESSFULLY")
                    (cwd / "bridge.odb").write_bytes(b"mock ODB for protocol check")
                return Obj(returncode=0)

            arguments = ["run", str(job_path), str(deck_path)] + (["--mapping", str(mapping_path)] if use_mapping else [])
            with patch.object(sys, "argv", arguments), patch.object(runner.shutil, "which", return_value="mock-abaqus"), patch.object(runner.subprocess, "run", side_effect=run), patch.object(runner.Path, "cwd", return_value=folder), patch("sys.stdout", new=io.StringIO()) as output:
                self.assertEqual(runner.main(), 0)
            report = json.loads(Path(output.getvalue().strip()).read_text())
            self.assertEqual(report["status"], "completed")
            self.assertEqual(report["modelFingerprint"], job()["modelFingerprint"])
            self.assertEqual("analysis" in report, use_mapping and not extraction_failure)
            self.assertEqual(len(calls), 2 if use_mapping else 1)
            if extraction_failure:
                self.assertIn("Displacement extraction failed", report["message"])

    def test_legacy_solver_only_report_preserved(self):
        self.run_fixture(False)

    def test_optional_extraction_keeps_job_snapshot(self):
        self.run_fixture(True)

    def test_failed_extraction_preserves_only_verified_solver_completion(self):
        self.run_fixture(True, extraction_failure=True)


if __name__ == "__main__":
    unittest.main()
