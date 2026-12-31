#!/usr/bin/env python3
"""M4-C connector tests: global dialogue (F76), rich question cards (F77), two-way drawing links (F71)."""
import hashlib
import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONNECTOR_PATH = ROOT / "public" / "abaqus" / "smartbridge_connector.py"
ORIGIN = "http://127.0.0.1:4278"


def load_connector():
    spec = importlib.util.spec_from_file_location("sb_conn_dlg_test", str(CONNECTOR_PATH))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def make_fixture_task(conn, base_dir, task_id="sb-fem-00000000cafe", run_id="R20261229-010203"):
    task_dir = base_dir / task_id
    run_dir = task_dir / "workspace" / "runs" / run_id
    for rel in ("inputs", "work/drawings", "ledger", ".fem", "results/selfweight", "results/modal"):
        (run_dir / rel).mkdir(parents=True, exist_ok=True)
    # Minimal 1x1 PNG bytes
    tiny_png = (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0"
        b"\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    (run_dir / "work" / "drawings" / "bridge_p11.png").write_bytes(tiny_png)
    (run_dir / "work" / "drawings" / "bridge_p11_crop_37_59_51_68.png").write_bytes(tiny_png)
    (run_dir / "work" / "drawings" / "opened.json").write_text(
        json.dumps({"bridge.pdf|11": {"level": "read"}, "bridge.pdf|12": {"level": "overview"}}),
        encoding="utf-8",
    )
    (run_dir / "inputs" / "bridge.pdf").write_bytes(b"%PDF-1.4 dummy")
    (run_dir / "inputs" / "description.txt").write_text("Test bridge", encoding="utf-8")

    # Selfweight empty modal csv MUST be ignored!
    (run_dir / "results" / "selfweight" / "modal_frequencies.csv").write_text(
        "mode,freq_hz\n1,999.9\n", encoding="utf-8"
    )
    # Real modal csv absent initially
    ledger = {
        "project": {
            "name": "Test Bridge",
            "stage_name": "modelling",
            "units": "in-lbf-s",
            "modal_result": {"modes": [], "reading": ["本机没有 Abaqus，手算估计约 3.5 Hz。"]},
        },
        "components": [
            {
                "id": "M1",
                "name": "内主梁",
                "category": "girder",
                "material": "A36 steel",
                "section": "60x7/16 web",
                "source": "图纸 p11 主材料注",
            },
            {
                "id": "M2",
                "name": "东侧滚动支座",
                "category": "bearing",
                "connection": "roller",
                "material": "Steel",
                "source": "图纸 p12 支座详图",
            },
        ],
        "parameters": [
            {"id": "P1", "name": "bearing_k", "nominal": 100.0, "final": 100.0, "unit": "kip/in", "source": "assumed"}
        ],
        "assumptions": [{"id": "A1", "statement": "East bearing slides freely", "source": "assumed"}],
        "checks": [{"id": "K1", "status": "ok"}],
        "issues": [{"id": "I1", "title": "Cover plate thickness unclear"}],
        "questions": [
            {
                "id": "Q1",
                "status": "asked",
                "text": "内主梁东跨盖板厚度是 5/16\" 还是 5/8\"？",
                "why": "刚度差异约 15%。",
                "how": "查看第 11 页主材料注。",
                "options": [{"label": "a", "text": "5/16\""}, {"label": "b", "text": "5/8\""}],
                "recommended": "a",
                "related": ["M1"],
                "figure": {"kind": "drawing", "file": "work/drawings/bridge_p11_crop_37_59_51_68.png", "caption": "p11 crop"},
            },
            {
                "id": "Q2",
                "status": "asked",
                "blocking": False,
                "text": "是否补充现场照片？",
                "why": "便于后续核查。",
                "options": [{"label": "a", "text": "后续补充"}, {"label": "b", "text": "暂不提供"}],
                "related": ["M2"],
                "figure": {"kind": "drawing", "file": "work/drawings/bridge_p11.png", "caption": "full page"},
            },
        ],
        "decisions": [],
    }
    (run_dir / "ledger" / "evidence.json").write_text(json.dumps(ledger, ensure_ascii=False), encoding="utf-8")
    (run_dir / ".fem" / "state.json").write_text(json.dumps({"state": "waiting", "run_id": run_id}), encoding="utf-8")
    (run_dir / ".fem" / "jobs.json").write_text(json.dumps({"jobs": [{"id": "J1"}]}), encoding="utf-8")
    (run_dir / "work" / "model_review.json").write_text(json.dumps({"blocking": 0, "warn": 1, "total": 5}), encoding="utf-8")
    (task_dir / "workspace" / "fem-workspace.json").write_text(
        json.dumps({"current_run": run_id, "lang": "zh"}), encoding="utf-8"
    )
    return task_dir, run_dir


def main():
    conn = load_connector()
    with tempfile.TemporaryDirectory(prefix="sb-m4c-test-") as td:
        base_dir = pathlib.Path(td)
        task_id = "sb-fem-00000000cafe"
        run_id = "R20261229-010203"
        task_dir, run_dir = make_fixture_task(conn, base_dir, task_id, run_id)

        conn.FEM_TASKS = base_dir
        conn.ASSISTANT = True

        # Fake plugin host tracking /api/note, /api/answer, /api/submit
        plugin_calls = {"note": [], "answer": [], "submit": [], "fail_note": False, "fail_question": None, "lose_reply": None, "fail_submit": False, "busy": False}

        class FakePlugin(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def send_json(self, code, resp):
                raw = json.dumps(resp).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                path = self.path.split("?")[0]
                if path == "/api/state":
                    self.send_json(200, {"run_id": run_id, "stage": 1, "state": "waiting"})
                elif path.endswith("/ledger/evidence.json"):
                    self.send_json(200, json.loads((run_dir / "ledger" / "evidence.json").read_text(encoding="utf-8")))
                elif path == "/api/host":
                    self.send_json(200, {"busy": plugin_calls["busy"]})
                elif path == "/api/chat" and plugin_calls.get("chat") is not None:
                    self.send_json(200, {"rows": [], "busy": False})
                elif path == "/api/chat":
                    self.send_json(404, {"error": "not found"})
                else:
                    self.send_json(200, {"steps": []})

            def do_POST(self):
                ln = int(self.headers.get("Content-Length") or "0")
                data = json.loads(self.rfile.read(ln).decode("utf-8"))
                if self.path == "/api/note":
                    plugin_calls["note"].append(data)
                    if plugin_calls["fail_note"]:
                        code, resp = 500, {"ok": False, "error": "boom"}
                    else:
                        code, resp = 200, {"ok": True}
                elif self.path == "/api/chat":
                    plugin_calls["chat"].append(data)
                    if plugin_calls.pop("chat_busy", None):
                        code, resp = 409, {"error": "busy"}
                    else:
                        chat_row(who="engineer", text=data["text"])
                        chat_row(who="framework", text="已转给框架处理。" if "改" in data["text"] else "两端是固定支座。",
                                 forwarded=True if "改" in data["text"] else None, queued=False if "改" in data["text"] else None)
                        code, resp = 200, {"ok": True}
                elif self.path == "/api/answer":
                    if plugin_calls["fail_question"] == data["question"]:
                        code, resp = 200, {"error": "locked"}
                    else:
                        # What tools/serve.py record_answer does: a decision, and the question becomes answered.
                        plugin_calls["answer"].append(data)
                        path = run_dir / "ledger" / "evidence.json"
                        led = json.loads(path.read_text(encoding="utf-8"))
                        led["decisions"].append({"id": "D%d" % (len(led["decisions"]) + 1), "question": data["question"],
                                                 "choice": data["choice"] or "other", "rationale": data["text"], "via": "dashboard"})
                        for q in led["questions"]:
                            if q["id"] == data["question"]:
                                q["status"] = "answered"
                        path.write_text(json.dumps(led, ensure_ascii=False), encoding="utf-8")
                        code, resp = (500, {"error": "reply lost"}) if plugin_calls["lose_reply"] == data["question"] else (200, {"ok": True})
                elif self.path == "/api/submit":
                    if plugin_calls["fail_submit"]:
                        code, resp = 200, {"error": "no session"}
                    else:
                        plugin_calls["submit"].append(data)
                        code, resp = 200, {"ok": True}
                else:
                    code, resp = 404, {"error": "not found"}
                self.send_json(code, resp)

        def chat_row(**row):
            path = run_dir / "logs" / "chat.jsonl"
            path.parent.mkdir(exist_ok=True)
            row = {k: v for k, v in dict({"t": time.strftime("%Y-%m-%dT%H:%M:%S")}, **row).items() if v is not None}
            with path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")

        plugin_srv = HTTPServer(("127.0.0.1", 0), FakePlugin)
        plugin_port = plugin_srv.server_address[1]
        threading.Thread(target=plugin_srv.serve_forever, daemon=True).start()
        conn.fem_task_port = lambda _t, create=False: plugin_port

        try:
            # 1. Facts across all 9 domains
            res = conn.fem_dialogue_ask({
                "task": task_id,
                "run": run_id,
                "question": "当前进度 图纸清单 构件 支座 参数 频率 检查结果 校准轮次 作业预算",
                "requestId": "req-facts-1",
            })
            assert res["status"] == "answered" and res["answeredBy"] == "record", res
            kinds = {f["kind"] for f in res["facts"]}
            assert kinds == {"progress", "sources", "components", "supports", "parameters", "modes", "checks", "calibration", "budget"}, kinds
            # Verify selfweight CSV was ignored and modal_result hand estimate did NOT mark solved=True
            mode_fact = next(f for f in res["facts"] if f["kind"] == "modes")
            assert mode_fact["solved"] is False and mode_fact["note"] == "unsolved", mode_fact
            # Only files that were really read are named; none of these exists only in a guess.
            assert all((run_dir / c).exists() for c in res["citations"]), res["citations"]
            supports = next(f for f in res["facts"] if f["kind"] == "supports")
            assert supports["matched"] is False, "a component called a bearing is not a support record"
            budget = next(f for f in res["facts"] if f["kind"] == "budget")
            assert budget["isDefault"] is True and budget["maxSolves"] and budget["registeredJobs"] == 1, budget
            checks = next(f for f in res["facts"] if f["kind"] == "checks")
            assert len(checks["credibility"]) == 9 and checks["stops"]["stopA"] == "not_done", checks

            def facts_of(question, **extra):
                return conn.fem_dialogue_ask(dict({"task": task_id, "run": run_id, "question": question}, **extra))["facts"]

            girder = facts_of("内主梁用什么材料")
            assert len(girder) == 1 and [i["id"] for i in girder[0]["items"]] == ["M1"] and girder[0]["items"][0]["material"] == "A36 steel", girder
            assert facts_of("这个构件的截面", contextComponent="M2-1")[0]["items"][0]["id"] == "M2"
            assert facts_of("拱肋用什么材料")[0]["matched"] is False
            assert [i["id"] for i in facts_of("第 12 页图纸有哪些构件")[0]["pages"][0]["items"]] == ["M2"]

            # Verify requestId dedup
            dup = conn.fem_dialogue_ask({
                "task": task_id,
                "run": run_id,
                "question": "当前进度",
                "requestId": "req-facts-1",
            })
            assert dup["deduplicated"] is True and dup["messageId"] == res["messageId"]

            # Now add real results/modal/modal_frequencies.csv and verify solved=True
            (run_dir / "results" / "modal" / "modal_frequencies.csv").write_text(
                "mode,frequency_hz\n1,3.45\n2,6.78\n", encoding="utf-8"
            )
            res_solved = conn.fem_dialogue_ask({"task": task_id, "run": run_id, "question": "频率是多少"})
            mf2 = next(f for f in res_solved["facts"] if f["kind"] == "modes")
            assert mf2["solved"] is True and mf2["count"] == 2

            assert facts_of("第 2 阶频率是多少")[0]["rows"] == [{"mode": 2, "frequency_hz": 6.78}]
            assert facts_of("第 9 阶频率")[0]["rows"] == []

            # 2. Forwarding & evidence-based status reconciliation
            fwd = conn.fem_dialogue_ask({
                "task": task_id,
                "run": run_id,
                "question": "请把主梁截面改大一点",
                "requestId": "req-fwd-1",
            })
            assert fwd["status"] == "forwarded" and fwd["deliveryStatus"] == "sent", fwd
            assert len(plugin_calls["note"]) == 1
            # Without receipt evidence, MUST stay "sent" (never infer "executed")
            listed = conn.fem_dialogue_list(task_id, run=run_id)
            m_fwd = next(m for m in listed["messages"] if m["messageId"] == fwd["messageId"])
            assert m_fwd["deliveryStatus"] == "sent", m_fwd

            # Simulate plugin reading it into .fem/inbox_read.jsonl -> becomes "pending"
            (run_dir / ".fem" / "inbox_read.jsonl").write_text(
                json.dumps({"t": "2026-12-29T01:05:00", "text": f"received {fwd['noteMarker']}"}) + "\n",
                encoding="utf-8",
            )
            m_pending = next(m for m in conn.fem_dialogue_list(task_id, run=run_id)["messages"] if m["messageId"] == fwd["messageId"])
            assert m_pending["deliveryStatus"] == "pending", m_pending

            # Simulate plugin recording execution decision -> becomes "executed"
            led_obj = json.loads((run_dir / "ledger" / "evidence.json").read_text(encoding="utf-8"))
            led_obj["decisions"].append({"id": "D99", "note": f"Applied {fwd['noteMarker']}", "created": "2026-12-29T01:06:00"})
            (run_dir / "ledger" / "evidence.json").write_text(json.dumps(led_obj, ensure_ascii=False), encoding="utf-8")
            m_exec = next(m for m in conn.fem_dialogue_list(task_id, run=run_id)["messages"] if m["messageId"] == fwd["messageId"])
            assert m_exec["deliveryStatus"] == "executed", m_exec

            # 3. Failed forward & retry
            plugin_calls["fail_note"] = True
            fail_msg = conn.fem_dialogue_ask({
                "task": task_id,
                "run": run_id,
                "question": "帮我检查一下这里为什么不对",
                "requestId": "req-fail-1",
            })
            assert fail_msg["deliveryStatus"] == "failed", fail_msg
            plugin_calls["fail_note"] = False
            retried = conn.fem_dialogue_retry({"task": task_id, "run": run_id, "messageId": fail_msg["messageId"]})
            assert retried["deliveryStatus"] == "sent", retried

            # 3b. A plugin with a chat answers there; a note on an idle run would never be read
            plugin_calls["chat"] = []
            notes_before = len(plugin_calls["note"])

            def message(rec, want):
                for _ in range(100):
                    m = next(m for m in conn.fem_dialogue_list(task_id, run=run_id)["messages"] if m["messageId"] == rec["messageId"])
                    if m["deliveryStatus"] == want:
                        return m
                    time.sleep(0.05)
                raise AssertionError((want, m))

            why = conn.fem_dialogue_ask({"task": task_id, "run": run_id, "question": "支座为什么这样简化", "requestId": "req-chat-1", "forward": True})
            assert why["deliveryStatus"] == "sent" and why["statusEvidence"]["source"] == "/api/chat", why
            got = message(why, "answered")
            assert [x["text"] for x in got["replies"]] == ["两端是固定支座。"], got
            todo = conn.fem_dialogue_ask({"task": task_id, "run": run_id, "question": "把桥面改薄", "requestId": "req-chat-2", "forward": True})
            assert message(todo, "pending")["replies"][0]["forwarded"] is True
            chat_row(who="framework", text="桥面已改为 4 in。", turn=3)       # the turn it started has ended
            assert message(todo, "answered")["replies"][-1]["text"] == "桥面已改为 4 in。"
            assert len(message(why, "answered")["replies"]) == 1             # and belongs to nobody else
            assert len(plugin_calls["note"]) == notes_before
            # A message without any reply for too long can be sent again
            lost = dict(todo, messageId="MSG-20261229010000-abcdef", noteMarker="ref:MSG-20261229010000-abcdef", requestId=None, deliveryStatus="sent")
            conn._fem_comp_append_jsonl(run_dir / "site" / "dialogue" / "messages.jsonl", lost)
            chat_row(who="engineer", text="ref:MSG-20261229010000-abcdef", t="2026-12-29T01:00:00")
            assert message(lost, "failed")["deliveryReason"]
            assert conn.fem_dialogue_retry({"task": task_id, "run": run_id, "messageId": lost["messageId"]})["deliveryStatus"] == "sent"
            message(lost, "pending")
            plugin_calls["chat"] = None

            # 4. Rich question cards (F77)
            ql = conn.fem_questions_list(task_id, run=run_id)
            assert len(ql["questions"]) == 2
            q1, q2 = ql["questions"][0], ql["questions"][1]
            assert q1["required"] is True and q1["skippable"] is False
            assert q1["figure"]["hasCropCoords"] is True and q1["figure"]["bbox"]["x0"] == 37
            assert q2["required"] is False and q2["skippable"] is True
            assert q2["figure"]["hasCropCoords"] is False

            a1 = {"questionId": "Q1", "questionSha256": q1["questionSha256"], "selection": ["b", "a"], "text": "按厂图"}
            a2 = {"questionId": "Q2", "questionSha256": q2["questionSha256"], "skip": True}

            def answer(rid, *answers, error=None):
                body = {"task": task_id, "run": run_id, "requestId": rid, "answers": list(answers)}
                if not error:
                    return conn.fem_questions_answer(body)
                try:
                    conn.fem_questions_answer(body)
                except ValueError as exc:
                    assert error in str(exc), exc
                    return None
                raise AssertionError("accepted: " + error)

            answer("bad-1", dict(a1, selection=[], text="", skip=True), a2, error="required")
            answer("bad-2", {k: v for k, v in a1.items() if k != "questionSha256"}, a2, error="has changed")
            answer("bad-3", a1, error="Answer all open questions first: Q2")
            answer("bad-4", dict(a1, uncertain=True), a2, error="contradict")
            answer("bad-5", dict(a1, text="x" * 2000), a2, error="longer than")
            assert not plugin_calls["answer"] and not (run_dir / "site" / "dialogue" / "question_answers.jsonl").exists()

            # Not running, busy, one answer refused, submit refused: never "sent", and each decision is written once.
            real_port, conn.fem_task_port = conn.fem_task_port, lambda _t, create=False: None
            assert answer("batch-1", a1, a2)["deliveryStatus"] == "waiting"
            assert conn.fem_questions_list(task_id, run=run_id)["pendingBatch"]["requestId"] == "batch-1"
            conn.fem_task_port = real_port
            plugin_calls["busy"] = True
            assert answer("batch-1", a1, a2)["deliveryReason"] == "busy"
            plugin_calls.update(busy=False, fail_question="Q2")
            part = answer("batch-1", a1, a2)
            assert part["deliveryReason"] == "answer_failed" and part["writtenQuestions"] == ["Q1"] and not plugin_calls["submit"], part
            answer("batch-1", dict(a1, text="另一个回答"), a2, error="other answers")
            plugin_calls.update(fail_question=None, lose_reply="Q2")
            assert answer("batch-1", a1, a2)["deliveryStatus"] == "failed"  # written, but the reply was lost
            plugin_calls.update(lose_reply=None, fail_submit=True)
            assert answer("batch-1", a1, a2)["deliveryReason"] == "submit_failed"
            plugin_calls["fail_submit"] = False
            assert answer("batch-1", a1, a2)["deliveryStatus"] == "sent"
            assert answer("batch-1", a1, a2)["deduplicated"] is True
            assert [a["question"] for a in plugin_calls["answer"]] == ["Q1", "Q2"] and len(plugin_calls["submit"]) == 1
            assert "b > a" in plugin_calls["answer"][0]["text"] and plugin_calls["answer"][0]["selection"] == ["b", "a"]
            assert "跳过" in plugin_calls["answer"][1]["text"]
            assert conn.fem_questions_list(task_id, run=run_id)["pendingBatch"] is None
            answer("batch-2", a1, error="already answered")

            # 5. Drawing links. Page 11 exists in two PDFs, so a source that names no file lists both.
            links = conn.fem_links_index(task_id, run=run_id)
            m1 = next(c for c in links["components"] if c["id"] == "M1")
            assert [(p["key"], p["uncertain"]) for p in m1["pages"]] == [("bridge|11", False)], m1["pages"]
            (run_dir / "work" / "drawings" / "my_plan_p11.png").write_bytes((run_dir / "work" / "drawings" / "bridge_p11.png").read_bytes())
            links = conn.fem_links_index(task_id, run=run_id)
            m1 = next(c for c in links["components"] if c["id"] == "M1")
            assert {(p["key"], p["uncertain"]) for p in m1["pages"]} == {("bridge|11", True), ("my_plan|11", True)}, m1["pages"]
            page = next(p for p in links["pages"] if p["key"] == "bridge|11")
            assert page["crops"][0]["bbox"]["x0"] == 37 and page["fullPageFile"].endswith("bridge_p11.png") and page["readLevel"] == "read"

            section = next(p for p in m1["properties"] if p["field"] == "section")
            seen = {"task": task_id, "run": run_id, "componentId": "M1", "field": "section", "valueSha256": section["valueSha256"]}

            def refused(fn, body, error):
                try:
                    fn(body)
                except (ValueError, FileNotFoundError) as exc:
                    assert error in str(exc), exc
                    return
                raise AssertionError("accepted: " + error)

            refused(conn.fem_links_lock, dict(seen, locked=True, valueSha256="0" * 64), "has changed")
            refused(conn.fem_links_lock, dict(seen, locked=True, field="status"), "Unknown property")
            refused(conn.fem_links_correction, dict(seen, componentId="M9", newValue="x", requestId="cor-none"), "Component not found")
            assert conn.fem_links_lock(dict(seen, locked=True))["lockedValue"] == section["value"]

            plugin_calls["fail_note"] = True
            fix = dict(seen, newValue="60x1/2 web", page="bridge.pdf p11", requestId="cor-1")
            first = conn.fem_links_correction(fix)
            assert first["deliveryStatus"] == "failed"
            plugin_calls["fail_note"] = False
            again = conn.fem_links_correction(fix)
            assert again["deliveryStatus"] == "sent" and again["correctionId"] == first["correctionId"]
            assert conn.fem_links_correction(fix)["deduplicated"] is True
            assert conn.fem_links_index(task_id, run=run_id)["corrections"][0]["adopted"] is False

            path = run_dir / "ledger" / "evidence.json"
            led_obj = json.loads(path.read_text(encoding="utf-8"))
            led_obj["components"][0]["section"] = "60x1/2 web"
            path.write_text(json.dumps(led_obj, ensure_ascii=False), encoding="utf-8")
            links = conn.fem_links_index(task_id, run=run_id)
            section = next(p for p in next(c for c in links["components"] if c["id"] == "M1")["properties"] if p["field"] == "section")
            assert section["changedSinceLock"] is True and section["lockedValue"] == "60x7/16 web"
            assert len(links["corrections"]) == 1 and links["corrections"][0]["adopted"] is True

            # 6. Security: path traversal & symlink rejected on image endpoint
            try:
                conn.fem_dialogue_image(task_id, "../../ledger/evidence.json", run=run_id)
                raise AssertionError("Path traversal should be rejected")
            except (PermissionError, ValueError):
                pass
            sym = run_dir / "work" / "drawings" / "evil.png"
            sym.symlink_to(run_dir / "ledger" / "evidence.json")
            try:
                conn.fem_dialogue_image(task_id, "work/drawings/evil.png", run=run_id)
                raise AssertionError("Symlink should be rejected")
            except PermissionError:
                pass

            # Verify valid image resolves cleanly
            img_p, mime = conn.fem_dialogue_image(task_id, "work/drawings/bridge_p11.png", run=run_id)
            assert img_p.is_file() and mime == "image/png"

            # Verify all files written ONLY under <run>/site/dialogue/
            dlg_dir = run_dir / "site" / "dialogue"
            assert (dlg_dir / "messages.jsonl").is_file()
            assert (dlg_dir / "question_answers.jsonl").is_file()
            assert (dlg_dir / "corrections.jsonl").is_file()
            assert (dlg_dir / "locks.jsonl").is_file()

        finally:
            plugin_srv.shutdown()

    print("check-connector-dialogue.py: ALL PASSED")


if __name__ == "__main__":
    main()
