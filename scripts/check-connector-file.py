"""Security and streaming tests for GET /fem/tasks/files and GET /fem/tasks/file.

Uses a temporary HOME/tasks directory and an ephemeral loopback port; never touches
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
import urllib.parse
from http.server import ThreadingHTTPServer
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
import smartbridge_connector as connector

ORIGIN = connector.ORIGIN
SECRET = "cd" * 32
TASK_ID = "sb-fem-0123456789ab"
SYMLINK_TASK_ID = "sb-fem-aaaaaaaaaaaa"
MISSING_TASK_ID = "sb-fem-fedcba987654"
SAMPLE_PDF = b"%PDF-1.7\n% test drawing\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n"
LARGE_PDF = b"%PDF-1.7\n" + (b"0123456789abcdef" * 160_000) + b"\n%%EOF\n"  # ~2.56 MB
SAMPLE_PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRfake"
SAMPLE_JPG = b"\xff\xd8\xff\xe0\x00\x10JFIFfake"


class ConnectorFileTest(unittest.TestCase):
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
        cls.outside_pdf = cls.outside / "secret.pdf"
        cls.outside_pdf.write_bytes(b"%PDF-1.7\n% SECRET OUTSIDE FILE\n%%EOF\n")

        task_dir = cls.tasks_root / TASK_ID
        cls.inputs = task_dir / "inputs"
        cls.inputs.mkdir(parents=True)
        (cls.inputs / "Bridge Structurals.pdf").write_bytes(SAMPLE_PDF)
        (cls.inputs / "large.pdf").write_bytes(LARGE_PDF)
        (cls.inputs / "photo.png").write_bytes(SAMPLE_PNG)
        (cls.inputs / "scan.jpg").write_bytes(SAMPLE_JPG)
        (cls.inputs / "notes.txt").write_text("not allowed", encoding="utf-8")
        (cls.inputs / "data.json").write_text("{}", encoding="utf-8")
        (cls.inputs / "doc.pdf.txt").write_text("double ext", encoding="utf-8")
        (cls.inputs / ".hidden.pdf").write_bytes(SAMPLE_PDF)
        sub = cls.inputs / "sub"
        sub.mkdir()
        (sub / "nested.pdf").write_bytes(SAMPLE_PDF)

        # Symlink escape pointing outside inputs/
        os.symlink(cls.outside_pdf, cls.inputs / "escape.pdf")
        # Symlink pointing into a subdirectory inside inputs/
        os.symlink(sub / "nested.pdf", cls.inputs / "sublink.pdf")
        # Task-level symlink pointing outside tasks_root
        os.symlink(cls.outside, cls.tasks_root / SYMLINK_TASK_ID)
        (cls.outside / "inputs").mkdir()
        (cls.outside / "inputs" / "x.pdf").write_bytes(SAMPLE_PDF)

        cls.patches = [
            patch.object(connector, "ASSISTANT", True),
            patch.object(connector, "ASSISTANT_DIR", cls.assistant_dir),
            patch.object(connector, "FEM_TASKS", cls.tasks_root),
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

    def call(self, method, path, auth=True, origin=ORIGIN, host="127.0.0.1:8789"):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=30)
        headers = {}
        if host is not None:
            headers["Host"] = host
        if origin is not None:
            headers["Origin"] = origin
        if auth is True:
            headers["Authorization"] = "Bearer " + SECRET
        elif isinstance(auth, str):
            headers["Authorization"] = auth
        conn.request(method, path, headers=headers)
        response = conn.getresponse()
        raw = response.read()
        resp_headers = dict(response.getheaders())
        conn.close()
        return response.status, resp_headers, raw

    def test_auth_and_origin_required(self):
        path = f"/fem/tasks/file?task={TASK_ID}&name=large.pdf"
        self.assertEqual(self.call("GET", path, auth=False)[0], 403)
        self.assertEqual(self.call("GET", path, auth="Bearer " + "00" * 32)[0], 403)
        self.assertEqual(self.call("GET", path, origin="https://evil.example")[0], 403)
        self.assertEqual(self.call("GET", path, origin=None)[0], 403)
        self.assertEqual(self.call("OPTIONS", path, auth=False)[0], 204)
        self.assertEqual(self.call("OPTIONS", path, auth=False, origin="https://evil.example")[0], 403)

        list_path = f"/fem/tasks/files?task={TASK_ID}"
        self.assertEqual(self.call("GET", list_path, auth=False)[0], 403)
        self.assertEqual(self.call("GET", list_path, origin="https://evil.example")[0], 403)

    def test_task_id_validation(self):
        for bad_task in ("my-task", "sb-fem-short", "sb-fem-zzzzzzzzzzzz", "../outside", "UIUC_1", TASK_ID + "/x"):
            q = urllib.parse.urlencode({"task": bad_task, "name": "large.pdf"})
            status, _, _ = self.call("GET", "/fem/tasks/file?" + q)
            self.assertEqual(status, 400, bad_task)
            status, _, _ = self.call("GET", "/fem/tasks/files?" + urllib.parse.urlencode({"task": bad_task}))
            self.assertEqual(status, 400, bad_task)
        self.assertEqual(self.call("GET", f"/fem/tasks/file?task={MISSING_TASK_ID}&name=large.pdf")[0], 404)
        self.assertEqual(self.call("GET", f"/fem/tasks/files?task={MISSING_TASK_ID}")[0], 404)
        self.assertEqual(self.call("GET", f"/fem/tasks/file?task={SYMLINK_TASK_ID}&name=x.pdf")[0], 403)
        self.assertEqual(self.call("GET", f"/fem/tasks/files?task={SYMLINK_TASK_ID}")[0], 403)

    def test_path_traversal_and_symlinks_rejected(self):
        traversal = (
            "../outside/secret.pdf",
            "..\\outside\\secret.pdf",
            "sub/nested.pdf",
            "/etc/passwd",
            ".hidden.pdf",
            "a..b.pdf",
            " large.pdf",
            "large.pdf ",
        )
        for bad_name in traversal:
            q = urllib.parse.urlencode({"task": TASK_ID, "name": bad_name})
            status, _, _ = self.call("GET", "/fem/tasks/file?" + q)
            self.assertEqual(status, 400, bad_name)

        # Explicitly encoded traversal
        status, _, _ = self.call("GET", f"/fem/tasks/file?task={TASK_ID}&name=%2e%2e%2fsecret.pdf")
        self.assertEqual(status, 400)
        status, _, _ = self.call("GET", f"/fem/tasks/file?task={TASK_ID}&name=%2Fetc%2Fpasswd")
        self.assertEqual(status, 400)

        # Symlink escape and subdir symlink
        for sym in ("escape.pdf", "sublink.pdf"):
            status, _, _ = self.call("GET", f"/fem/tasks/file?task={TASK_ID}&name={sym}")
            self.assertEqual(status, 403, sym)

    def test_disallowed_extensions_and_missing(self):
        for bad in ("notes.txt", "data.json", "doc.pdf.txt", "run.py", "model.inp"):
            status, _, _ = self.call("GET", f"/fem/tasks/file?task={TASK_ID}&name={bad}")
            self.assertEqual(status, 400, bad)
        self.assertEqual(self.call("GET", f"/fem/tasks/file?task={TASK_ID}&name=missing.pdf")[0], 404)
        # Missing required query params
        self.assertEqual(self.call("GET", f"/fem/tasks/file?task={TASK_ID}")[0], 400)
        self.assertEqual(self.call("GET", f"/fem/tasks/file?task={TASK_ID}&name=large.pdf&extra=1")[0], 400)

    def test_list_files_only_safe_direct_files(self):
        status, headers, raw = self.call("GET", f"/fem/tasks/files?task={TASK_ID}")
        self.assertEqual(status, 200)
        self.assertIn("application/json", headers.get("Content-Type", ""))
        files = json.loads(raw)["files"]
        self.assertEqual(files, ["Bridge Structurals.pdf", "large.pdf", "photo.png", "scan.jpg"])

    def test_serves_pdf_images_and_large_stream(self):
        cases = (
            ("Bridge Structurals.pdf", "application/pdf", SAMPLE_PDF),
            ("large.pdf", "application/pdf", LARGE_PDF),
            ("photo.png", "image/png", SAMPLE_PNG),
            ("scan.jpg", "image/jpeg", SAMPLE_JPG),
        )
        for name, expected_type, expected_bytes in cases:
            q = urllib.parse.urlencode({"task": TASK_ID, "name": name})
            status, headers, raw = self.call("GET", "/fem/tasks/file?" + q)
            self.assertEqual(status, 200, name)
            self.assertEqual(headers.get("Content-Type"), expected_type, name)
            self.assertEqual(int(headers.get("Content-Length", "-1")), len(expected_bytes), name)
            self.assertEqual(headers.get("Content-Disposition"), "inline", name)
            self.assertEqual(headers.get("X-Content-Type-Options"), "nosniff", name)
            self.assertEqual(raw, expected_bytes, name)


if __name__ == "__main__":
    unittest.main(verbosity=2)
