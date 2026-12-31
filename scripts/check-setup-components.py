#!/usr/bin/env python3
"""Offline setup tests. Use only a disposable home, ephemeral loopback servers and synthetic plugins."""
import hashlib
import json
import os
import secrets
import stat
import sys
import tempfile
import threading
import time
import unittest
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
IDS = ["python", "pymupdf", "bash", "claude", "plugin"]


def serve(server):
    threading.Thread(target=server.serve_forever, args=(.02,), daemon=True).start()


def setUpModule():
    global c, setup, runtime, address
    home = tempfile.TemporaryDirectory(prefix=".setup-test-", dir=ROOT)
    unittest.addModuleCleanup(home.cleanup)
    server = ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
    address = server.server_address
    unittest.addModuleCleanup(server.server_close)
    if server.server_port in (8789, 8790):
        raise RuntimeError("Reserved port")
    env = {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "PATHEXT") if k in os.environ}
    env.update({k: home.name for k in ("HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TMPDIR", "TEMP", "TMP")})
    env.update(PATH=os.defpath, NO_PROXY="*", SMARTBRIDGE_TEST_NO_STARTUP="1",
               SMARTBRIDGE_TEST_PORT=str(server.server_port))
    isolated = patch.dict(os.environ, env, clear=True)
    isolated.start()
    unittest.addModuleCleanup(isolated.stop)
    unittest.addModuleCleanup(setattr, tempfile, "tempdir", tempfile.tempdir)
    tempfile.tempdir = home.name
    sys.path[:0] = [str(ROOT / "scripts/local-assistant"), str(ROOT / "public/abaqus")]
    import smartbridge_connector as c
    import setup_components as setup
    import setup_runtime as runtime
    if c.ADDRESS != address or Path.home() != Path(home.name):
        raise RuntimeError("Tests require an isolated home and port")
    c.ASSISTANT = True
    c.enable_setup()

    class Handler(c.Handler):
        def log_message(self, *_):
            pass

    server.RequestHandlerClass = Handler
    serve(server)
    unittest.addModuleCleanup(server.shutdown)


@unittest.skipIf(os.name == "nt", "POSIX fixture executables")
class ProbeTest(unittest.TestCase):
    def test_discovery_after_launch(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, HOME=tmp):
            root = Path(tmp) / "assistant"
            root.mkdir()
            with patch.object(c, "ASSISTANT_DIR", root):
                self.assertTrue(runtime.probe("python", c)[0])
                self.assertTrue(runtime.probe("bash", c)[0])
                self.assertFalse(runtime.probe("pymupdf", c)[0])
                python = runtime.venv_python(root)
                python.parent.mkdir(parents=True)
                python.write_text("#!/bin/sh\nexit 1\n")
                python.chmod(0o700)
                self.assertFalse(runtime.probe("pymupdf", c)[0])
                self.assertIsNone(c.agent_program("claude"))
                claude = Path(tmp) / ".local/bin/claude"
                claude.parent.mkdir(parents=True)
                claude.write_text("#!/bin/sh\nexit 1\n")
                claude.chmod(0o700)
                self.assertEqual(Path(c.agent_program("claude")), claude)
                self.assertFalse(runtime.probe("claude", c)[0])
                claude.write_text("""#!/bin/sh
if [ "$1" = "--version" ]; then
    echo '2.1.1 (Claude Code)'
else
    echo '{"loggedIn":false}'
    exit 1
fi
""")
                self.assertTrue(runtime.probe("claude", c)[0])
                self.assertEqual(c.agent_status("claude"), "signedOut")
                self.assertIn(str(claude.parent), c.agent_env()["PATH"].split(os.pathsep))


class SetupTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.root = c.ASSISTANT_DIR = self.home / "assistant"
        self.root.mkdir()
        self.state = self.root / "setup-state.json"
        self.source = setup.SOURCE = self.home / "plugin-source.json"
        self.key = secrets.token_hex(32)
        (self.root / "browser.sha256").write_text(hashlib.sha256(self.key.encode()).hexdigest())
        self.ready = {"python", "bash"}
        self.probe = self.mock(runtime, "probe")
        self.probe.side_effect = lambda name, _: ("1.0" if name in self.ready else None, None)
        self.install = self.mock(runtime, "install")
        self.install.side_effect = lambda name, _: self.ready.add(name)
        self.choose = self.mock(setup, "choose_plugin_zip")
        self.choose.return_value = None
        self.manager = c.SETUP = setup.Manager(c)

    def mock(self, module, name):
        replacement = patch.object(module, name)
        self.addCleanup(replacement.stop)
        return replacement.start()

    def call(self, method="GET", suffix="", body=None, **headers):
        request = HTTPConnection(*address, timeout=5)
        auth = {"Origin": c.ORIGIN, "Authorization": "Bearer " + self.key, "Content-Type": "application/json"}
        auth.update(headers)
        try:
            request.request(method, "/assistant/setup" + suffix, json.dumps(body) if body is not None else None,
                            {k: v for k, v in auth.items() if v is not None})
            res = request.getresponse()
            return res.status, json.loads(res.read() or b"{}")
        finally:
            request.close()

    def components(self, status):
        self.assertEqual(set(status), {"running", "components"})
        self.assertIsInstance(status["running"], bool)
        self.assertEqual([item["id"] for item in status["components"]], IDS)
        for item in status["components"]:
            self.assertEqual(set(item), {"id", "state", "version", "detail", "repairable"})
            self.assertIn(item["state"], {"ready", "installing", "missing", "failed", "needs_file"})
            if item["state"] == "needs_file":
                self.assertEqual(item["id"], "plugin")
            self.assertIsInstance(item["repairable"], bool)
            for key in ("version", "detail"):
                self.assertIsInstance(item[key], (str, type(None)))
        self.assertNotIn(str(self.home), str(status))
        self.assertNotIn(self.key, str(status))
        return {item["id"]: item for item in status["components"]}

    def plugin(self, prefix="", name="fem", version="1.0", extra=()):
        path = self.home / "sample.zip"
        with ZipFile(path, "w", ZIP_DEFLATED) as z:
            z.writestr(prefix + ".claude-plugin/plugin.json", json.dumps({"name": name, "version": version}))
            z.writestr(prefix + "tools/host.py", "# test fixture\n")
            for entry in extra:
                z.writestr(entry, "data")
        return path

    def rejected(self, path):
        with self.assertRaises(ValueError):
            setup.install_plugin_zip(c, path)
        self.assertIsNone(c.fem_plugin())
        self.assertFalse((self.root / "fem.json").exists())
        self.assertFalse((self.root / "plugin/1.0").exists())

    def test_bad_zips(self):
        link = ZipInfo("symlink")
        link.create_system, link.external_attr = 3, (stat.S_IFLNK | 0o777) << 16
        outside = self.home / "outside"
        entries = ["a/../escape", r"..\escape", str(outside), link]
        if os.name != "nt":
            entries.append("C:/escape")
        for entry in entries:
            with self.subTest(entry=entry):
                self.rejected(self.plugin(extra=[entry]))
                self.assertFalse(outside.exists())
        self.rejected(self.plugin(name="wrong"))
        self.rejected(self.plugin(version="../escape"))
        self.rejected(self.plugin(prefix="too/deep/"))
        path = self.home / "incomplete.zip"
        with ZipFile(path, "w") as z:
            z.writestr(".claude-plugin/plugin.json", '{"name": "fem", "version": "1.0"}')
        self.rejected(path)
        self.rejected(self.plugin(extra=(str(i) for i in range(5000))))
        path = self.plugin()
        with ZipFile(path, "a", ZIP_DEFLATED) as z:
            chunk = bytes(1024 * 1024)
            for name in ("first", "second"):
                with z.open(name, "w") as f:
                    for _ in range(51):
                        f.write(chunk)
        self.rejected(path)

    def test_plugin_registration_rolls_back_on_error(self):
        path = self.plugin()
        with patch.object(c, "_fem_atomic_write_json", side_effect=OSError("write failed")):
            self.rejected(path)
        setup.install_plugin_zip(c, path)
        self.assertEqual(Path(c.fem_plugin()), self.root / "plugin/1.0")

    def test_source_integrity_then_idempotent_install(self):
        data = self.plugin("bundle/").read_bytes()
        hits = []

        class Source(BaseHTTPRequestHandler):
            def do_GET(self):
                hits.append(self.path)
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Source)
        self.addCleanup(server.server_close)
        self.assertNotIn(server.server_port, (8789, 8790))
        serve(server)
        self.addCleanup(server.shutdown)
        config = {"url": f"http://127.0.0.1:{server.server_port}/sample.zip", "sha256": "0" * 64, "version": "1.0"}
        self.source.write_text(json.dumps(config))
        self.manager.install_all()
        self.assertEqual(self.components(self.manager.status())["plugin"]["state"], "failed")
        self.assertIsNone(c.fem_plugin())
        self.assertTrue(hits)
        config["sha256"] = hashlib.sha256(data).hexdigest()
        self.source.write_text(json.dumps(dict(config, version="2.0")))
        self.manager.install_all()
        self.assertIsNone(c.fem_plugin())
        self.source.write_text(json.dumps(config))
        self.manager.install_all()
        self.assertEqual(self.components(self.manager.status())["plugin"]["state"], "ready")
        self.assertEqual(Path(c.fem_plugin()), self.root / "plugin/1.0")
        installed = Path(c.fem_plugin()) / "tools/host.py"
        installed.write_text("# keep changes")
        hits.clear()
        self.install.reset_mock()
        self.manager.install_all()
        self.assertFalse(hits)
        self.install.assert_not_called()
        self.assertEqual(installed.read_text(), "# keep changes")

    def test_existing_external_plugin(self):
        folder = self.home / "external"
        with ZipFile(self.plugin()) as z:
            z.extractall(folder)
        os.environ["FEM_PLUGIN"] = str(folder)
        self.addCleanup(os.environ.pop, "FEM_PLUGIN")
        self.manager.install_all()
        self.assertEqual(self.components(self.manager.status())["plugin"]["state"], "ready")
        self.assertEqual(Path(c.fem_plugin()), folder)
        self.assertFalse((self.root / "fem.json").exists())

    def test_partial_failure_and_no_source(self):
        def install(name, _):
            if name == "pymupdf":
                raise RuntimeError(str(self.home) + self.key)
            self.ready.add(name)

        self.install.side_effect = install
        self.manager.install_all()
        status = self.manager.status()
        items = self.components(status)
        self.assertFalse(status["running"])
        self.assertEqual(items["pymupdf"]["state"], "failed")
        self.assertEqual(items["claude"]["state"], "ready")
        self.assertEqual(items["plugin"]["state"], "needs_file")
        self.assertFalse(items["plugin"]["repairable"])
        self.assertNotIn(self.key, self.state.read_text())
        self.install.side_effect = None  # Installer returns successfully but imports still fail.
        self.manager.install_all()
        self.assertNotEqual(self.components(self.manager.status())["pymupdf"]["state"], "ready")

    def test_authorization_and_validation(self):
        for method, route, body in [("GET", "", None), ("POST", "/repair", {"id": "claude"}),
                                    ("POST", "/plugin-file", {})]:
            for headers in ({"Authorization": None}, {"Authorization": "Bearer other"},
                            {"Origin": None}, {"Origin": "https://example.org"}, {"Host": "example.org"}):
                self.assertEqual(self.call(method, route, body, **headers)[0], 403)
            self.assertEqual(self.call("OPTIONS", route, Authorization=None)[0], 204)
            self.assertEqual(self.call("OPTIONS", route, Origin="https://example.org")[0], 403)
        for body in ({}, {"id": "unknown"}, {"id": []}, []):
            self.assertEqual(self.call("POST", "/repair", body)[0], 400)
        self.assertEqual(self.call("POST", "/plugin-file", {"path": "untrusted.zip"})[0], 400)
        self.choose.assert_not_called()
        self.install.assert_not_called()
        code, status = self.call()
        self.assertEqual(code, 200)
        self.assertEqual(self.components(status)["plugin"]["state"], "needs_file")

    def test_plugin_chooser(self):
        invalid = self.home / "broken.zip"
        invalid.write_bytes(b"invalid")
        self.choose.side_effect = [None, invalid, self.plugin()]
        for _ in range(2):
            code, result = self.call("POST", "/plugin-file", {})
            self.assertEqual(code, 400)
            self.assertEqual(set(result), {"error"})
            self.assertNotIn(str(self.home), result["error"])
        code, result = self.call("POST", "/plugin-file", {})
        self.assertEqual(code, 200)
        self.assertEqual(self.components(result)["plugin"]["state"], "ready")
        self.assertEqual(c.fem_plugin_version(c.fem_plugin()), "1.0")

    def test_busy_and_stale_install(self):
        started, release = threading.Event(), threading.Event()

        def delayed(name, _):
            started.set()
            if release.wait(8):
                self.ready.add(name)

        self.install.side_effect = delayed
        try:
            code, result = self.call("POST", "/repair", {"id": "claude"})
            self.assertEqual(code, 200)
            self.assertTrue(started.wait(2))
            self.assertTrue(result["running"])
            self.assertEqual(self.components(result)["claude"]["state"], "installing")
            self.assertEqual(self.call("POST", "/repair", {"id": "pymupdf"})[0], 409)
            with self.assertRaises(RuntimeError):
                setup.Manager(c).install_all()
            self.assertTrue(self.call()[1]["running"])
            stale = self.state.read_bytes()
            json.loads(stale)
        finally:
            release.set()
            deadline = time.monotonic() + 5
            while self.manager.status()["running"] and time.monotonic() < deadline:
                time.sleep(.01)
        self.assertEqual(self.components(self.manager.status())["claude"]["state"], "ready")
        self.ready.remove("claude")
        self.state.write_bytes(stale)
        os.utime(self.state, (1, 1))
        after = setup.Manager(c).status()
        self.assertFalse(after["running"])
        self.assertIn(self.components(after)["claude"]["state"], ("missing", "failed"))


if __name__ == "__main__":
    unittest.main(verbosity=1)
