"""F83 and F37 integration tests. All engineering records and host responses are simulated."""
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "public" / "abaqus"))
import smartbridge_connector as connector


def fixture(name):
    spec = importlib.util.spec_from_file_location(name, HERE / ("check-connector-%s.py" % name))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def log_actions(mod, body):
    return [e["action"] for e in mod.fem_rlog_export(dict(body, redact=False))["events"]]


class ResearchLog(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.task = "sb-fem-1234567890ab"
        self.folder = self.root / self.task
        self.run = self.folder / "workspace" / "runs" / "run-private"
        for folder in (self.folder / "inputs", self.run / "ledger", self.run / "work"):
            folder.mkdir(parents=True)
        (self.folder / connector.FEM_TASK_META).write_text(json.dumps({"title": "B321"}), encoding="utf-8")
        (self.run.parents[1] / "fem-workspace.json").write_text(json.dumps({"active_run": self.run.name}), encoding="utf-8")
        (self.run / "ledger" / "evidence.json").write_text(json.dumps({"project": {"name": "M70"}}), encoding="utf-8")
        tasks = patch.object(connector, "FEM_TASKS", self.root)
        tasks.start()
        self.addCleanup(tasks.stop)
        self.body = {"task": self.task, "run": self.run.name, "projectName": "B322"}
        self.directory = self.run / "site" / "research-log"

    def test_consent_and_whole_export_redaction(self):
        append = connector.fem_rlog_append
        self.assertFalse(append(self.run, "operation", "predict", "Disabled"))
        self.assertEqual(connector.fem_rlog_export(self.body)["count"], 0)
        self.assertFalse((self.run / "site").exists())
        connector.fem_rlog_set_config(dict(self.body, enabled=True))
        path = self.directory / "salt.txt"
        salt = path.read_text(encoding="ascii").strip()
        self.assertRegex(salt, "^[a-f0-9]{32}$")
        if os.name != "nt":
            self.assertEqual(path.stat().st_mode & 0o077, 0)
        private = [self.task, self.run.name, "B321", "B322", "M70", "富勒路桥图纸.pdf", "富勒路桥",
                   "/Users/private/实测.csv", r"C:\内部\file.csv", "未公开的自由文字", "personalnote", "secret_key"]
        self.assertTrue(append(self.run, "answer", "personalnote", " ".join(private), outcome="personalnote",
                               meta={"componentIds": ["M10-12", "B321", "B322", "M70"], "bridgeName": "富勒路桥",
                                     "fileName": private[5], "path": private[7], "secret_key": [private[8], private[9]]},
                               refs={private[5]: {"title": "B321", "action": "personalnote", "free": "personalnote"}}))
        exported = connector.fem_rlog_export(self.body)
        full_json = json.dumps(exported, ensure_ascii=False)
        for token in private + [salt]:
            self.assertNotIn(token, full_json)
        self.assertIn("M10-12", full_json)
        self.assertIn("富勒路桥图纸.pdf", json.dumps(connector.fem_rlog_export(dict(self.body, redact=False)), ensure_ascii=False))
        self.assertEqual(exported["events"], connector.fem_rlog_export(self.body)["events"])
        connector.fem_rlog_set_config(dict(self.body, enabled=False))
        snapshot = {p: (p.stat().st_mtime_ns, p.read_bytes()) for p in self.directory.iterdir()}
        self.assertFalse(append(self.run, "operation", "predict", "Off again"))
        self.assertEqual(exported["events"], connector.fem_rlog_export(self.body)["events"])
        self.assertEqual(snapshot, {p: (p.stat().st_mtime_ns, p.read_bytes()) for p in self.directory.iterdir()})
        connector.fem_rlog_delete(dict(self.body, confirm=True))
        self.assertFalse(path.exists())
        connector.fem_rlog_set_config(dict(self.body, enabled=True))
        self.assertNotEqual(path.read_text(encoding="ascii").strip(), salt)
        self.assertNotEqual(exported["taskCode"], connector.fem_rlog_export(self.body)["taskCode"])

    def test_simultaneous_events_and_symlink_rejection(self):
        connector.fem_rlog_set_config(dict(self.body, enabled=True))
        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertTrue(all(pool.map(lambda i: connector.fem_rlog_append(
                self.run, "answer", "review_answer", "simulated", meta={"questionId": "Q%d" % i}), range(30))))
        self.assertEqual(connector.fem_rlog_get(self.task, limit=2)["totalCount"], 30)
        self.assertEqual(connector.fem_rlog_export(self.body)["count"], 30)
        self.assertFalse(connector.fem_rlog_append(self.run, "answer", "test", "bad", meta={"x": float("inf")}))
        events = self.directory / "events.jsonl"
        saved = self.root / "external"
        events.rename(saved)
        events.symlink_to(saved)
        self.assertFalse(connector.fem_rlog_append(self.run, "answer", "test", "bad"))
        with self.assertRaises(PermissionError):
            connector.fem_rlog_export(self.body)
        self.assertEqual(len(saved.read_text(encoding="utf-8").splitlines()), 30)

    def test_each_confirmed_answer_and_submit(self):
        connector.fem_rlog_set_config(dict(self.body, enabled=True))
        state = {"atReview": True, "busy": False, "stage": 1, "runId": self.run.name,
                 "questions": [{"id": "Q1", "options": []}, {"id": "Q2", "options": []}]}
        payload = {"name": self.task, "runId": self.run.name, "answers": {"Q1": {"text": "private"}, "Q2": {"text": "private"}}}
        with patch.object(connector, "fem_snapshot", return_value=state), patch.object(connector, "fem_save_stopa_snapshot"):
            with patch.object(connector, "fem_request", side_effect=[{"ok": True}, {"ok": False}]):
                with self.assertRaises(ValueError):
                    connector.fem_review(payload)
            self.assertEqual(log_actions(connector, self.body), ["review_answer"])
            with patch.object(connector, "fem_request", return_value={"ok": True}):
                connector.fem_review(payload)
        self.assertEqual(log_actions(connector, self.body), ["review_answer"] * 3 + ["review_submit"])
        events = connector.fem_rlog_get(self.task)["events"]
        self.assertEqual(events[1]["meta"]["questionId"], "Q2")
        self.assertNotIn("private", json.dumps(events))

    def test_plugin_direction_rows(self):
        plugin_dir = connector.fem_plugin()
        if not plugin_dir or not (Path(plugin_dir) / "tools" / "directions.py").is_file():
            self.skipTest("跳过，未找到 directions.py")
        d = self.run / "results" / "initial"
        d.mkdir(parents=True)
        (d / "schemes.json").write_text(json.dumps({"instances": [
            {"id": "PT3", "direction": "high", "modes": ["V1"], "steps": [{"id": "PT3.1", "test": "check", "text": "Check"}]}
        ]}), encoding="utf-8")
        (d / "diagnosis.json").write_text(json.dumps({"checks": [{"id": "C7", "components": ["M10"]}],
            "modes": [{"label": "V1", "role": "calibration", "paired": True, "err_pct": 6.5}]}), encoding="utf-8")
        (self.run / "work" / "directions_ai.json").write_text(json.dumps([
            {"title": "Beam", "component": "M10", "why": "Simulated rationale", "expects": "V1 up", "cell": "M10.stiffness", "cost": 3}
        ]), encoding="utf-8")
        subprocess.run([sys.executable, "-B", str(Path(plugin_dir) / "tools" / "directions.py"),
                        "build", "--folder", "results/initial"], cwd=self.run, check=True, capture_output=True,
                       env=dict(os.environ, FEM_RUN_DIR=str(self.run)), timeout=30)
        by_id = {r["id"]: r for r in connector._fem_refs_load_directions(self.run)["rows"]}
        self.assertEqual(by_id["PT3.1"]["origins"], ["pattern"])
        self.assertEqual(by_id["PT3.1"]["solves"], 0)
        self.assertIn("+6.5%", by_id["PT3.1"]["expects"])
        self.assertEqual(by_id["FW.1"]["origins"], ["ai", "property"])
        self.assertEqual(by_id["FW.1"]["solves"], 3)
        self.assertEqual(by_id["FW.1"]["expects"], "V1 up")
        self.assertEqual(by_id["FW.1"]["why"], "Simulated rationale")

    def test_no_origin_guesses(self):
        bucket = connector._fem_refs_source_bucket
        self.assertEqual(bucket({"id": "LIT.7", "origin": "ai", "source": "pattern", "recommended_by": "ai"}), ["unknown"])
        self.assertEqual(bucket({"sources": [], "basis": {"precedents": [{"other_system": True}]}}), ["unknown"])
        self.assertEqual(bucket({"sources": ["other"], "cells": [None, ""]}), ["unknown"])
        self.assertEqual(bucket({"sources": ["ai", "literature", "ai"], "cells": ["M10.mass"]}), ["ai", "literature", "property"])


class OperationHooks(unittest.TestCase):
    """Use the other suites' isolated fixtures; no real project is modified."""

    def prepared(self, test_class):
        env = test_class()
        env.setUp()
        self.addCleanup(env.tearDown)
        return env

    def test_rounds_freeze_rejection_and_return_to_baseline(self):
        f = fixture("rounds")
        env = self.prepared(f.ConnectorRoundsTest)
        c = f.connector
        body = {"task": f.TASK_ID, "run": f.RUN_ID}
        c.fem_rlog_set_config(dict(body, enabled=True))
        env._setup_ready()
        env._register("materials.C40.E", 2.0e10, 4.0e10)
        def propose(value):
            status, raw, _ = env._propose([{"path": "materials.C40.E", "new": value}])
            self.assertEqual(status, 200, raw)
            return json.loads(raw)["proposal"]["proposal_id"]
        pid = propose(3.1e10)
        c.fem_cal_decide_proposal(dict(body, action="reject", reason="Simulated", proposalId=pid))
        with self.assertRaises(c.FemResultMismatch):
            c.fem_cal_decide_proposal(dict(body, action="approve", proposalId=pid))
        for value in (3.2e10, 3.3e10):
            pid = propose(value)
            request = dict(body, action="approve", proposalId=pid, idempotencyKey=pid)
            self.assertFalse(c.fem_cal_decide_proposal(request)["duplicate"])
            self.assertTrue(c.fem_cal_decide_proposal(request)["duplicate"])
        c.fem_cal_reconfirm_round(dict(body, round="R002"))
        self.assertEqual(log_actions(c, body), [
            "stopa_decision", "stopb_decision", "calibration_proposal", "proposal_reject",
            "calibration_proposal", "proposal_approve", "round_create", "calibration_proposal",
            "proposal_approve", "round_revert", "round_create", "round_reconfirm"])
        event = next(x for x in c.fem_rlog_get(f.TASK_ID, f.RUN_ID)["events"] if x["kind"] == "revert")
        self.assertEqual(event["meta"]["baseId"], "baseline")
        self.assertEqual(event["meta"]["previousRoundId"], "R001")

    def test_stopc_failed_log_and_superseding_decision(self):
        f = fixture("stopc")
        env = self.prepared(f.StopCTest)
        c = f.connector
        body = {"task": env.task, "run": env.run_id}
        c.fem_rlog_set_config(dict(body, enabled=True))
        env.fail_note = True
        with self.assertRaises(c.FemHostError):
            env._decide()
        env.fail_note = False
        env._decide(action="repair", reason="Simulated")
        env._decide(idempotencyKey="accept-once")
        self.assertTrue(env._decide(idempotencyKey="accept-once")["duplicate"])
        with patch.object(c, "_fem_ext_write_bytes_atomic", side_effect=OSError("simulated log failure")):
            self.assertTrue(env._decide(action="need_info", reason="More data needed")["ok"])
        self.assertEqual([e["meta"]["action"] for e in c.fem_rlog_get(env.task)["events"]], ["accept", "repair"])

    def test_component_decision_and_question(self):
        cls = fixture("component").TestConnectorComponent
        cls.setUpClass()
        self.addCleanup(cls.tearDownClass)
        env = cls()
        body = {"task": env.task_id, "run": env.run_id}
        env.mod.fem_rlog_set_config(dict(body, enabled=True))
        prev = env._preview(["3007"], "area", "percent", 5)
        env._decide(prev, "reject", "once")
        with self.assertRaises(env.mod.FemResultMismatch):
            env._decide(prev, "apply", "twice")
        apply = env._preview(["3007"], "area", "percent", 6)
        env._decide(apply, "apply", "next")
        env._decide(apply, "apply", "next")
        env.mod.fem_ask_component_question(dict(body, componentId="M10", question="这个构件的材料是什么？"))
        self.assertEqual(log_actions(env.mod, body), ["component_change_reject", "component_change_apply", "component_ask"])
        events = env.mod.fem_rlog_get(env.task_id, env.run_id)["events"]
        for event in events[1:]:
            self.assertEqual(event["meta"]["componentIds"], ["3007"])

    def test_batch_decisions_and_result(self):
        f = fixture("batch")
        env = self.prepared(f.BatchConnectorTest)
        body = {"task": f.TASK_ID, "run": f.RUN_ID}
        c = f.connector
        c.fem_rlog_set_config(dict(body, enabled=True))
        rejected = env._design(["materials.C40.E"])
        c.fem_cal_decide_batch(dict(body, batchId=rejected["batch_id"], action="reject", reason="test"))
        batch = env._design(["materials.C40.rho"])
        c.fem_cal_decide_batch(dict(body, batchId=batch["batch_id"], action="approve"))
        data = f.make_result_zip(batch["samples"][0]["model_sha256"], f.BASE_FREQS)
        self.assertEqual(env._upload(batch, data)[0], 200)
        self.assertEqual(env._upload(batch, data)[0], 200)
        self.assertEqual(log_actions(c, body), ["batch_create", "batch_reject", "batch_create", "batch_approve", "batch_results"])

    def test_branch_switch_respects_per_run_consent(self):
        f = fixture("versions")
        if not (f.PLUGIN_DIR / "tools" / "flow.py").is_file():
            self.skipTest("跳过，未找到 flow.py")
        env = self.prepared(f.TestVersionsAndBranching)
        c = f.connector
        body = {"task": env.task_id, "run": env.run_id}
        c.fem_rlog_set_config(dict(body, enabled=True))
        with patch.dict(os.environ, PYTHONDONTWRITEBYTECODE="1", FEM_RUN_DIR=""):
            req = dict(body, checkpoint="CP01", label="simulated", idempotencyKey="branch-once")
            branch = c.fem_branch_from_checkpoint(req)
            self.assertTrue(c.fem_branch_from_checkpoint(req)["duplicate"])
            new_run = branch["newRunId"]
            c.fem_switch_active_run(dict(body, run=new_run, confirmed=True))
        self.assertEqual(log_actions(c, body), ["branch_create", "run_switch"])
        self.assertEqual(c.fem_rlog_get(env.task_id, new_run)["totalCount"], 0)


if __name__ == "__main__":
    unittest.main()
