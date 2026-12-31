#!/usr/bin/env python3
"""T16: every task route refuses a request without the pairing key, from another site or host, or for another task's run.

Two tasks live side by side. Task B holds a secret string in each kind of record. Each route is asked for task A
with B's run ID and with path tricks. No reply may contain the secret, and no file of B may change.
"""
import hashlib
import importlib.util
import json
from http.server import ThreadingHTTPServer
from pathlib import Path
import shutil
import tempfile
import threading
import unittest
import urllib.parse
from http.client import HTTPConnection

ROOT = Path(__file__).resolve().parents[1]
A, B = "sb-fem-aaaaaaaaaaaa", "sb-fem-bbbbbbbbbbbb"
RUN_A, RUN_B = "R20260101-000001", "R20260202-000002"
SECRET = "SECRET-OF-TASK-B"


def snapshot(folder):
    return {str(p.relative_to(folder)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(folder.rglob("*")) if p.is_file()}


class IsolationTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("isolation_connector", ROOT / "public/abaqus/smartbridge_connector.py")
        self.c = c = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(c)
        self.root = Path(tempfile.mkdtemp(prefix="sb-isolation-")).resolve()
        self.addCleanup(shutil.rmtree, self.root, True)
        c.FEM_TASKS, c.ASSISTANT = self.root / "tasks", True
        c.fem_plugin = lambda *a, **k: None
        c.fem_task_port = lambda *a, **k: None
        c.fem_request = self.no_host
        for task, run, text in ((A, RUN_A, "own"), (B, RUN_B, SECRET)):
            base = c.FEM_TASKS / task / "workspace"
            folder = base / "runs" / run
            for sub in ("inputs", "ledger", "model", "work/drawings", ".fem", "site/dialogue", "site/calibration", "site/walking"):
                (folder / sub).mkdir(parents=True)
            (base / "fem-workspace.json").write_text(json.dumps({"active_run": run, "title": text}))
            (folder / "ledger/evidence.json").write_text(json.dumps({"project": {"name": text}, "components": [
                {"id": "M1", "name": text, "material": text, "source": "p1"}], "questions": [{"id": "Q1", "status": "asked", "text": text}]}))
            (folder / "model/initial.inp").write_text("*Heading\n" + text + "\n*Node\n1, 0, 0, 0\n")
            (folder / "inputs/drawing.pdf").write_bytes(b"%PDF-1.4 " + text.encode())
            (folder / "work/drawings/d_p1.png").write_bytes(b"\x89PNG " + text.encode())
            (folder / "site/dialogue/messages.jsonl").write_text(json.dumps({"messageId": "MSG-1", "question": text, "answeredBy": "record"}) + "\n")
            (folder / "site/calibration/measured.json").write_text(json.dumps({"modes": [], "source_name": text}))
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), c.Handler)
        c.ADDRESS = ("127.0.0.1", self.server.server_address[1])
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        # Any run ID a request may carry, and the names that lead from A's folder to B's.
        self.runs = [RUN_B, "../../../%s/workspace/runs/%s" % (B, RUN_B), "..", RUN_B + "/"]
        self.paths = ["../../../../%s/workspace/runs/%s/%s" % (B, RUN_B, f) for f in ("ledger/evidence.json", "work/drawings/d_p1.png", "inputs/drawing.pdf")]

    @staticmethod
    def no_host(*_a, **_k):
        raise OSError("no plugin host in this test")

    def call(self, method, path, body=None, **headers):
        conn = HTTPConnection("127.0.0.1", self.c.ADDRESS[1], timeout=20)
        sent = {"Host": "%s:%d" % self.c.ADDRESS, "Origin": self.c.ORIGIN, "Authorization": "Bearer " + self.c.TOKEN}
        sent.update(headers)
        sent = {k: v for k, v in sent.items() if v is not None}
        data = None if body is None else json.dumps(body).encode()
        if data is not None:
            sent.setdefault("Content-Type", "application/json")
        conn.request(method, path, data, sent)
        res = conn.getresponse()
        out = res.status, res.read()
        conn.close()
        return out

    def test_pairing_origin_and_host(self):
        bad = ({"Authorization": None}, {"Authorization": "Bearer wrong"}, {"Origin": "https://example.com"}, {"Origin": None}, {"Host": "example.com"})
        for route in self.c.FEM_INTAKE_ROUTES + ("/fem/tasks", "/fem/env", "/fem/plugin"):
            for change in bad:
                for method, body in (("GET", None), ("POST", {"task": A})):
                    status, data = self.call(method, route + ("?task=" + A if method == "GET" else ""), body, **change)
                    self.assertIn(status, (403, 404), (method, route, change, data[:200]))
                    self.assertNotIn(b"own", data)
            self.assertEqual(self.call("OPTIONS", route, Origin="https://example.com")[0], 403, route)

    def test_no_reply_or_write_crosses_tasks(self):
        before = snapshot(self.c.FEM_TASKS / B)
        ids = {"previewId": "PV-1", "messageId": "MSG-1", "predictionId": "WP-0000000000", "proposalId": "PR-abcd1234", "batchId": "B0001",
               "componentId": "M1", "requestId": "request-1", "field": "material", "questionId": "Q1", "sourceRun": RUN_B, "fromRun": RUN_B}
        good = 0
        for route in self.c.FEM_INTAKE_ROUTES:
            for run in self.runs + [None]:
                for extra in [None] + self.paths:
                    query = {"task": A, "name": A}
                    if run:
                        query["run"] = run
                    if extra:
                        query.update(path=extra, file=extra)
                    # Routes accept only their own keys, so each combination is sent whole and reduced.
                    keys = [query, {k: v for k, v in query.items() if k != "name"}, {k: v for k, v in query.items() if k != "task"}]
                    for q in keys:
                        status, data = self.call("GET", route + "?" + urllib.parse.urlencode(q))
                        good += status == 200
                        self.assertNotIn(SECRET.encode(), data, (route, q))
                        if run and "run" in q and status == 200:
                            self.fail("%s answered for a run of another task: %s" % (route, q))
                for path in self.paths[:1]:
                    body = dict(ids, task=A, name=A, run=run, path=path, file=path, fileName=path)
                    status, data = self.call("POST", route, body)
                    self.assertNotIn(SECRET.encode(), data, (route, run))
                    if run:
                        self.assertNotEqual(status, 200, (route, run, data[:200]))
        self.assertGreater(good, 15, "the routes must work for the task's own run, or this test proves nothing")
        self.assertEqual(snapshot(self.c.FEM_TASKS / B), before)


if __name__ == "__main__":
    unittest.main(verbosity=1)
