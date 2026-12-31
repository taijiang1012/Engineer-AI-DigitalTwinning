#!/usr/bin/env python3
"""Connector tests for M5-A extensions: literature/ranges/directions, walking response, and research log."""
import importlib.util
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONNECTOR_PATH = ROOT / "public" / "abaqus" / "smartbridge_connector.py"
PLUGIN_DIR = Path.home() / "Downloads/python/Engineer-AI-DigitalTwinning"


def load_connector():
    spec = importlib.util.spec_from_file_location("smartbridge_connector_m5a", CONNECTOR_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


TASK_ID = "sb-fem-0123456789ab"


def make_task(conn, base_dir, task_name=TASK_ID, run_id="run-001", accepted=False):
    base_dir = Path(base_dir).resolve()
    conn.FEM_TASKS = base_dir
    task_dir = base_dir / task_name
    run_dir = task_dir / "workspace" / "runs" / run_id
    (task_dir / "inputs").mkdir(parents=True, exist_ok=True)
    (run_dir / "model").mkdir(parents=True, exist_ok=True)
    (run_dir / "ledger").mkdir(parents=True, exist_ok=True)
    (run_dir / "results" / "calibrated").mkdir(parents=True, exist_ok=True)
    (task_dir / "workspace" / "fem-workspace.json").write_text(
        json.dumps({"active_run": run_id}), encoding="utf-8"
    )
    (run_dir / "model" / "v1.inp").write_text("*NODE\n1, 0., 0., 0.\n", encoding="utf-8")
    (run_dir / "ledger" / "evidence.json").write_text(
        json.dumps({
            "project": {
                "name": "SecretRiverProject",
                "bridge_name": "GoldenWhisperFootbridge",
                "code_system": "US",
            }
        }),
        encoding="utf-8",
    )
    if accepted:
        sc_dir = run_dir / "site" / "stopc"
        sc_dir.mkdir(parents=True, exist_ok=True)
        model_sha = conn.fem_model_sha256(run_dir, None)
        (sc_dir / "decisions.jsonl").write_text(
            json.dumps({
                "id": "SC-001",
                "action": "accept",
                "modelSha256": model_sha,
                "timestamp": "2026-12-29T10:00:00Z",
            }) + "\n",
            encoding="utf-8",
        )
    return task_dir, run_dir


class TestM5AExtensions(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="sb-m5a-"))
        self.conn = load_connector()
        self.orig_plugin_env = os.environ.get("FEM_PLUGIN")
        if PLUGIN_DIR.is_dir():
            os.environ["FEM_PLUGIN"] = str(PLUGIN_DIR)

    def tearDown(self):
        if self.orig_plugin_env is None:
            os.environ.pop("FEM_PLUGIN", None)
        else:
            os.environ["FEM_PLUGIN"] = self.orig_plugin_env
        shutil.rmtree(self.tmp, ignore_errors=True)

    # ---- F17 / F37: Literature, Ranges, Directions ----

    def test_refs_live_stats_and_no_apply(self):
        if not PLUGIN_DIR.is_dir():
            self.skipTest("Plugin repository not present.")
        _, run_dir = make_task(self.conn, self.tmp)
        ver_json = json.loads((PLUGIN_DIR / "references" / "VERSION.json").read_text(encoding="utf-8"))
        # Add a synthetic directions.json to verify separated origin classification
        (run_dir / "results" / "calibrated" / "directions.json").write_text(
            json.dumps({
                "created": "2026-12-29T00:00:00",
                "rows": [
                    {"id": "LIT.1", "title": "Bearing stiffness check", "sources": ["literature"],
                     "basis": {"precedents": [{"card": "LIB_TEST-C01", "other_system": False}]}},
                    {"id": "PT3.1", "title": "Error pattern modal shift", "component": "M1",
                     "sources": ["pattern"], "cells": ["M1.bending"]},
                    {"id": "FW.1", "title": "AI judgment row", "component": "H1", "sources": ["ai"]},
                    {"id": "LIT.2", "title": "Different design code", "sources": [],
                     "basis": {"precedents": [{"card": "LIB_TEST-C02", "other_system": True}]}},
                ],
            }),
            encoding="utf-8",
        )
        res = self.conn.fem_refs_query(TASK_ID, run="run-001", q="bearing", limit=10)
        self.assertTrue(res["readOnly"])
        self.assertFalse(res["allowApply"])
        self.assertEqual(res["version"]["sources"], ver_json["sources"])
        self.assertEqual(res["version"]["cards"], ver_json["cards"])
        self.assertGreater(res["totalMatched"], 0)
        self.assertLessEqual(len(res["cards"]), 10)
        for c in res["cards"]:
            self.assertFalse(c["allowApply"])
            self.assertIn("limitations", c)
            # DOI must be None or non-empty string
            if c["doi"] is not None:
                self.assertTrue(str(c["doi"]).strip())
        # Directions separated cleanly
        d = res["directions"]
        self.assertTrue(d["available"])
        self.assertEqual(d["counts"]["literature"], 1)
        self.assertEqual(d["counts"]["pattern"], 1)
        self.assertEqual(d["counts"]["property"], 1)
        self.assertEqual(d["counts"]["ai"], 1)
        self.assertEqual(d["counts"]["unknown"], 1)
        self.assertTrue(d["rows"][3]["otherSystem"])
        # Maintenance read-only & unchecked list present
        self.assertTrue(res["maintenance"]["readOnly"])
        self.assertEqual(
            res["maintenance"]["uncheckedTotal"],
            res["version"]["cards"] - res["version"]["cardsChecked"],
        )

    def test_refs_case_observation_cannot_apply(self):
        if not PLUGIN_DIR.is_dir():
            self.skipTest("Plugin repository not present.")
        make_task(self.conn, self.tmp)
        res = self.conn.fem_refs_query(TASK_ID, role="CASE_OBSERVATION", limit=5)
        self.assertGreater(len(res["cards"]), 0)
        for c in res["cards"]:
            self.assertTrue(c["isCaseObservation"])
            self.assertFalse(c["allowApply"])

    # ---- F67: Walking Response ----

    @staticmethod
    def _csv_record(fs=512):
        rows = ["time,PrivateChannel"] + [f"{i / fs},{i / 1000}" for i in range(fs * 3)]
        return "\n".join(rows) + "\n"

    def test_walking_readiness_gating_no_fake_curves(self):
        # The historical "accept" lacks Stop C binding digests and cannot authorize prediction.
        make_task(self.conn, self.tmp, accepted=True)
        st = self.conn.fem_walk_status(TASK_ID)
        self.assertFalse(st["ready"])
        self.assertIn("accepted_structure", st["missing"])
        self.assertIn("walking_records", st["missing"])
        self.assertIsNone(st["structure"]["resultVersion"])  # empty results/calibrated is not a version
        self.assertIsNone(st["prediction"])

    def test_walking_upload_validation_and_security(self):
        make_task(self.conn, self.tmp)
        csv = self._csv_record()
        body = dict(task=TASK_ID, fileName="walk.csv", content=csv, units="in/s^2",
                    sampleRateHz=512, group="test")
        for change in (
            {"fileName": "../escape.csv"}, {"fileName": "walk.json", "content": "{}"},
            {"units": "m/s^2"}, {"group": "other"}, {"sampleRateHz": 768},
            {"sampleRateHz": 256, "content": self._csv_record(256)},  # decimate q=1
            {"sampleRateHz": 500, "content": self._csv_record(500)},  # q=2 but time would drift
            {"content": csv.replace("0.5,", "0.50075,", 1)},  # same overall duration, uneven time
            {"content": csv.replace("0.0,0.0", "0.0,NaN", 1)},
            {"content": csv.replace("0.0,0.0", "0.0,Infinity", 1)},
        ):
            with self.subTest(changed=list(change)), self.assertRaises(ValueError):
                self.conn.fem_walk_upload_record(dict(body, **change))
        self.assertFalse(self.conn.fem_walk_status(TASK_ID)["records"])

    def test_walking_blind_upload_never_echoes_signal_properties(self):
        _, run_dir = make_task(self.conn, self.tmp)
        self.conn.fem_rlog_set_config({"task": TASK_ID, "enabled": True})
        body = dict(task=TASK_ID, fileName="walk_blind.csv", content=self._csv_record(),
                    units="in/s^2", sampleRateHz=512, group="blind")
        with self.assertRaises(ValueError) as bad:
            self.conn.fem_walk_upload_record(dict(body, content=body["content"].replace(",0.0\n", ",NaN\n", 1)))
        result = self.conn.fem_walk_upload_record(body)
        self.assertTrue(result["record"]["hidden"])
        self.assertTrue(result["status"]["records"][0]["hidden"])
        history = (run_dir / "site/walking/history.jsonl").read_text(encoding="utf-8")
        output = json.dumps([result, self.conn.fem_walk_status(TASK_ID),
                             self.conn.fem_rlog_get(TASK_ID), str(bad.exception)]) + history
        for private in ("PrivateChannel", '"sampleRateHz"', '"channels"', '"rowCount"', '"durationS"', '"fp_hz"'):
            self.assertNotIn(private, output)
        for record in (result["record"], result["status"]["records"][0]):
            self.assertNotIn("units", record)
            self.assertEqual(record["fileName"], "walk_blind.csv")

    # ---- F83: Research Log ----

    def test_research_log_default_off_toggle_redaction_and_delete(self):
        _, run_dir = make_task(self.conn, self.tmp, accepted=True)
        audit_marker = run_dir / "site" / "stopc" / "decisions.jsonl"
        audit_before = audit_marker.read_text(encoding="utf-8")

        # Default is OFF -> append does nothing
        st0 = self.conn.fem_rlog_get(TASK_ID)
        self.assertFalse(st0["enabled"])
        self.assertEqual(st0["totalCount"], 0)
        wrote = self.conn.fem_rlog_append(run_dir, "advice", "propose", "Should not be logged")
        self.assertFalse(wrote)
        self.assertEqual(self.conn.fem_rlog_get(TASK_ID)["totalCount"], 0)

        # Turn ON explicitly
        cfg = self.conn.fem_rlog_set_config({"task": TASK_ID, "enabled": True})
        self.assertTrue(cfg["enabled"])
        self.assertTrue(self.conn.fem_rlog_append(
            run_dir, "answer", "stop_c_note",
            "Engineer reviewed GoldenWhisperFootbridge in SecretRiverProject file bridge_deck_2026.inp at /Users/alice/private/model.inp",
            outcome="ok",
            meta={"project": "SecretRiverProject", "bridgeName": "GoldenWhisperFootbridge", "fileName": "bridge_deck_2026.inp"},
        ))
        self.assertTrue(self.conn.fem_rlog_append(
            run_dir, "change", "update_E", "Changed modulus after checking report_01.pdf", outcome="ok"
        ))
        st1 = self.conn.fem_rlog_get(TASK_ID)
        self.assertEqual(st1["totalCount"], 2)

        # Export REDACTED -> none of the original sensitive strings may appear anywhere!
        redacted = self.conn.fem_rlog_export({"task": TASK_ID, "redact": True})
        self.assertTrue(redacted["redacted"])
        red_str = json.dumps(redacted, ensure_ascii=False)
        for secret in [
            TASK_ID,
            "run-001",
            "SecretRiverProject",
            "GoldenWhisperFootbridge",
            "bridge_deck_2026.inp",
            "report_01.pdf",
            "/Users/alice/private/model.inp",
            "Engineer reviewed",
            "Changed modulus",
        ]:
            self.assertNotIn(secret, red_str, f"Sensitive value leaked in redacted export: {secret}")

        # Stability: exporting twice produces the SAME pseudonyms
        redacted2 = self.conn.fem_rlog_export({"task": TASK_ID, "redact": True})
        self.assertEqual(redacted["taskCode"], redacted2["taskCode"])
        self.assertEqual(redacted["runCode"], redacted2["runCode"])
        self.assertEqual(redacted["events"][0]["summary"], redacted2["events"][0]["summary"])

        # Delete research log -> engineering audit untouched!
        del_res = self.conn.fem_rlog_delete({"task": TASK_ID, "confirm": True})
        self.assertTrue(del_res["ok"])
        self.assertEqual(del_res["deletedEvents"], 2)
        self.assertFalse(del_res["auditAffected"])
        self.assertEqual(self.conn.fem_rlog_get(TASK_ID)["totalCount"], 0)
        self.assertEqual(audit_marker.read_text(encoding="utf-8"), audit_before)

        # Turn OFF again
        cfg_off = self.conn.fem_rlog_set_config({"task": TASK_ID, "enabled": False})
        self.assertFalse(cfg_off["enabled"])


if __name__ == "__main__":
    unittest.main()
