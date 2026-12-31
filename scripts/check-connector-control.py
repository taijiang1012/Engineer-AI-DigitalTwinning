"""Tests for M1-A connector routes:
- POST /fem/tasks/start (scope, sources_complete, code_system)
- POST /fem/tasks/declare (proxy to plugin POST /api/declare + declaration state in progress)
- POST /fem/tasks/control (proxy to plugin POST /api/control)
- GET  /fem/tasks/runs (read workspace/fem-workspace.json and runs/)
- GET  /fem/tasks/progress?name=...&run=... (read-only historical run view)

Uses a temporary HOME/tasks directory and ephemeral loopback ports; never touches
~/SmartBridge-FEM or ports 4278/8790.
"""

import hashlib
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
import smartbridge_connector as connector

ORIGIN = connector.ORIGIN
SECRET = "ef" * 32
TASK_ID = "sb-fem-112233445566"
SYMLINK_TASK_ID = "sb-fem-bbbbbbbbbbbb"
MISSING_TASK_ID = "sb-fem-998877665544"
RUN_ACTIVE = "run-20261229-active"
RUN_OLD = "run-20261220-old"


class FakePluginState:
    def __init__(self):
        self.started_bodies = []
        self.declares = []
        self.controls = []
        self.runs = {
            RUN_ACTIVE: {"run_id": RUN_ACTIVE, "stage": 2, "state": "running", "no_more_sources": None, "code_system": None},
            RUN_OLD: {"run_id": RUN_OLD, "stage": 6, "state": "completed", "no_more_sources": True, "code_system": "CN"},
        }
        self.busy = False


