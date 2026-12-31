#!/usr/bin/env python3
"""Tests for M4-A component inspection, shared section splitting, proof verification, decisions, solve package, and Q&A."""
from __future__ import annotations

import hashlib
import http.server
import importlib.util
import io
import json
import math
import os
import shutil
import socketserver
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONNECTOR_PATH = ROOT / "public" / "abaqus" / "smartbridge_connector.py"


def load_connector():
    spec = importlib.util.spec_from_file_location("smartbridge_connector_m4a", CONNECTOR_PATH)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


SAMPLE_INP = """** Sample bridge INP for M4-A tests
*Node
1, 0.0, 0.0, 0.0
2, 10.0, 0.0, 0.0
3, 0.0, 0.0, 5.0
4, 10.0, 0.0, 5.0
5, 5.0, 0.0, 0.0
6, 5.0, 0.0, 5.0
7, 20.0, 0.0, 0.0
8, 20.0, 5.0, 0.0
9, 25.0, 5.0, 0.0
10, 25.0, 0.0, 0.0
*Element, type=T3D2, elset=M10
3007, 1, 3
3008, 2, 4
3009, 5, 6
*Element, type=B31, elset=M9
101, 1, 5
102, 5, 2
*Element, type=B31, elset=M5
201, 2, 7
*Element, type=S4R, elset=M8
401, 7, 8, 9, 10
*Material, name=WIRE7
*Elastic
195000000000.0, 0.3
*Density
7850.0
*Material, name=C40
*Elastic
32500000000.0, 0.2
*Density
2400.0
*Material, name=SM490Y
*Elastic
205000000000.0, 0.3
*Density
7850.0
*Solid Section, elset=M10, material=WIRE7
0.003502
*Beam General Section, elset=M9, section=GENERAL, density=2400.0
18.1, 19.9, 0.0, 1120.0, 72.0
0.0, 1.0, 0.0
35220500000.0, 14675208333.3
*Beam Section, elset=M5, material=SM490Y, section=BOX
1.6, 2.3, 0.028, 0.028, 0.028, 0.028
0.0, 1.0, 0.0
*Shell Section, elset=M8, material=C40, offset=0.0
0.26, 5
*Step, name=Modal, perturbation
*Frequency, eigensolver=Lanczos
10
*End Step
"""


class MockPluginHandler(http.server.BaseHTTPRequestHandler):
    notes = []

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8", errors="replace")
        try:
            data = json.loads(body)
        except Exception:
            data = {"raw": body}
        if self.path == "/api/note":
            self.__class__.notes.append(data)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ok":true}')
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):
        return


