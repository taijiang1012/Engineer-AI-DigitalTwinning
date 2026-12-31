"""Run with .venv/bin/python -B scripts/check-live-browser.py (Chrome + Playwright)."""
import json
import os
from contextlib import contextmanager
from pathlib import Path
import secrets
import socket
from subprocess import Popen, TimeoutExpired
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
FIXTURE = json.loads((ROOT / "data/synthetic/normalized_events.json").read_text())
SOURCE = json.loads((ROOT / "data/synthetic/modeling_events.json").read_text())["events"]
VITE = """
import {createServer} from 'vite';
const server = await createServer({
  configLoader: 'runner', envFile: false, cacheDir: process.env.TMPDIR + '/vite',
  server: {host: '127.0.0.1', port: Number(process.argv[1]), strictPort: true,
           watch: null, hmr: false, open: false},
  logLevel: 'error'
});
await server.listen();
"""
STUB = """
from backend.app import create_app
import os, sys, uvicorn
app = create_app(db_path=':memory:', tokens=[os.environ['TEST_KEY']], interval=0.05)
uvicorn.run(app, host='127.0.0.1', port=int(sys.argv[1]), log_level='warning')
"""


def free_port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return sock.getsockname()[1]


@contextmanager
def service(command, port, env):
    with Popen([*command, str(port)], cwd=ROOT, env=env) as process:
        try:
            deadline = monotonic() + 15
            while process.poll() is None and monotonic() < deadline:
                with socket.socket() as sock:
                    if sock.connect_ex((HOST, port)) == 0:
                        yield f"http://{HOST}:{port}"
                        return
                sleep(0.05)
            raise RuntimeError(f"Local service on {port} did not start")
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except TimeoutExpired:
                process.kill()


def latest_job(page):
    return page.evaluate("JSON.parse(localStorage.getItem('smartbridge.event-recordings.v1')).at(-1)")


def check_archive(page, source, job_id):
    expect(page.locator(".l-scrub output")).to_have_text("66 / 66", timeout=45000)
    expect(page.locator(".l-job-status.done")).to_be_visible()
    expect(page.locator(".l-stream-state.closed")).to_be_visible()
    expect(page.locator(".l-progress")).to_have_attribute("aria-valuenow", "100")
    expect(page.locator(".l-log article").first).to_contain_text("#066")
    expect(page.locator(".l-layer-list b")).to_have_text(["9", "10", "4", "3"])
    expect(page.locator(".l-result-label")).to_contain_text("11.8")
    expect(page.locator(".l-source-metrics")).to_contain_text("14.2")
    expect(page.locator(".l-ai-summary summary")).to_be_visible()
    expect(page.locator(".live-scene canvas")).to_be_visible()
    job = latest_job(page)
    assert job["id"] == job_id
    assert (job["source"], job["bridgeId"], job["status"]) == (source, "SB-0002", "done")
    assert len(job["events"]) == len(FIXTURE) == 66
    assert [event["original"] for event in job["events"]] == SOURCE
    assert [event["t_ms"] for event in job["events"]] == [event["t_ms"] for event in SOURCE]
    for number, (actual, expected) in enumerate(zip(job["events"], FIXTURE), start=1):
        assert actual["sequence"] == number and actual["jobId"] == job["id"]
        # The service assigns a new job ID and send time but preserves source timing.
        if source == "service":
            expected = {**expected, "jobId": job_id, "timestamp": actual["timestamp"]}
        assert actual == expected, number
    chapters = page.locator(".sb-studio-chapters button")
    chapters.nth(1).click()
    expect(page.locator(".l-scrub output")).to_have_text("16 / 66")
    expect(page.locator(".l-layer-list b")).to_have_text(["9", "0", "0", "0"])
    page.locator(".l-play-controls .l-icon").last.click()
    expect(page.locator(".l-layer-list b")).to_have_text(["9", "1", "0", "0"])
    chapters.last.click()
    expect(page.locator(".l-scrub output")).to_have_text("62 / 66")
    expect(page.locator(".l-result-label")).to_have_count(0)
    page.locator(".l-play-controls .l-icon").last.click()
    expect(page.locator(".l-result-label")).to_contain_text("11.8")
    chapters.first.click()
    expect(page.locator(".l-scrub output")).to_have_text("0 / 66")
    expect(page.locator(".l-layer-list b")).to_have_text(["0"] * 4)
    expect(page.locator(".l-result-label")).to_have_count(0)
    page.reload()
    expect(page.locator(".l-scrub output")).to_have_text("0 / 66")
    assert latest_job(page) == job
    page.locator(".l-play-controls .live").click()
    expect(page.locator(".l-scrub output")).to_have_text("66 / 66")
    expect(page.locator(".l-result-label")).to_contain_text("11.8")
    print(f"PASS {source}: 66/66 events, 100%, 26 objects, result, rewind and reload", flush=True)


