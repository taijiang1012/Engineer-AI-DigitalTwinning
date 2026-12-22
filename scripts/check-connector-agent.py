"""Connector checks for the one-click setup: info, agent self-tests and local Claude steps.
Fake `claude` and `codex` programs stand in for the real CLIs; nothing leaves this machine."""

import hashlib
import http.client
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
sys.path.insert(0, str(ROOT / "scripts" / "local-assistant"))
import smartbridge_connector as connector

FAKE_CLAUDE = r'''#!/usr/bin/env python3
import json, re, sys
args = sys.argv[1:]
if args == ["--version"]:
    print("9.9.9 (Claude Code)"); sys.exit(0)
assert "--safe-mode" in args and args[args.index("--tools") + 1] == "" and "--strict-mcp-config" in args, args
schema = json.loads(args[args.index("--json-schema") + 1])
data = sys.stdin.read()
if "FAIL" in data:
    print(json.dumps({"type": "result", "subtype": "error_during_execution", "is_error": True, "result": "quota reached"})); sys.exit(1)
if "--input-format" in args:
    message = json.loads(data.strip())["message"]
    docs = sum(1 for b in message["content"] if b["type"] == "document")
    out = {"message": "read %d document(s)" % docs, "calls": [{"name": "set_stage", "input": {"stage": "read", "message": "x"}}]}
    print(json.dumps({"type": "system", "subtype": "init"}))
    print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "structured_output": out}))
else:
    token = re.search(r"SB-[0-9a-f]{8}", data).group(0)
    print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "structured_output": {"token": token}}))
'''

FAKE_CODEX = r'''#!/usr/bin/env python3
import re, sys
args = sys.argv[1:]
if args == ["--version"]:
    print("codex-cli 9.9.9"); sys.exit(0)
assert args[0] == "exec" and "--sandbox" in args and args[args.index("--sandbox") + 1] == "read-only", args
open(args[args.index("-o") + 1], "w").write(re.search(r"SB-[0-9a-f]{8}", args[-1]).group(0) + "\n")
'''

ORIGIN = connector.ORIGIN
SECRET = "ab" * 32


class ConnectorAgentTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        cls.programs = {}
        for name, body in (("claude", FAKE_CLAUDE), ("codex", FAKE_CODEX)):
            path = root / name
            path.write_text(body.replace("#!/usr/bin/env python3", "#!" + sys.executable))
            path.chmod(path.stat().st_mode | stat.S_IEXEC)
            cls.programs[name] = str(path)
        (root / "browser.sha256").write_text(hashlib.sha256(SECRET.encode()).hexdigest(), encoding="ascii")
        cls.patches = [
            patch.object(connector, "ASSISTANT", True),
            patch.object(connector, "ASSISTANT_DIR", root),
            patch.object(connector, "agent_program", lambda name: cls.programs.get(name)),
            patch.object(connector, "agent_status", lambda name: "ready"),
        ]
        for p in cls.patches:
            p.start()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), connector.Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        for p in cls.patches:
            p.stop()
        cls.tmp.cleanup()

    def call(self, method, path, body=None, auth=True):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=60)
        headers = {"Host": "127.0.0.1:8789", "Origin": ORIGIN}
        if auth:
            headers["Authorization"] = "Bearer " + SECRET
        payload = None if body is None else json.dumps(body).encode()
        if payload is not None:
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=payload, headers=headers)
        response = conn.getresponse()
        raw = response.read()
        conn.close()
        return response.status, raw

    def test_version_unchanged_and_info_reports_build(self):
        status, raw = self.call("GET", "/assistant/version", auth=False)
        self.assertEqual((status, raw), (200, b'{"version": 1}'))
        status, raw = self.call("GET", "/assistant/info", auth=False)
        info = json.loads(raw)
        self.assertEqual(info["build"], connector.BUILD)
        self.assertIn("claude-turn", info["features"])

    def test_self_tests_round_trip_a_token(self):
        for name in ("claude", "codex"):
            status, raw = self.call("POST", "/assistant/" + name + "/selftest")
            result = json.loads(raw)
            self.assertEqual(status, 200, raw)
            self.assertTrue(result["ok"], result)
            self.assertIn("9.9.9", result["version"])

    def test_calibration_requires_pairing_and_fixed_context(self):
        for method, route in [("GET", "context"), ("POST", "advice"), ("POST", "select"), ("POST", "jobs")]:
            self.assertEqual(self.call(method, "/calibration/"+route, auth=False)[0], 403)
        self.assertEqual(self.call("POST", "/calibration/advice", {"agent":"codex","context":{"prompt":"no"}})[0],400)
        self.assertEqual(self.call("GET", "/calibration/context")[0], 200)

    def test_self_test_requires_pairing(self):
        status, _ = self.call("POST", "/assistant/claude/selftest", auth=False)
        self.assertEqual(status, 403)

    def test_missing_cli(self):
        with patch.object(connector, "agent_program", lambda name: None):
            status, raw = self.call("POST", "/assistant/claude/selftest")
        self.assertEqual(status, 404, raw)

    def turn(self, content):
        return self.call("POST", "/assistant/claude/turn", {"system": "S", "schema": {"type": "object"}, "content": content})

    def test_turn_passes_the_drawings_and_returns_structured_calls(self):
        pdf = {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "JVBERi0xLjQK"}}
        status, raw = self.turn([pdf, {"type": "text", "text": "go"}])
        self.assertEqual(status, 200, raw)
        result = json.loads(raw)["result"]
        self.assertEqual(result["message"], "read 1 document(s)")
        self.assertEqual(result["calls"][0]["name"], "set_stage")

    def test_turn_rejects_other_content(self):
        pdf = {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "JVBERi0xLjQK"}}
        for content in ([{"type": "image", "source": {}}], [pdf, pdf], [{"type": "text", "text": "x", "cache_control": {}}],
                        [{"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "AAAA"}}]):
            status, _ = self.turn(content)
            self.assertEqual(status, 400, content)

    def test_agent_failure_is_reported(self):
        status, raw = self.turn([{"type": "text", "text": "FAIL"}])
        self.assertEqual(status, 502)
        self.assertIn("quota reached", json.loads(raw)["error"])

    def test_fem_plugin_tasks_and_dashboard(self):
        plugin = os.environ.get("FEM_TEST_PLUGIN", str(ROOT.parent / "engineer-ai-digitaltwinning002"))
        if not (Path(plugin) / "tools" / "host.py").is_file():
            self.skipTest("fem plugin checkout not available (set FEM_TEST_PLUGIN)")
        tasks = Path(self.tmp.name) / "tasks"
        with patch.object(connector, "FEM_TASKS", tasks), patch.object(connector, "confirm_plugin", lambda path: True), \
                patch.object(connector, "find_abaqus", lambda: None):
            status, raw = self.call("POST", "/fem/plugin", {"path": str(ROOT)})
            self.assertEqual(status, 400, raw)
            status, raw = self.call("POST", "/fem/plugin", {"path": plugin})
            self.assertEqual(status, 200, raw)
            env = json.loads(self.call("GET", "/fem/env")[1])
            self.assertEqual(Path(env["plugin"]), Path(plugin).resolve())
            self.assertTrue(env["version"])
            self.assertEqual(self.call("POST", "/fem/tasks/open", {"name": "../x"})[0], 400)
            status, raw = self.call("POST", "/fem/tasks/open", {"name": "Bridge_01"})
            self.assertEqual(status, 200, raw)
            port = json.loads(raw)["port"]
            try:
                self.assertTrue((tasks / "Bridge_01" / "inputs").is_dir())
                listed = json.loads(self.call("GET", "/fem/tasks")[1])["tasks"]
                self.assertEqual([(t["name"], t["port"]) for t in listed], [("Bridge_01", port)])
                # Opening again reuses the running dashboard.
                self.assertEqual(json.loads(self.call("POST", "/fem/tasks/open", {"name": "Bridge_01"})[1])["port"], port)

                def page(path, headers):
                    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                    conn.request("GET", path, headers={"Host": "127.0.0.1:%d" % port, **headers})
                    r = conn.getresponse()
                    r.read()
                    conn.close()
                    return r.status
                frame = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe"}
                self.assertEqual(page("/start", frame), 200)
                if "refusal" in (Path(plugin) / "tools" / "serve.py").read_text(encoding="utf-8"):
                    self.assertEqual(page("/api/host", {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "script"}), 403)
            finally:
                status, raw = self.call("POST", "/fem/tasks/stop", {"name": "Bridge_01"})
            self.assertTrue(json.loads(raw)["stopped"])
            self.assertIsNone(json.loads(self.call("GET", "/fem/tasks")[1])["tasks"][0]["port"])

    def test_installer_knows_the_bundled_build(self):
        import importlib
        install = importlib.import_module("install")
        # The installer reads the connector packaged next to it.
        with patch.object(install, "__file__", str(ROOT / "public" / "abaqus" / "install.py")):
            self.assertEqual(install.bundled_build(), connector.BUILD)


if __name__ == "__main__":
    unittest.main()
