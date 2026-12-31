"""Isolated synthetic API-key fallback regression. No call reaches an AI provider or helper."""
import argparse
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("--origin", default="http://127.0.0.1:4278")
origin = parser.parse_args().origin.rstrip("/")
assert urlparse(origin).hostname in ("localhost", "127.0.0.1")

def pdf(name):
    return {"name": name, "mimeType": "application/pdf", "buffer": b"%PDF-1.7\nfixture\n%%EOF"}

with sync_playwright() as automation:
    browser = automation.chromium.launch(channel="chrome")
    page = browser.new_page(locale="zh-CN")
    page.set_default_timeout(8000)
    errors, calls, pending = [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())

    def hold(route):
        calls.append(route.request.post_data_json)
        pending.append(route)
    page.route("**/api/ai/plan", hold)
    page.goto(origin + "/#/projects")
    files = page.locator(".in-drop input")
    files.set_input_files([pdf("a.pdf"), pdf("b.pdf"), {"name": "old.txt", "mimeType": "text/plain", "buffer": b"old notes"}])
    toggle = page.locator(".in-key-path summary")
    toggle.click()
    key = page.locator(".in-start input[type=password]")
    key.fill("synthetic")
    start = page.locator(".in-start button[type=submit]")
    expect(start).to_be_disabled()
    expect(page.locator(".in-key-path [role=alert]")).to_be_visible()
    page.locator(".in-files button").filter(has_text="a.pdf").click()
    expect(start).to_be_enabled()
    key.press("Enter")
    expect(start).to_be_enabled()
    assert not calls
    with page.expect_request("**/api/ai/plan"):
        start.click()
    toggle.click()
    expect(page.locator(".pr-fem-intake")).to_be_visible()
    assert len(calls) == 1 and calls[0]["pdf"]["name"] == "b.pdf" and calls[0]["provider"] == "gemini"
    pending[0].fulfill(json={"plan": "stale", "model": "mock", "reviewItems": []})
    toggle.click()
    expect(key).to_have_value("")
    expect(page.locator(".pr-ai-result")).to_have_count(0)
    files.set_input_files({"name":"bad.pdf", "mimeType":"application/pdf", "buffer": b"not pdf"})
    expect(page.locator(".in-files button")).to_have_count(0)
    expect(page.locator(".in-start textarea")).to_have_value("")
    expect(start).to_be_disabled()
    assert not errors and len(calls) == 1, errors
    print("PASS multiple PDFs blocked, explicit submit, path switch cancels stale plan, invalid replacement clears old documents")
    browser.close()