def exercise(page, web, api, key):
    errors = []
    streams = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))

    def observe(response):
        if response.url.startswith(api + "/api/v1/analyses/") and response.url.endswith("/events"):
            streams.append((response.status, response.headers.get("content-type"),
                            response.request.header_value("last-event-id")))

    page.on("response", observe)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(
        (web + "/", api + "/")) else r.abort())
    page.goto(web + "/#/modeling/SB-0002/live")
    page.locator(".l-player select").select_option("4")
    if not key:
        page.locator(".l-data-notice button").click()
        check_archive(page, "mock", FIXTURE[0]["jobId"])
        assert not streams
    else:
        page.locator(".l-header-tools button.l-icon").click()
        page.locator(".l-settings input").fill(key)
        page.locator(".l-settings button").click()
        with page.expect_response(api + "/api/v1/analyses") as created:
            page.locator(".l-job-actions .primary").click()
        assert created.value.status == 202, created.value.status
        job_id = created.value.json()["id"]
        expect(page.locator(".l-stream-state.connected")).to_be_visible()
        slider = page.locator(".l-scrub input")
        page.wait_for_function("Number(document.querySelector('.l-scrub input').value) >= 2")
        page.locator(".l-play-controls .primary").click()
        paused = slider.input_value()
        page.locator(".l-archive button").last.click()
        expect(page.locator(".l-stream-state.reconnecting")).to_be_visible()
        after = slider.get_attribute("max")
        expect(page.locator(".l-stream-state.connected")).to_be_visible()
        page.wait_for_function("n => Number(document.querySelector('.l-scrub input').max) > n",
                               arg=int(after))
        assert slider.input_value() == paused
        assert [s[2] for s in streams] == ["0", after], streams
        assert all(s[0] == 200 and s[1].startswith("text/event-stream") for s in streams)
        print(f"PASS FastAPI: HTTP 202, SSE 200, paused, reconnected after #{after}", flush=True)
        # Capture the archive at document startup, before the new SSE connection
        # can write more events. The old page can receive data until navigation.
        page.add_init_script("""{
            const jobs = JSON.parse(localStorage.getItem('smartbridge.event-recordings.v1'));
            window.savedSequence = jobs?.at(-1)?.events.length;
        }""")
        with page.expect_response(f"{api}/api/v1/analyses/{job_id}/events") as resumed:
            page.reload()
        saved = page.evaluate("window.savedSequence")
        assert int(after) < saved < 66
        assert resumed.value.status == 200
        assert resumed.value.request.header_value("last-event-id") == str(saved)
        page.wait_for_function("n => Number(document.querySelector('.l-scrub input').max) > n",
                               arg=saved)
        assert latest_job(page)["id"] == job_id
        print(f"PASS FastAPI: page reload resumed running job after #{saved}", flush=True)
        page.locator(".l-player select").select_option("4")
        page.locator(".l-play-controls .live").click()
        check_archive(page, "service", job_id)
        page.locator(".l-job-actions .primary").click()
        expect(page.locator(".l-stream-state.connected")).to_be_visible()
        page.locator(".l-job-actions .cancel").click()
        expect(page.locator(".l-terminal.cancelled")).to_be_visible()
        assert latest_job(page)["events"][-1]["payload"]["status"] == "cancelled"
        page.locator(".l-job-actions button").first.click()
        expect(page.locator(".l-terminal.failed")).to_be_visible(timeout=12000)
        expect(page.locator(".l-result-label")).to_have_count(0)
        failed = latest_job(page)["events"]
        assert failed[-1]["payload"]["status"] == "failed"
        assert failed[-2]["payload"]["increment"] == 5
        assert all(e["type"] != "result.frame" for e in failed)
        print("PASS FastAPI: cancellation and injected failure", flush=True)
    assert not errors, errors


def main():
    with TemporaryDirectory(dir=ROOT / "src/live", prefix=".browser-") as tmp:
        os.environ["TMPDIR"] = tmp
        env = {"PATH": os.environ["PATH"], "HOME": tmp, "TMPDIR": tmp}
        ui_port = free_port()
        web = f"http://{HOST}:{ui_port}"
        backend_port = free_port()
        while backend_port == ui_port:
            backend_port = free_port()
        key = secrets.token_hex(16)
        with service([sys.executable, "-B", "-c", STUB], backend_port,
                     dict(env, TEST_KEY=key, SMARTBRIDGE_CORS_ORIGINS=web)) as api, \
                sync_playwright() as pw:
            browser = pw.chromium.launch(channel="chrome", env=env, args=[
                "--no-proxy-server", "--disable-background-networking",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--enable-unsafe-swiftshader",
            ])
            print(f"Chrome {browser.version}, Vite {web}, FastAPI {api}", flush=True)
            for mock in (True, False):
                vite_env = dict(env, VITE_MOCK_MODE="true", VITE_LIVE_MOCK_MODE=str(mock).lower(),
                                VITE_ANALYSIS_API_BASE_URL=api + "/api/v1")
                with service(["node", "--input-type=module", "-e", VITE], ui_port, vite_env):
                    page = browser.new_page(locale="zh-CN", viewport={"width": 1600, "height": 1000},
                                            service_workers="block")
                    try:
                        exercise(page, web, api, None if mock else key)
                    finally:
                        page.context.close()
            browser.close()


if __name__ == "__main__":
    main()
