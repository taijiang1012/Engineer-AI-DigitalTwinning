"""Tests for M1-E Stop A connector routes:
- Snapshot capture before /api/submit (site/snapshots/)
- GET  /fem/tasks/stopa (effective evidence, params/inp diff, unchanged, AI proxy detection, sign-off status)
- POST /fem/tasks/stopa/signoff (gates, /api/note write-back, append-only site/decisions.jsonl, idempotency, no evidence.json mutation)
- GET  /fem/tasks/stopa/delivery (manifest sha256, SUMMARY.md, DECISIONS.md, unsolved/no-CAE honesty)
- Security: auth, sb-fem-<12 hex>, path traversal, symlink rejection.

Uses a temporary HOME/tasks directory and ephemeral loopback ports; never touches
~/SmartBridge-FEM or ports 4278/8790.
"""

import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
import smartbridge_connector as connector

ORIGIN = connector.ORIGIN
SECRET = "ab" * 32
TASK_ID = "sb-fem-aabbccddeeff"
SYMLINK_TASK_ID = "sb-fem-111122223333"
RUN_ID = "run-20261229-stopa"

INP_BEFORE = """*Heading
Test bridge before
*Node
1, 0, 0, 0
2, 10, 0, 0
*Element, type=B31, elset=DECK
1, 1, 2
*Beam Section, elset=DECK, material=STEEL, section=RECT
1., 1.
*Material, name=STEEL
*Elastic
2.1e11, 0.3
*Density
7850.
*Boundary
1, 1, 6
*Mass, elset=DECK
1000.
*Step
*Frequency, eigensolver=Lanczos
10,
*End Step
"""

INP_AFTER = """*Heading
Test bridge after
*Node
1, 0, 0, 0
2, 10, 0, 0
3, 20, 0, 0
*Element, type=B31, elset=DECK
1, 1, 2
2, 2, 3
*Beam Section, elset=DECK, material=STEEL_NEW, section=RECT
1., 1.
*Material, name=STEEL_NEW
*Elastic
2.0e11, 0.3
*Density
7850.
*Boundary
1, 1, 6
3, 2, 3
*Mass, elset=DECK
1500.
*Step
*Frequency, eigensolver=Lanczos
10,
*End Step
"""


class FakePlugin:
    def __init__(self):
        self.notes = []
        self.answers = []
        self.submits = []
        self.ledger = {
            "project": {"name": "M1E Test Bridge", "units": "m-kg-s (Pa)"},
            "components": [{"id": "M1", "name": "Deck"}, {"id": "M2", "name": "Pier"}],
            "questions": [
                {"id": "Q1", "text": "支座是否铰接？", "status": "asked", "options": [{"label": "A", "text": "铰接"}, {"label": "B", "text": "固结"}]},
            ],
            "decisions": [],
        }


def make_fake_plugin(plugin: FakePlugin):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _json(self, code, data):
            raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            path, _, _ = self.path.partition("?")
            if path == "/api/state":
                return self._json(200, {"run_id": RUN_ID, "stage": 2, "state": "waiting"})
            if path == "/api/progress":
                return self._json(200, {"steps": [{"id": "review", "status": "ask"}]})
            if path == "/api/host":
                return self._json(200, {"busy": False, "turn": 1, "elapsed_s": 5})
            if path.startswith("/runs/") and path.endswith("/ledger/evidence.json"):
                return self._json(200, plugin.ledger)
            self._json(404, {"error": "not found"})

        def do_POST(self):
            size = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(size) or b"{}")
            if self.path == "/api/note":
                plugin.notes.append(body)
                return self._json(200, {"ok": True})
            if self.path == "/api/answer":
                plugin.answers.append(body)
                return self._json(200, {"ok": True, "decision": "D1"})
            if self.path == "/api/submit":
                plugin.submits.append(body)
                return self._json(200, {"ok": True})
            self._json(404, {"error": "not found"})

    return Handler


class StopAConnectorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.tasks_dir = self.root / "tasks"
        self.assistant_dir = self.root / "assistant"
        self.assistant_dir.mkdir(parents=True)
        (self.assistant_dir / "browser.sha256").write_text(hashlib.sha256(SECRET.encode()).hexdigest(), encoding="ascii")

        self.task_dir = self.tasks_dir / TASK_ID
        (self.task_dir / "inputs").mkdir(parents=True)
        self.run_dir = self.task_dir / "workspace" / "runs" / RUN_ID
        (self.run_dir / "ledger").mkdir(parents=True)
        (self.run_dir / "model").mkdir(parents=True)
        (self.run_dir / "work").mkdir(parents=True)
        (self.run_dir / ".fem").mkdir(parents=True)
        (self.task_dir / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"active_run": RUN_ID}), encoding="utf-8"
        )
        (self.run_dir / "work" / "model_sheet.json").write_text(
            json.dumps({"units": "m-kg-s (Pa)"}), encoding="utf-8"
        )
        (self.run_dir / "model" / "initial.inp").write_text(INP_BEFORE, encoding="utf-8")
        (self.run_dir / "model" / "params.json").write_text(
            json.dumps({"_units": "m-kg-s (Pa)", "deck_mass": 1000, "support": "pinned"}), encoding="utf-8"
        )
        (self.run_dir / "model" / "build.py").write_text("# build script\n", encoding="utf-8")
        (self.run_dir / "model" / "initial.build.json").write_text(
            json.dumps({"schema": "inpgen-build-v1"}), encoding="utf-8"
        )

        self.plugin = FakePlugin()
        self._write_ledger()

        self.plugin_srv = ThreadingHTTPServer(("127.0.0.1", 0), make_fake_plugin(self.plugin))
        self.plugin_port = self.plugin_srv.server_address[1]
        self.plugin_thread = threading.Thread(target=self.plugin_srv.serve_forever, daemon=True)
        self.plugin_thread.start()

        self.patches = [
            patch.object(connector, "ASSISTANT", True),
            patch.object(connector, "ASSISTANT_DIR", self.assistant_dir),
            patch.object(connector, "FEM_TASKS", self.tasks_dir),
            patch.object(connector, "ADDRESS", ("127.0.0.1", 0)),
            patch.object(connector, "fem_task_port", lambda name, create=False: self.plugin_port),
            patch.object(connector, "find_abaqus", lambda: None),
        ]
        for p in self.patches:
            p.start()

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), connector.Handler)
        self.port = self.srv.server_address[1]
        connector.ADDRESS = ("127.0.0.1", self.port)
        self.srv_thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.srv_thread.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.plugin_srv.shutdown()
        self.plugin_srv.server_close()
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def _write_ledger(self):
        (self.run_dir / "ledger" / "evidence.json").write_text(
            json.dumps(self.plugin.ledger, ensure_ascii=False), encoding="utf-8"
        )

    def _req(self, method, path, body=None, auth=True, origin=ORIGIN):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Host": f"127.0.0.1:{self.port}", "Origin": origin}
        if auth:
            headers["Authorization"] = "Bearer " + SECRET
        payload = None
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        hdrs = dict(resp.getheaders())
        conn.close()
        return resp.status, raw, hdrs

    def test_auth_and_path_traversal(self):
        code, _, _ = self._req("GET", f"/fem/tasks/stopa?task={TASK_ID}", auth=False)
        self.assertEqual(code, 403)
        code, _, _ = self._req("GET", "/fem/tasks/stopa?task=../escape")
        self.assertEqual(code, 400)
        code, _, _ = self._req("GET", "/fem/tasks/stopa?task=sb-fem-nothex123456")
        self.assertEqual(code, 400)
        # Symlink task rejected
        ext = self.root / "outside"
        ext.mkdir()
        (self.tasks_dir / SYMLINK_TASK_ID).symlink_to(ext)
        code, _, _ = self._req("GET", f"/fem/tasks/stopa?task={SYMLINK_TASK_ID}")
        self.assertEqual(code, 403)

    def test_snapshot_before_submit_and_diff(self):
        # Calling /fem/tasks/review captures snapshot before /api/submit
        code, raw, _ = self._req("POST", "/fem/tasks/review", {
            "name": TASK_ID,
            "runId": RUN_ID,
            "answers": {"Q1": {"choice": "A", "text": "使用铰接"}},
        })
        self.assertEqual(code, 200, raw.decode("utf-8", "replace"))
        snaps = list((self.run_dir / "site" / "snapshots").iterdir())
        self.assertEqual(len(snaps), 1)
        self.assertTrue((snaps[0] / "initial.inp").is_file())
        self.assertTrue((snaps[0] / "params.json").is_file())

        # Record answer in ledger with no model change first
        self.plugin.ledger["questions"] = [
            {"id": "Q1", "text": "支座是否铰接？", "status": "answered", "answered_by": "D1"},
        ]
        self.plugin.ledger["decisions"] = [
            {"id": "D1", "question": "Q1", "choice": "A", "rationale": "使用铰接", "by": "engineer", "created": "2099-01-01T00:00:00Z"},
        ]
        self._write_ledger()

        code, raw, _ = self._req("GET", f"/fem/tasks/stopa?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 200)
        data = json.loads(raw)
        ev = data["evidence"][0]
        self.assertTrue(ev["beforeAvailable"])
        self.assertFalse(ev["modelChanged"])
        self.assertEqual(ev["sourceLabel"], "工程师")

        # Now modify model inp and params.json -> diff should reflect changes
        (self.run_dir / "model" / "initial.inp").write_text(INP_AFTER, encoding="utf-8")
        (self.run_dir / "model" / "params.json").write_text(
            json.dumps({"_units": "m-kg-s (Pa)", "deck_mass": 1500, "support": "fixed"}), encoding="utf-8"
        )
        code, raw, _ = self._req("GET", f"/fem/tasks/stopa?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 200)
        ev = json.loads(raw)["evidence"][0]
        self.assertTrue(ev["modelChanged"])
        diff_keys = {d["key"] for d in ev["paramsDiff"]}
        self.assertIn("deck_mass", diff_keys)
        self.assertIn("support", diff_keys)
        self.assertTrue(ev["inpDiff"]["changed"])
        self.assertEqual(ev["inpDiff"]["elements"]["delta"], 1)
        self.assertIn("STEEL_NEW", ev["inpDiff"]["materials"]["added"])

    def test_ai_proxy_gate_signoff_idempotency_invalidation_and_delivery(self):
        # 1. Open question blocks approve
        code, _, _ = self._req("POST", "/fem/tasks/stopa/signoff", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "comment": "try early",
        })
        self.assertEqual(code, 400)

        # 2. Answered with AI proxy prefix blocks approve until confirmed
        self.plugin.ledger["questions"] = [
            {"id": "Q1", "text": "支座是否铰接？", "status": "answered", "answered_by": "D1"},
        ]
        self.plugin.ledger["decisions"] = [
            {"id": "D1", "question": "Q1", "choice": "A", "rationale": "【AI 代答】暂按铰接", "by": "engineer", "created": "2026-12-29T10:00:00Z"},
        ]
        self._write_ledger()
        orig_ledger_bytes = (self.run_dir / "ledger" / "evidence.json").read_bytes()

        code, raw, _ = self._req("GET", f"/fem/tasks/stopa?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 200)
        data = json.loads(raw)
        self.assertEqual(data["unconfirmedAiIds"], ["Q1"])
        self.assertEqual(data["evidence"][0]["sourceLabel"], "AI 代答，未经工程师确认")

        code, raw, _ = self._req("POST", "/fem/tasks/stopa/signoff", {
            "task": TASK_ID, "run": RUN_ID, "action": "approve", "comment": "skip ai", "modelSha256": data["modelSha256"],
        })
        self.assertEqual(code, 409)
        self.assertEqual(json.loads(raw)["code"], "unconfirmed_ai_answers")

        # Delivery blocked before sign-off
        code, _, _ = self._req("GET", f"/fem/tasks/stopa/delivery?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 409)

        # 3. Approve with explicit AI confirmation succeeds
        sha_before = data["modelSha256"]
        payload = {
            "task": TASK_ID,
            "run": RUN_ID,
            "action": "approve",
            "comment": "同意模型",
            "confirmedAiIds": ["Q1"],
            "modelSha256": sha_before,
            "idempotencyKey": "idem-001",
        }
        code, raw, _ = self._req("POST", "/fem/tasks/stopa/signoff", payload)
        self.assertEqual(code, 200, raw.decode("utf-8", "replace"))
        resp = json.loads(raw)
        self.assertFalse(resp["duplicate"])
        self.assertEqual(len(self.plugin.notes), 1)
        # Never modifies ledger/evidence.json
        self.assertEqual((self.run_dir / "ledger" / "evidence.json").read_bytes(), orig_ledger_bytes)

        # 4. Duplicate submission recorded only once
        code, raw, _ = self._req("POST", "/fem/tasks/stopa/signoff", payload)
        self.assertEqual(code, 200)
        self.assertTrue(json.loads(raw)["duplicate"])
        self.assertEqual(len(self.plugin.notes), 1)
        lines = (self.run_dir / "site" / "decisions.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 1)

        # 4b. Approving again after "request changes" is a new decision, not a repeat of the first approval
        for extra in ({"action": "request_changes", "comment": "改支座", "confirmedAiIds": [], "idempotencyKey": "idem-002"},
                      {"idempotencyKey": "idem-003"}):
            code, raw, _ = self._req("POST", "/fem/tasks/stopa/signoff", {**payload, **extra})
            self.assertEqual(code, 200, raw.decode("utf-8", "replace"))
            resp = json.loads(raw)
            self.assertFalse(resp["duplicate"])
            self.assertEqual(resp["status"]["delivery"]["available"], "action" not in extra)
        # The reviewed model must be named
        code, _, _ = self._req("POST", "/fem/tasks/stopa/signoff", {k: v for k, v in payload.items() if k != "modelSha256"})
        self.assertEqual(code, 400)

        # 5. Delivery ZIP has valid manifest sha256s and honest unsolved / no-CAE text
        code, raw, _ = self._req("GET", f"/fem/tasks/stopa/delivery?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 200)
        with zipfile.ZipFile(io.BytesIO(raw), "r") as zf:
            manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
            self.assertEqual(manifest["model_sha256"], sha_before)
            self.assertEqual(manifest["solve_status"], "unsolved")
            self.assertEqual(manifest["cae_status"], "unavailable")
            for entry in manifest["files"]:
                if entry["available"]:
                    content = zf.read(entry["path"])
                    self.assertEqual(len(content), entry["size"])
                    self.assertEqual(hashlib.sha256(content).hexdigest(), entry["sha256"])
                else:
                    self.assertNotIn(entry["path"], zf.namelist())
                    self.assertTrue(entry["missing_reason"])
            summary_md = zf.read("SUMMARY.md").decode("utf-8")
            self.assertIn("未求解", summary_md)
            self.assertIn("未生成，需要 Abaqus", summary_md)
            decisions_md = zf.read("DECISIONS.md").decode("utf-8")
            self.assertIn("Q1", decisions_md)
            self.assertIn("agree" if False else "同意模型", decisions_md)

        # 6. Model SHA-256 change invalidates sign-off and blocks delivery
        (self.run_dir / "model" / "initial.inp").write_text(INP_AFTER, encoding="utf-8")
        code, raw, _ = self._req("GET", f"/fem/tasks/stopa?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 200)
        data = json.loads(raw)
        self.assertFalse(data["signoff"]["valid"])
        self.assertEqual(data["signoff"]["invalidationReason"], "model_sha256_changed")
        self.assertFalse(data["delivery"]["available"])

        code, _, _ = self._req("GET", f"/fem/tasks/stopa/delivery?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(code, 409)

    def test_changed_value_under_same_name_is_reported(self):
        before = "*MATERIAL, NAME=STEEL\n*ELASTIC\n2.0E11, 0.3\n*DENSITY\n7850.\n*SHELL SECTION, ELSET=DECK, MATERIAL=STEEL\n0.2\n*STEP\n"
        a, b = self.root / "a.inp", self.root / "b.inp"
        a.write_text(before, encoding="utf-8")
        b.write_text(before.replace("7850.", "8000.").replace("\n0.2\n", "\n0.25\n"), encoding="utf-8")
        diff = connector.fem_diff_inp_summaries(connector.fem_parse_inp_summary(a), connector.fem_parse_inp_summary(b))
        self.assertTrue(diff["changed"])
        self.assertEqual([v["name"] for v in diff["values"]], ["MATERIAL STEEL", "SHELL SECTION, ELSET=DECK, MATERIAL=STEEL"])
        self.assertIn("8000.", diff["values"][0]["after"])
        self.assertFalse(connector.fem_diff_inp_summaries(connector.fem_parse_inp_summary(a), connector.fem_parse_inp_summary(a))["changed"])

    def test_answer_without_author_needs_confirmation(self):
        self.assertTrue(connector.fem_is_ai_proxy_decision({"status": "answered"}, None))
        self.assertTrue(connector.fem_is_ai_proxy_decision({}, {"rationale": "x"}))
        self.assertTrue(connector.fem_is_ai_proxy_decision({}, {"by": "engineer", "rationale": "A：【AI 代答，依据：p3】"}))
        self.assertFalse(connector.fem_is_ai_proxy_decision({}, {"by": "engineer", "rationale": "x"}))


if __name__ == "__main__":
    unittest.main()