def make_fake_plugin(state_obj: FakePluginState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _json(self, code, data):
            raw = json.dumps(data).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            path, _, query = self.path.partition("?")
            if path == "/api/state":
                rid = RUN_ACTIVE
                if query.startswith("run="):
                    rid = query.split("=", 1)[1]
                run = state_obj.runs.get(rid)
                if not run:
                    return self._json(404, {"error": "unknown run"})
                return self._json(200, run)
            if path == "/api/progress":
                return self._json(200, {"steps": [{"id": "inputs", "status": "done", "files": ["drawing.pdf"]},
                                                  {"id": "read", "status": "todo", "running": True, "read": 1, "unread": 3}]})
            if path == "/api/host":
                return self._json(200, {"busy": state_obj.busy, "turn": 1, "elapsed_s": 12})
            if path.startswith("/runs/") and path.endswith("/ledger/evidence.json"):
                rid = path.split("/")[2]
                run = state_obj.runs.get(rid) or state_obj.runs[RUN_ACTIVE]
                return self._json(200, {
                    "project": {
                        "no_more_sources": run["no_more_sources"],
                        "code_system": run["code_system"],
                    },
                    "questions": [],
                })
            self._json(404, {"error": "not found"})

        def do_POST(self):
            size = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(size) or b"{}")
            if self.path == "/api/start":
                state_obj.started_bodies.append(body)
                return self._json(200, {"ok": True, "message": "started " + str(body.get("scope"))})
            if self.path == "/api/declare":
                state_obj.declares.append(body)
                rid = body.get("run") or RUN_ACTIVE
                run = state_obj.runs.get(rid)
                if not run:
                    return self._json(404, {"error": "unknown run"})
                changed = {}
                if "no_more_sources" in body:
                    run["no_more_sources"] = bool(body["no_more_sources"])
                    changed["no_more_sources"] = run["no_more_sources"]
                if "code_system" in body:
                    cs = body["code_system"] or None
                    run["code_system"] = cs
                    changed["code_system"] = cs
                return self._json(200, {"ok": True, "changed": changed})
            if self.path == "/api/control":
                state_obj.controls.append(body)
                rid = body.get("run") or RUN_ACTIVE
                run = state_obj.runs.get(rid)
                if not run:
                    return self._json(404, {"error": "unknown run"})
                act = body.get("action")
                if act == "pause":
                    run["state"] = "pause_requested"
                elif act == "resume":
                    run["state"] = "running"
                elif act == "stop":
                    run["state"] = "stopped"
                else:
                    return self._json(400, {"error": "bad action"})
                return self._json(200, {"ok": True, "message": act + " ok", "state": dict(run)})
            self._json(404, {"error": "not found"})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class ConnectorControlTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        cls.assistant_dir = root / "assistant"
        cls.assistant_dir.mkdir(mode=0o700)
        (cls.assistant_dir / "browser.sha256").write_text(
            hashlib.sha256(SECRET.encode()).hexdigest(), encoding="ascii"
        )
        cls.tasks_root = root / "tasks"
        cls.tasks_root.mkdir()
        cls.outside = root / "outside"
        cls.outside.mkdir()

        task_dir = cls.tasks_root / TASK_ID
        (task_dir / "inputs").mkdir(parents=True)
        (task_dir / "inputs" / "drawing.pdf").write_bytes(b"%PDF-1.7\n%%EOF\n")
        ws = task_dir / "workspace"
        ws.mkdir()
        (ws / "fem-workspace.json").write_text(json.dumps({"active_run": RUN_ACTIVE}), encoding="utf-8")

        for rid, st, stage, created in (
            (RUN_ACTIVE, "running", 2, "2026-12-29T10:00:00Z"),
            (RUN_OLD, "completed", 6, "2026-12-20T09:00:00Z"),
        ):
            rdir = ws / "runs" / rid
            (rdir / ".fem").mkdir(parents=True)
            (rdir / ".fem" / "state.json").write_text(
                json.dumps({"state": st, "stage": stage, "created": created}), encoding="utf-8"
            )
            (rdir / "ledger").mkdir(parents=True)
            (rdir / "ledger" / "evidence.json").write_text(json.dumps({"questions": []}), encoding="utf-8")

        # Symlink run directory pointing outside runs/
        os.symlink(cls.outside, ws / "runs" / "run-escape")
        # Symlink task directory pointing outside tasks_root
        os.symlink(cls.outside, cls.tasks_root / SYMLINK_TASK_ID)

        cls.plugin_state = FakePluginState()
        cls.plugin_server = make_fake_plugin(cls.plugin_state)
        cls.plugin_port = cls.plugin_server.server_address[1]

        cls.patches = [
            patch.object(connector, "ASSISTANT", True),
            patch.object(connector, "ASSISTANT_DIR", cls.assistant_dir),
            patch.object(connector, "FEM_TASKS", cls.tasks_root),
            patch.object(connector, "fem_task_port", lambda name, create=False: cls.plugin_port),
        ]
        for p in cls.patches:
            p.start()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), connector.Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.plugin_server.shutdown()
        cls.plugin_server.server_close()
        for p in cls.patches:
            p.stop()
        cls.tmp.cleanup()

    def call(self, method, path, body=None, auth=True, origin=ORIGIN, host="127.0.0.1:8789"):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=15)
        headers = {}
        if host is not None:
            headers["Host"] = host
        if origin is not None:
            headers["Origin"] = origin
        if auth:
            headers["Authorization"] = "Bearer " + SECRET
        payload = None
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        conn.close()
        try:
            data = json.loads(raw)
        except ValueError:
            data = raw
        return resp.status, data

    def test_auth_and_origin_required(self):
        for method, path, body in (
            ("GET", f"/fem/tasks/runs?name={TASK_ID}", None),
            ("POST", "/fem/tasks/declare", {"name": TASK_ID, "no_more_sources": True}),
            ("POST", "/fem/tasks/control", {"name": TASK_ID, "action": "pause"}),
        ):
            self.assertEqual(self.call(method, path, body, auth=False)[0], 403)
            self.assertEqual(self.call(method, path, body, origin="https://evil.example")[0], 403)
            self.assertEqual(self.call("OPTIONS", path, auth=False)[0], 204)

    def test_task_validation_and_symlink_rejection(self):
        for bad in ("../etc", "/abs/path", "UIUC_1", "sb-fem-short", "sb-fem-GGGGGGGGGGGG"):
            self.assertEqual(self.call("GET", f"/fem/tasks/runs?name={bad}")[0], 400)
            self.assertEqual(self.call("POST", "/fem/tasks/declare", {"name": bad, "no_more_sources": True})[0], 400)
            self.assertEqual(self.call("POST", "/fem/tasks/control", {"name": bad, "action": "pause"})[0], 400)

        self.assertEqual(self.call("GET", f"/fem/tasks/runs?name={SYMLINK_TASK_ID}")[0], 403)
        self.assertEqual(self.call("POST", "/fem/tasks/declare", {"name": SYMLINK_TASK_ID, "no_more_sources": True})[0], 403)
        self.assertEqual(self.call("POST", "/fem/tasks/control", {"name": SYMLINK_TASK_ID, "action": "pause"})[0], 403)
        self.assertEqual(self.call("GET", f"/fem/tasks/runs?name={MISSING_TASK_ID}")[0], 404)

    def test_t01_start_parameters_forwarded_without_hardcoding(self):
        # Model-only with undecided sources_complete and code_system
        status, res = self.call("POST", "/fem/tasks/start", {
            "name": TASK_ID, "lang": "zh", "scope": "model", "purpose": "model",
            "text": "Bridge", "files": {"drawing.pdf": "drawing"},
        })
        self.assertEqual(status, 200, res)
        sent = self.plugin_state.started_bodies[-1]
        self.assertEqual(sent["scope"], "model")
        self.assertNotIn("sources_complete", sent)
        self.assertNotIn("code_system", sent)

        # Full scope with explicit sources_complete=False and code_system=US+CN
        status, res = self.call("POST", "/fem/tasks/start", {
            "name": TASK_ID, "lang": "en", "scope": "full", "purpose": "calibrate",
            "text": "Bridge", "files": {"drawing.pdf": "drawing"},
            "sources_complete": False, "code_system": "US+CN",
        })
        self.assertEqual(status, 200, res)
        sent = self.plugin_state.started_bodies[-1]
        self.assertEqual(sent["scope"], "full")
        self.assertIs(sent["sources_complete"], False)
        self.assertEqual(sent["code_system"], "US+CN")

        # Existing-model calibrate scope is rejected (coming soon)
        status, _ = self.call("POST", "/fem/tasks/start", {
            "name": TASK_ID, "lang": "en", "scope": "calibrate", "purpose": "calibrate",
            "text": "Bridge", "files": {"drawing.pdf": "drawing"},
        })
        self.assertEqual(status, 400)

    def test_declare_and_progress_reflection(self):
        status, res = self.call("POST", "/fem/tasks/declare", {
            "name": TASK_ID, "run": RUN_ACTIVE, "no_more_sources": True, "code_system": "US+CN",
        })
        self.assertEqual(status, 200, res)
        self.assertTrue(res["ok"])
        self.assertEqual(res["changed"], {"no_more_sources": True, "code_system": "US+CN"})

        status, snap = self.call("GET", f"/fem/tasks/progress?name={TASK_ID}")
        self.assertEqual(status, 200, snap)
        self.assertEqual(snap["declaration"], {"noMoreSources": True, "codeSystem": "US+CN"})

        # Bad code system rejected
        self.assertEqual(self.call("POST", "/fem/tasks/declare", {"name": TASK_ID, "code_system": "JP"})[0], 400)

    def test_control_pause_resume_stop(self):
        status, res = self.call("POST", "/fem/tasks/control", {
            "name": TASK_ID, "run": RUN_ACTIVE, "action": "pause", "reason": "check drawing",
        })
        self.assertEqual(status, 200, res)
        self.assertTrue(res["ok"])
        self.assertEqual(res["runState"], "pause_requested")

        # Simulate safe-point reached
        self.plugin_state.runs[RUN_ACTIVE]["state"] = "paused"
        status, snap = self.call("GET", f"/fem/tasks/progress?name={TASK_ID}")
        self.assertEqual(status, 200)
        self.assertEqual(snap["state"], "paused")

        # Resume
        status, res = self.call("POST", "/fem/tasks/control", {
            "name": TASK_ID, "run": RUN_ACTIVE, "action": "resume",
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res["runState"], "running")

        # Stop
        status, res = self.call("POST", "/fem/tasks/control", {
            "name": TASK_ID, "run": RUN_ACTIVE, "action": "stop", "reason": "done for today",
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res["runState"], "stopped")
        # Restore for other tests
        self.plugin_state.runs[RUN_ACTIVE]["state"] = "running"

        # Invalid action rejected
        self.assertEqual(self.call("POST", "/fem/tasks/control", {"name": TASK_ID, "action": "kill"})[0], 400)

    def test_runs_list_and_historical_progress(self):
        status, res = self.call("GET", f"/fem/tasks/runs?name={TASK_ID}")
        self.assertEqual(status, 200, res)
        self.assertEqual(res["activeRun"], RUN_ACTIVE)
        ids = [r["runId"] for r in res["runs"]]
        self.assertEqual(ids, [RUN_ACTIVE, RUN_OLD])  # active first, symlink run-escape excluded
        self.assertTrue(res["runs"][0]["active"])
        self.assertFalse(res["runs"][1]["active"])
        self.assertEqual(res["runs"][1]["state"], "completed")

        # Read-only historical run snapshot
        status, snap = self.call("GET", f"/fem/tasks/progress?name={TASK_ID}&run={RUN_OLD}")
        self.assertEqual(status, 200, snap)
        self.assertEqual(snap["runId"], RUN_OLD)
        self.assertEqual(snap["state"], "completed")
        self.assertEqual(snap["declaration"], {"noMoreSources": True, "codeSystem": "CN"})


if __name__ == "__main__":
    unittest.main()
