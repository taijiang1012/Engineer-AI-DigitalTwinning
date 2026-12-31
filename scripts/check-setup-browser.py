#!/usr/bin/env python3
"""Headless Playwright check for #/setup (and first-time entry pages) with mocked 127.0.0.1 helper routes.

Safety: never calls the real helpers on ports 8789 or 8790. All requests to
127.0.0.1 and the production site origin are intercepted by Playwright routes.
"""

from __future__ import annotations

import json
import mimetypes
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / ".verify" / "dist-tmp"
SHOT_DIR = ROOT / ".verify" / "setup-shots"
SITE_ORIGIN = "https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site"
HELPER_ORIGIN = "http://127.0.0.1:8789"
BUILD = "2026.12.31.1"

MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


def serve_dist(route):
    url = route.request.url
    rel = url.removeprefix(SITE_ORIGIN).split("?", 1)[0].split("#", 1)[0].lstrip("/")
    if not rel:
        rel = "index.html"
    path = (DIST_DIR / rel).resolve()
    if not str(path).startswith(str(DIST_DIR.resolve())) or not path.is_file():
        path = DIST_DIR / "index.html"
    ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    route.fulfill(status=200, content_type=ctype, body=path.read_bytes())


def mock_helper(mode: str):
    def handler(route):
        url = route.request.url
        headers = {
            "Access-Control-Allow-Origin": SITE_ORIGIN,
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        }
        if route.request.method == "OPTIONS":
            route.fulfill(status=204, headers=headers, body="")
            return
        if not url.startswith(HELPER_ORIGIN):
            route.abort()
            return
        if mode == "missing":
            route.abort("connectionrefused")
            return
        path = url.removeprefix(HELPER_ORIGIN).split("?", 1)[0]
        if path == "/assistant/info":
            route.fulfill(status=200, headers=headers, content_type="application/json", body=json.dumps({"version": 2, "build": BUILD}))
        elif path == "/assistant/pair":
            if mode == "pairing":
                # Keep the request pending so the screenshot captures the "click Allow" state.
                return
            route.fulfill(status=200, headers=headers, content_type="application/json", body=json.dumps({"ok": True}))
        elif path == "/assistant/tools":
            claude_state = "signedOut" if mode == "claude_wait" else "ready"
            route.fulfill(
                status=200,
                headers=headers,
                content_type="application/json",
                body=json.dumps({
                    "machine": "TEST-MACHINE",
                    "python": "3.11",
                    "abaqus": True,
                    "claude": claude_state,
                    "codex": "missing",
                    "build": BUILD,
                }),
            )
        elif path == "/assistant/claude/login":
            route.fulfill(status=200, headers=headers, content_type="application/json", body=json.dumps({"ok": True}))
        elif path == "/assistant/setup":
            if mode == "installing":
                comps = [
                    {"id": "python", "state": "ready", "version": "3.11.9", "detail": None, "repairable": True},
                    {"id": "pymupdf", "state": "installing", "version": None, "detail": "Installing wheel", "repairable": True},
                    {"id": "bash", "state": "ready", "version": "5.2", "detail": None, "repairable": True},
                    {"id": "claude", "state": "missing", "version": None, "detail": None, "repairable": True},
                    {"id": "plugin", "state": "missing", "version": None, "detail": None, "repairable": True},
                ]
                route.fulfill(status=200, headers=headers, content_type="application/json", body=json.dumps({"running": True, "components": comps}))
                return
            comps = [
                {"id": "python", "state": "ready", "version": "3.11.9", "detail": None, "repairable": True},
                {"id": "pymupdf", "state": "ready", "version": "1.24.0", "detail": None, "repairable": True},
                {"id": "bash", "state": "ready", "version": "5.2", "detail": None, "repairable": True},
                {"id": "claude", "state": "ready", "version": "2.1.0", "detail": None, "repairable": True},
                {
                    "id": "plugin",
                    "state": "needs_file" if mode == "needs_file" else "ready",
                    "version": None if mode == "needs_file" else "1.0.0",
                    "detail": "Automatic download temporarily unavailable" if mode == "needs_file" else None,
                    "repairable": True,
                },
            ]
            route.fulfill(status=200, headers=headers, content_type="application/json", body=json.dumps({"running": False, "components": comps}))
        elif path == "/assistant/claude/selftest":
            route.fulfill(
                status=200,
                headers=headers,
                content_type="application/json",
                body=json.dumps({"agent": "claude", "ok": True, "seconds": 1.2, "version": "2.1.0"}),
            )
        else:
            route.fulfill(status=404, headers=headers, content_type="application/json", body=json.dumps({"error": "Not found"}))

    return handler