class TestConnectorComponent(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load_connector()
        cls.tmp = tempfile.TemporaryDirectory(prefix="sb_m4a_test_")
        cls.root = Path(cls.tmp.name)
        cls.tasks_root = cls.root / "tasks"
        cls.plugin_dir = cls.root / "plugin"
        (cls.plugin_dir / "tools").mkdir(parents=True, exist_ok=True)
        for tool_name in cls.mod.FEM_SOLVE_TOOLS:
            (cls.plugin_dir / "tools" / tool_name).write_text("# stub tool\n", encoding="utf-8")

        cls.task_id = "sb-fem-000000000001"
        cls.run_id = "R20261229-000001"
        cls.task_dir = cls.tasks_root / cls.task_id
        cls.run_dir = cls.task_dir / "workspace" / "runs" / cls.run_id
        (cls.run_dir / "model").mkdir(parents=True, exist_ok=True)
        (cls.run_dir / "ledger").mkdir(parents=True, exist_ok=True)
        (cls.run_dir / ".fem").mkdir(parents=True, exist_ok=True)

        # Write mock plugin HTTP server so /api/note delivery can be verified
        MockPluginHandler.notes = []
        cls.note_server = socketserver.TCPServer(("127.0.0.1", 0), MockPluginHandler)
        cls.note_port = cls.note_server.server_address[1]
        cls.note_thread = threading.Thread(target=cls.note_server.serve_forever, daemon=True)
        cls.note_thread.start()

        (cls.task_dir / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"current_run": cls.run_id}),
            encoding="utf-8",
        )
        (cls.run_dir / "model" / "initial.inp").write_text(SAMPLE_INP, encoding="utf-8")
        (cls.run_dir / "model" / "params.json").write_text(
            json.dumps({"_units": "m-kg-s", "gravity": 9.80665}),
            encoding="utf-8",
        )
        build_json = {
            "schema": "inpgen-build-v1",
            "components": {
                "M10": {"elset": "M10", "element": "T3D2", "material": "WIRE7", "section": "M10_AREA", "n_elements": 3},
                "M9": {"elset": "M9", "element": "B31", "material": "C40", "section": "PC_BOX", "n_elements": 2},
                "M5": {"elset": "M5", "element": "B31", "material": "SM490Y", "section": "EDGE_BOX", "n_elements": 1},
                "M8": {"elset": "M8", "element": "S4R", "material": "C40", "section": "M8_SHELL", "n_elements": 1},
                "M10_XSS": {"elset": "M10", "element": "T3D2", "material": "WIRE7", "section": "M10_AREA", "n_elements": 3},
            },
        }
        (cls.run_dir / "model" / "initial.build.json").write_text(json.dumps(build_json), encoding="utf-8")
        evidence_json = {
            "components": [
                {"id": "M10", "sheet_id": "M10", "name": "Hanger cables", "source": "Drawing p12, p15", "category": "truss"},
                {"id": "M9", "sheet_id": "M9", "name": "PC Box girder", "source": "Drawing p8", "category": "beam"},
                {"id": "M8", "sheet_id": "M8", "name": "Deck slab", "source": "Drawing p9", "category": "shell"},
                {"id": "M10_XSS", "sheet_id": "M10_XSS", "name": "<script>alert(1)</script>Malicious", "source": "User test", "category": "truss"},
            ]
        }
        (cls.run_dir / "ledger" / "evidence.json").write_text(json.dumps(evidence_json), encoding="utf-8")

        cls.orig_tasks = cls.mod.FEM_TASKS
        cls.orig_plugin = cls.mod.fem_plugin
        cls.orig_task_port = cls.mod.fem_task_port
        cls.mod.FEM_TASKS = cls.tasks_root
        cls.mod.fem_plugin = lambda: str(cls.plugin_dir)
        cls.mod.fem_task_port = lambda name, create=False: cls.note_port if name == cls.task_id else None

    @classmethod
    def tearDownClass(cls):
        cls.mod.FEM_TASKS = cls.orig_tasks
        cls.mod.fem_plugin = cls.orig_plugin
        cls.mod.fem_task_port = cls.orig_task_port
        cls.note_server.shutdown()
        cls.note_server.server_close()
        cls.tmp.cleanup()

    def test_01_inspect_component_and_shared_info(self):
        res = self.mod.fem_get_component(self.task_id, run=self.run_id, version="baseline", comp_id="3007")
        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["id"], "3007")
        self.assertEqual(res["componentId"], "M10")
        self.assertEqual(res["material"]["name"], "WIRE7")
        self.assertEqual(res["source"]["pages"], [12, 15])
        self.assertTrue(res["splitRequiredIfSingleElement"])
        self.assertEqual(res["sharedSectionComponents"][0]["otherElementCount"], 2)

        # Component sharing material C40 (M9 and M8)
        m8 = self.mod.fem_get_component(self.task_id, run=self.run_id, version="baseline", comp_id="M8")
        self.assertEqual(m8["status"], "ok")
        self.assertTrue(any(x["material"] == "C40" for x in m8["sharedMaterialComponents"]))

    def test_02_ambiguous_candidates_never_guess(self):
        res = self.mod.fem_get_component(self.task_id, run=self.run_id, version="baseline", comp_id="M1")
        self.assertEqual(res["status"], "ambiguous")
        self.assertGreaterEqual(len(res["candidates"]), 2)

    def test_03_percent_ambiguity_requires_clarification(self):
        res = self.mod.fem_preview_component_change({
            "task": self.task_id,
            "run": self.run_id,
            "version": "baseline",
            "componentIds": ["3007"],
            "property": "section",
            "mode": "percent",
            "value": 5,
            "unit": "%",
        })
        self.assertEqual(res["status"], "needs_clarification")
        props = {o["property"] for o in res["clarificationOptions"]}
        self.assertEqual(props, {"area", "diameter"})

    def test_04_t13_shared_section_split_area_and_diameter_proof_and_apply(self):
        # Area +5% on single hanger element 3007
        prev_area = self.mod.fem_preview_component_change({
            "task": self.task_id,
            "run": self.run_id,
            "version": "baseline",
            "componentIds": ["3007"],
            "property": "area",
            "mode": "percent",
            "value": 5,
            "unit": "%",
        })
        self.assertEqual(prev_area["status"], "ok")
        self.assertTrue(prev_area["splitRequired"])
        self.assertAlmostEqual(prev_area["newValue"], 0.003502 * 1.05, places=10)
        proof = prev_area["proof"]
        self.assertTrue(proof["proofPassed"])
        self.assertTrue(proof["numberingPreserved"])
        self.assertEqual(proof["changedCount"], 1)
        self.assertEqual(proof["unchangedCount"], 6)  # 7 total elements - 1 target = 6 untouched
        self.assertEqual(proof["outsideTargetChangedCount"], 0)
        self.assertEqual(proof["changedElements"][0]["elementId"], "3007")

        # Diameter +5% => Area scales by (1.05)^2
        prev_diam = self.mod.fem_preview_component_change({
            "task": self.task_id,
            "run": self.run_id,
            "version": "baseline",
            "componentIds": ["3007"],
            "property": "diameter",
            "mode": "percent",
            "value": 5,
            "unit": "%",
        })
        self.assertEqual(prev_diam["status"], "ok")
        self.assertTrue(any("^2" in f for f in prev_diam["formulas"]))
        self.assertAlmostEqual(
            prev_diam["proof"]["changedElements"][0]["after"]["sectionParams"]["area"],
            0.003502 * (1.05 ** 2),
            places=10,
        )

        # Stale SHA must be rejected
        with self.assertRaises(self.mod.FemResultMismatch) as ctx:
            self.mod.fem_decide_component_change({
                "task": self.task_id,
                "run": self.run_id,
                "previewId": prev_area["previewId"],
                "baseModelSha256": "0" * 64,
                "previewDigest": prev_area["previewDigest"],
                "decision": "apply",
            })
        self.assertEqual(ctx.exception.code, "stale_model_sha")

        # Apply decision
        applied = self.mod.fem_decide_component_change({
            "task": self.task_id,
            "run": self.run_id,
            "previewId": prev_area["previewId"],
            "baseModelSha256": prev_area["baseModelSha256"],
            "previewDigest": prev_area["previewDigest"],
            "decision": "apply",
            "requestId": "req-t13-001",
            "by": "engineer",
        })
        self.assertEqual(applied["status"], "applied")
        self.assertEqual(applied["modelStatus"], "unsolved")
        self.assertFalse(applied["inheritsOldResults"])
        self.assertFalse(applied["scriptModified"])
        self.assertFalse(applied["deduplicated"])
        self.assertEqual(applied["pluginNote"]["status"], "sent")
        self.assertTrue(any("建模脚本本身没有修改" in n.get("text", "") for n in MockPluginHandler.notes))

        # Duplicate decision must deduplicate
        dup = self.mod.fem_decide_component_change({
            "task": self.task_id,
            "run": self.run_id,
            "previewId": prev_area["previewId"],
            "baseModelSha256": prev_area["baseModelSha256"],
            "previewDigest": prev_area["previewDigest"],
            "decision": "apply",
            "requestId": "req-t13-001",
            "by": "engineer",
        })
        self.assertTrue(dup["deduplicated"])
        self.assertEqual(dup["changeId"], applied["changeId"])

        # Solve package download works for the new version
        spool, zip_name, manifest = self.mod.fem_build_component_solve_package(
            self.task_id, run=self.run_id, change_id=applied["changeId"]
        )
        try:
            self.assertEqual(manifest["model_sha256"], applied["newModelSha256"])
            self.assertIn(applied["changeId"], zip_name)
        finally:
            spool.close()

        # Results library accepts a results ZIP bound by SHA-256 to this change version
        res_buf = io.BytesIO()
        with zipfile.ZipFile(res_buf, "w") as zf:
            zf.writestr("manifest.json", json.dumps({
                "task": self.task_id,
                "run": self.run_id,
                "model": applied["modelFile"],
                "model_sha256": applied["newModelSha256"],
            }))
            zf.writestr("results/modal/modes.csv", "mode,freq_hz\n1,0.52\n")
        res_bytes = res_buf.getvalue()
        stored = self.mod.fem_store_results(
            self.task_id, self.run_id, io.BytesIO(res_bytes), len(res_bytes), label="t13-res"
        )
        self.assertTrue(stored["ok"])
        self.assertEqual(stored["record"]["bindingStatus"], "bound")
        self.assertEqual(stored["record"]["modelSha256"], applied["newModelSha256"])

    def test_05_beam_general_shell_and_unsupported_section(self):
        # Beam general section: J +10%
        gen = self.mod.fem_preview_component_change({
            "task": self.task_id,
            "run": self.run_id,
            "version": "baseline",
            "componentIds": ["M9"],
            "property": "J",
            "mode": "percent",
            "value": 10,
        })
        self.assertEqual(gen["status"], "ok")
        self.assertAlmostEqual(gen["newValue"], 72.0 * 1.1, places=6)

        # Shell section: thickness to 300 mm
        sh = self.mod.fem_preview_component_change({
            "task": self.task_id,
            "run": self.run_id,
            "version": "baseline",
            "componentIds": ["M8"],
            "property": "thickness",
            "mode": "value",
            "value": 300,
            "unit": "mm",
        })
        self.assertEqual(sh["status"], "ok")
        self.assertAlmostEqual(sh["newValue"], 0.3, places=9)

        # Unsupported BOX section rejected
        box = self.mod.fem_preview_component_change({
            "task": self.task_id,
            "run": self.run_id,
            "version": "baseline",
            "componentIds": ["M5"],
            "property": "area",
            "mode": "percent",
            "value": 5,
        })
        self.assertEqual(box["status"], "error")
        self.assertEqual(box["code"], "unsupported_section_type")

    def test_06_nan_infinity_and_path_traversal_rejected(self):
        with self.assertRaises(ValueError):
            self.mod.fem_preview_component_change({
                "task": self.task_id,
                "run": self.run_id,
                "version": "baseline",
                "componentIds": ["3007"],
                "property": "area",
                "mode": "percent",
                "value": float("nan"),
            })
        with self.assertRaises(ValueError):
            self.mod.fem_preview_component_change({
                "task": self.task_id,
                "run": self.run_id,
                "version": "baseline",
                "componentIds": ["3007"],
                "property": "area",
                "mode": "percent",
                "value": float("inf"),
            })
        with self.assertRaises((ValueError, PermissionError, FileNotFoundError)):
            self.mod.fem_get_component("../escape", run=self.run_id, version="baseline", comp_id="M10")

    def test_07_qa_factual_vs_forwarded_and_malicious_name(self):
        ans = self.mod.fem_ask_component_question({
            "task": self.task_id,
            "run": self.run_id,
            "version": "baseline",
            "componentId": "M10",
            "question": "这个构件的材料和来源图纸页码是什么？",
        })
        self.assertEqual(ans["status"], "answered")
        self.assertEqual(ans["answeredBy"], "record")
        self.assertIn("WIRE7", [f.get("name") for f in ans["facts"]])
        again = self.mod.fem_ask_component_question({"task": self.task_id, "run": self.run_id, "componentId": "3007", "question": ans["question"], "forward": True})
        self.assertEqual(again["status"], "forwarded")
        self.assertTrue(ans["citations"])

        fwd = self.mod.fem_ask_component_question({
            "task": self.task_id,
            "run": self.run_id,
            "version": "baseline",
            "componentId": "M10",
            "question": "为什么当初选择这组吊杆布置？应该修改吗？",
        })
        self.assertEqual(fwd["status"], "forwarded")
        self.assertEqual(fwd["answeredBy"], "plugin_note")
        self.assertIsNone(fwd["answer"])
        self.assertEqual(fwd["deliveryStatus"], "sent")

        xss = self.mod.fem_get_component(self.task_id, run=self.run_id, version="baseline", comp_id="M10_XSS")
        self.assertEqual(xss["status"], "ok")
        self.assertEqual(xss["name"], "<script>alert(1)</script>Malicious")


    def _preview(self, ids, prop, mode, value, unit="", version="baseline"):
        return self.mod.fem_preview_component_change({"task": self.task_id, "run": self.run_id, "version": version, "componentIds": ids,
                                                      "property": prop, "mode": mode, "value": value, "unit": unit})

    def _decide(self, prev, decision, request_id=""):
        return self.mod.fem_decide_component_change({"task": self.task_id, "run": self.run_id, "previewId": prev["previewId"], "decision": decision,
                                                     "baseModelSha256": prev["baseModelSha256"], "previewDigest": prev["previewDigest"], "requestId": request_id})

    def test_08_units_follow_the_model(self):
        f = self.mod._fem_comp_unit_factor
        self.assertAlmostEqual(f("thickness", "mm", "in-lbf-s (psi)")[0], 1 / 25.4, places=12)
        self.assertEqual(f("thickness", "mm", "in-lbf-s (psi)")[1], "in")
        self.assertAlmostEqual(f("area", "ft2", "in-lbf-s (psi)")[0], 144.0, places=9)
        self.assertEqual(f("I11", "m4", "m-kg-s (Pa)")[0], 1.0)
        with self.assertRaises(ValueError):
            f("area", "mm2", None)
        prev = self._preview(["M8"], "thickness", "value", 300, "mm")
        self.assertAlmostEqual(prev["newValue"], 0.3)
        self.assertEqual(prev["unit"], "m")
        self.assertEqual(self._preview(["3007"], "area", "percent", 5, "%")["unit"], "m^2")

    def test_09_beam_dimensions(self):
        prev = self._preview(["M5"], "dim_t1", "percent", 10)
        self.assertEqual(prev["status"], "ok", prev)
        self.assertAlmostEqual(prev["newValue"], 0.0308)
        after = prev["proof"]["changedElements"][0]["after"]["dataLines"][0]
        self.assertEqual(after, "1.6,2.3,0.0308,0.028,0.028,0.028")
        self.assertEqual(self._preview(["M5"], "dim_t1", "value", 1.7)["code"], "invalid_target_value")
        self.assertEqual(self._preview(["M5"], "dim_h", "percent", 5)["code"], "unsupported_property")
        self.assertEqual(self._preview(["M5"], "dim_t1", "percent", 0)["code"], "no_change")

    def test_10_display_numbers_and_partial_matches(self):
        info = self.mod.fem_get_component(self.task_id, self.run_id, None, "M9-2")
        self.assertEqual((info["status"], info["id"], info["pickedMember"]), ("ok", "M9", "M9-2"))
        self.assertEqual(self._preview(["M9-2"], "area", "percent", 5)["status"], "not_found")
        self.assertEqual(self._preview(["Hanger"], "area", "percent", 5)["status"], "ambiguous")
        self.assertEqual(self._preview(["M10#101"], "area", "percent", 5)["status"], "not_found")

    def test_11_one_decision_per_preview(self):
        prev = self._preview(["3008"], "area", "percent", 7)
        self._decide(prev, "reject", "r-1")
        with self.assertRaises(self.mod.FemResultMismatch) as ctx:
            self._decide(prev, "apply", "r-2")
        self.assertEqual(ctx.exception.code, "already_decided")
        with self.assertRaises(self.mod.FemResultMismatch) as ctx:
            self._decide(prev, "apply", "r-1")
        self.assertEqual(ctx.exception.code, "request_id_reused")

    def test_12_edits_appear_as_versions_and_stack(self):
        first = self._decide(self._preview(["3007"], "area", "percent", 5), "apply")
        second = self._decide(self._preview(["M8"], "thickness", "value", 300, "mm", first["changeId"]), "apply")
        listed = {x["id"]: x for x in self.mod.fem_versions_list(self.task_id, self.run_id)["items"]}
        self.assertEqual(listed[second["changeId"]]["kind"], "change")
        self.assertEqual(listed[second["changeId"]]["parentId"], first["changeId"])
        self.assertFalse(listed[second["changeId"]]["solved"])
        cmp = self.mod.fem_versions_compare(self.task_id, "current", second["changeId"], self.run_id)
        self.assertEqual(cmp["localEditsA"], [])
        self.assertEqual([e["id"] for e in cmp["localEditsB"]], [first["changeId"], second["changeId"]])

    def test_13_parser_refuses_what_it_cannot_check(self):
        p = self.root / "odd.inp"
        p.write_text("*Part, name=A\n*Element, type=B31, elset=X\n1, 1, 2\n*End Part\n*Part, name=B\n*Element, type=B31, elset=Y\n1, 1, 2\n*End Part\n")
        with self.assertRaises(ValueError):
            self.mod._fem_comp_parse_inp_full(p)
        p.write_text("*Element, type=C3D20, elset=X\n1, 1, 2, 3,\n4, 5, 6\n2, 7, 8\n*Elset, elset=ALL\nX\n")
        got = self.mod._fem_comp_parse_inp_full(p)
        self.assertEqual(got["elements"]["1"]["nodes"], ("1", "2", "3", "4", "5", "6"))
        self.assertEqual(got["elsets"]["ALL"]["elems"], {"1", "2"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
