"""Isolated Chrome test. Real local relay, simulated advisor/connector, no physical solver."""
import argparse
import json
import re
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


def connector_build():
    # Follow the shipped helper without executing its startup code or touching a paired machine.
    root = Path(__file__).resolve().parents[1]
    source = (root / "public/abaqus/smartbridge_connector.py").read_text(encoding="utf-8")
    build = re.search(r'^BUILD\s*=\s*"([0-9.]+)"', source, re.MULTILINE)
    assert build, "Missing connector BUILD"
    return build.group(1)


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def upload(field, name, value):
    field.set_input_files({"name": name, "mimeType": "application/json", "buffer": json.dumps(value).encode()})


def export(page, name):
    with page.expect_download() as download:
        button(page, name).click()
    return json.loads(Path(download.value.path()).read_text())


def fit(page):
    for width in (1440, 390):
        page.set_viewport_size({"width": width, "height": 880})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")


def check(browser, base):
    errors, advice, jobs = [], [], []
    build = connector_build()
    case = {"source": "a" * 64, "deck": "test.inp", "materials": {"DECK": 1000}, "mapping": "",
            "channels": ["L", "R"], "pairs": 1, "edgePairs": [[0, 1]], "measured": None,
            "nodes": [{"node": i, "dof": "U3", "instance": ""} for i in [1, 2]]}

    def route_request(route):
        request = route.request
        if request.url.startswith((base + "/", "blob:", "data:")):
            return route.continue_()
        if request.url.startswith(("http://127.0.0.1:8789/", "http://127.0.0.1:8790/")):
            path = urlparse(request.url).path
            if path == "/assistant/tools":
                return route.fulfill(json={"machine": "mock", "codex": "ready", "claude": "missing", "build": build})
            if path == "/calibration/context":
                return route.fulfill(json={"machine": "solver", "abaqus": True, "codex": False,
                                           "claude": False, "case": case})
            if path == "/calibration/advice":
                advice.append(request.post_data_json)
                return route.fulfill(json={"choice": 0, "reason": "Synthetic advice", "watch": "Check MAC"})
            if path == "/calibration/jobs":
                jobs.append(request.post_data_json)
        return route.abort()

    def new_page():
        page = browser.new_page(locale="zh-CN")
        page.set_default_timeout(18000)
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.route("**/*", route_request)
        page.add_init_script("localStorage.setItem('engineer-ai.local-pair.v1', 'fixture')")
        return page

    page, advisor = new_page(), new_page()
    path = "/#/calibration?project=SB-0002"
    page.goto(base + path)
    expect(page.locator(".it-back")).to_have_attribute("href", "#/modeling/SB-0002")
    expect(page.locator(".cb-loop-link")).to_have_attribute("href", "#/advisor?project=SB-0002")
    expect(page.locator(".it-context")).to_contain_text("不会读取工作台三维模型")
    expect(button(page, "运行 Abaqus 基准分析")).to_be_disabled()
    fit(page)
    advisor.goto(base + "/#/advisor?project=SB-0002")
    expect(advisor.locator(".it-advisor > a")).to_have_attribute("href", path[1:])
    button(advisor, "允许并生成一次性配对码").click()
    code = advisor.locator(".it-pair code").inner_text()
    fit(advisor)
    page.locator("details.it-remote > summary").click()
    page.get_by_label("一次性配对码", exact=True).fill(code)
    button(page, "连接 AI").click()
    expect(page.locator(".it-remote")).to_contain_text("另一台电脑已配对", timeout=15000)
    button(page, "启动合成演示").click()
    expect(page.locator(".it-proposal")).to_contain_text("Synthetic advice", timeout=15000)
    assert len(advice) == 1 and advice[0]["context"]["synthetic"]
    button(page, "批准并自动迭代").click()
    expect(page.get_by_role("status")).to_contain_text("合成示例达标", timeout=25000)
    assert len(advice) == 2
    fit(page)
    page.reload()
    expect(page.get_by_role("status")).to_contain_text("合成示例达标")
    record = export(page, "导出校准记录")
    assert record["scope"]["key"] == "standalone:SB-0002" and record["rounds"][-1]["passed"] == 6
    assert code not in json.dumps(record)
    print("PASS cross-browser local relay, simulated advice, approval, six modes, persisted project-specific history")

    page.goto(base + "/#/calibration")
    expect(button(page, "启动合成演示")).to_be_visible()
    measurement = record["input"]["measured"]
    page.locator(".it-offline > summary").click()
    inputs = page.locator(".it-offline input[type=file]")
    upload(inputs.first, "measured.json", measurement)
    upload(inputs.last, "modes.json", record["rounds"][-1]["solution"])
    expect(page.locator(".it-offline [role=status]")).to_contain_text("6/6")
    assert export(page, "下载校准比较")["passed"] == 6
    fit(page)
    upload(inputs.last, "invalid.json", {})
    expect(page.locator(".it-offline [role=alert]")).to_be_visible()
    expect(page.locator(".it-offline [role=status]")).to_have_count(0)
    expect(button(page, "下载校准比较")).to_have_count(0)
    upload(page.locator(".it-setup input[type=file]"), "wrong.json", measurement)
    expect(page.locator(".it-setup [role=alert]")).to_contain_text("实测通道与节点映射不一致")
    page.locator(".it-check input").check()
    expect(button(page, "运行 Abaqus 基准分析")).to_be_disabled()
    assert not jobs and not errors, errors
    print("PASS standalone offline comparison and export, invalid replacement, channel mismatch, no solver submitted")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", default="http://127.0.0.1:4278")
    args = parser.parse_args()
    assert urlparse(args.origin).hostname in ("127.0.0.1", "localhost")
    with sync_playwright() as p:
        chrome = p.chromium.launch(channel="chrome")
        try:
            check(chrome, args.origin)
        finally:
            chrome.close()