def run_case(
    browser,
    name: str,
    ua: str,
    platform: str,
    width: int,
    height: int,
    mode: str,
    *,
    route_hash: str = "#/setup",
    lang: str = "zh-CN",
    theme: str = "light",
):
    context = browser.new_context(user_agent=ua, viewport={"width": width, "height": height})
    context.add_init_script(
        f"""
        Object.defineProperty(navigator, 'platform', {{ get: () => {json.dumps(platform)} }});
        localStorage.setItem('smartbridge.theme', {json.dumps(theme)});
        localStorage.setItem('smartbridge.language', {json.dumps(lang)});
        """
    )
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(f"{SITE_ORIGIN}/**", serve_dist)
    page.route("http://127.0.0.1:*/**", mock_helper(mode))
    page.goto(f"{SITE_ORIGIN}/{route_hash}", wait_until="domcontentloaded")
    if route_hash == "#/setup":
        if mode == "missing":
            page.wait_for_selector(".su-stage h2", timeout=10000)
            page.wait_for_timeout(400)
            if "mac" in name:
                assert page.locator("#su-mac-cmd").count() == 1, f"{name}: Mac command box missing"
            else:
                assert page.get_by_text("Enable-Modeling.cmd").count() >= 1, f"{name}: Windows installer text missing"
        elif mode == "pairing":
            page.wait_for_selector(".su-waiting", timeout=10000)
            page.wait_for_timeout(300)
        elif mode == "installing":
            page.wait_for_selector(".su-comp-list", timeout=10000)
            page.wait_for_timeout(300)
        elif mode == "needs_file":
            page.wait_for_selector(".su-plugin-box", timeout=10000)
            page.wait_for_timeout(200)
        elif mode == "claude_wait":
            page.get_by_role("button", name="重新打开登录页").wait_for(timeout=10000)
            page.wait_for_timeout(200)
        elif mode == "ready":
            page.wait_for_selector(".su-done", timeout=10000)
            page.wait_for_timeout(200)
    else:
        page.wait_for_selector("main", timeout=10000)
        page.wait_for_timeout(500)

    overflow = page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")
    page.screenshot(path=str(SHOT_DIR / f"{name}.png"), full_page=True)
    context.close()
    assert not errors, f"{name}: page errors: {errors}"
    assert not overflow, f"{name}: horizontal overflow detected at {width}px"
    print(f"ok: {name} ({width}x{height}, {mode}, {lang}, {theme})")


def main() -> int:
    if not DIST_DIR.is_dir():
        print(f"missing {DIST_DIR}; build with: npx vite build --outDir .verify/dist-tmp", file=sys.stderr)
        return 1
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, channel="chrome")
        try:
            # Chinese default shots
            run_case(browser, "mac-1440-install", MAC_UA, "MacIntel", 1440, 900, "missing")
            run_case(browser, "mac-390-install", MAC_UA, "MacIntel", 390, 844, "missing")
            run_case(browser, "win-1440-install", WIN_UA, "Win32", 1440, 900, "missing")
            run_case(browser, "win-390-install", WIN_UA, "Win32", 390, 844, "missing")
            run_case(browser, "zh-1440-pairing", MAC_UA, "MacIntel", 1440, 900, "pairing")
            run_case(browser, "zh-1440-installing", MAC_UA, "MacIntel", 1440, 900, "installing")
            run_case(browser, "zh-1440-claude-wait", MAC_UA, "MacIntel", 1440, 900, "claude_wait")
            run_case(browser, "mac-1440-needs-file", MAC_UA, "MacIntel", 1440, 900, "needs_file")
            run_case(browser, "mac-1440-done", MAC_UA, "MacIntel", 1440, 900, "ready")
            run_case(browser, "mac-1440-dark", MAC_UA, "MacIntel", 1440, 900, "missing", theme="dark")
            # First-time visitor home & projects
            run_case(browser, "zh-1440-home-first", MAC_UA, "MacIntel", 1440, 900, "missing", route_hash="#/")
            run_case(browser, "zh-1440-projects-first", MAC_UA, "MacIntel", 1440, 900, "missing", route_hash="#/projects")
            # One English shot
            run_case(browser, "en-1440-mac-install", MAC_UA, "MacIntel", 1440, 900, "missing", lang="en")
        finally:
            browser.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
