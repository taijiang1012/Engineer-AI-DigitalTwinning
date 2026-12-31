"""Isolated local Chrome tests for the three-page site: home, modeling workspace and examples."""
from pathlib import Path
from urllib.parse import urlparse
import argparse
import json
import re

from playwright.sync_api import expect, sync_playwright


def downloaded(page, locator):
    with page.expect_download() as download:
        locator.click()
    return json.loads(Path(download.value.path()).read_text())


def upload(locator, data):
    locator.set_input_files({
        "name": "bridge.json", "mimeType": "application/json",
        "buffer": json.dumps(data).encode(),
    })


def no_overflow(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), page.url


def nav(page, name):
    page.locator(".tw-sidebar nav button").filter(has_text=name).first.click()


def block(page, name):
    page.locator(".tw-blocks button").filter(has_text=name).first.click()


def answer_all(page):
    block(page, "需要你决定的问题")
    questions = page.locator("form.tw-question")
    while questions.count():
        before = questions.count()
        questions.first.locator(".tw-secondary").click()
        if before <= 3:
            expect(questions).to_have_count(before - 1)


def approve(page, note):
    block(page, "下一步")
    review = page.locator("#tw-model-review")
    review.locator("textarea").fill(note)
    review.locator(".tw-ack input").check()
    review.locator(".tw-primary").click()
    expect(review).to_contain_text("本轮模型核对已记录")


def navigation(page, origin):
    for width in [1440, 390]:
        page.set_viewport_size({"width": width, "height": 850})
        page.goto(origin + "/#/")
        if width < 500:
            page.locator("#wb-menu").click()
        links = page.locator("#wb-links a")
        expect(links).to_have_text(["首页", "建模工作台", "实例"])
        no_overflow(page)
        page.goto(origin + "/#/examples")
        page.get_by_role("link", name="打开九构件示例").click()
        expect(page.locator(".in-list button")).to_have_count(9)
        expect(page).to_have_url(re.compile(r"#/projects$"))
        expect(page.get_by_role("heading", name="开始建模", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name=re.compile("^我的模型"))).to_be_visible()
        expect(page.locator(".pr-open-bar")).to_be_visible()
        expect(page.locator(".pr-advanced")).to_have_count(0)
        page.locator(".pr-goal input").last.check()
        expect(page.locator(".pr-goal")).to_contain_text("核对传感器测点")
        no_overflow(page)
        page.reload()
        expect(page.get_by_role("button", name="试用九构件示例")).to_be_visible()
        expect(page.locator(".in-list button")).to_have_count(0)
        no_overflow(page)
    print("PASS desktop/mobile header, one-time sample and workspace start page", flush=True)


def sections(page, origin):
    page.goto(origin + "/#/projects")
    page.get_by_role("button", name="试用九构件示例").click()
    page.locator(".in-list button").filter(has_text="G1").click()
    expect(page.get_by_label("G1 section", exact=True)).to_have_value("i")
    page.get_by_label("G1 section", exact=True).select_option("box")
    web = page.get_by_label("G1 web", exact=True)
    web.fill("")
    expect(page.locator(".in-confirm input")).to_be_disabled()
    web.fill("0.4")
    expect(page.locator(".in-confirm input")).to_be_disabled()
    web.fill("0.08")
    page.locator(".in-confirm input").check()
    page.locator(".in-confirm button").click()
    page.locator(".tw-components button").filter(has_text="G1").click()
    expect(page.locator(".tm-sec-piece")).to_have_count(4)
    page.locator("#ti-G1-width").fill("0.1")
    expect(page.locator(".ti-apply-actions button").first).to_be_disabled()
    page.locator(".ti-apply-actions button").last.click()
    page.locator(".tw-components button").filter(has=page.get_by_text("B1", exact=True)).click()
    expect(page.locator(".tm-sec-core")).to_have_count(1)
    nearby = page.locator(".tw-bearing-review button")
    expect(nearby).to_have_count(2)
    expect(nearby.first).to_contain_text("G1齐平")
    expect(nearby.last).to_contain_text("P1齐平")
    nearby.first.click()
    expect(page.locator(".tm-sec-piece")).to_have_count(4)
    data = downloaded(page, page.get_by_role("button", name="导出模型", exact=True))
    assert data["components"][2]["section"]["web"] == 0.08
    with page.expect_download() as download:
        page.get_by_role("button", name="GLB", exact=True).click()
    glb = Path(download.value.path()).read_bytes()
    model = json.loads(glb[20:20 + int.from_bytes(glb[12:16], "little")])
    groups = {n["name"]: n for n in model["nodes"] if "componentId" in n.get("extras", {})}
    assert len(groups["G1"]["children"]) == 4 and len(groups["B1"]["children"]) == 3
    page.locator(".tw-back").click()
    upload(page.locator(".pr-side .pr-dropzone input"), data)
    page.locator(".tw-components button").filter(has_text="G1").click()
    expect(page.locator(".tm-sec-piece")).to_have_count(4)
    print("PASS section thickness guards, box girder, bearing neighbours, GLB groups and JSON round trip", flush=True)


def intake(page, origin):
    from io import BytesIO
    from zipfile import ZipFile
    from xml.sax.saxutils import escape

    # Build a tiny single-sheet workbook locally. The deliberately missing Y value must be supplied.
    book = BytesIO()
    rows = [
        ["id", "kind", "x_m", "y_m", "z_m", "length_m", "width_m", "height_m", "material", "elasticModulus_MPa", "density_kg/m3", "poisson"],
        ["G1", "girder", "123", "9", "-2", "24", "1", "1.5", "C50", "34500", "2500", "0.2"],
        ["G10", "girder", "123", "", "2", "24", "1", "1.5", "C50", "34500", "2500", "0.2"],
    ]
    with ZipFile(book, "w") as z:
        ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        z.writestr("xl/workbook.xml", f'<workbook xmlns="{ns}" xmlns:r="{rel}"><sheets><sheet name="Bridge" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        xml = ""
        for i, row in enumerate(rows, 1):
            xml += f'<row r="{i}">' + ''.join(f'<c r="{chr(65+j)}{i}" t="inlineStr"><is><t>{escape(s)}</t></is></c>' for j, s in enumerate(row) if s) + '</row>'
        z.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{ns}"><sheetData>{xml}</sheetData></worksheet>')

    page.goto(origin + "/#/projects")
    files = page.locator(".in-drop input")
    files.set_input_files({"name": "bridge.xlsx", "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "buffer": book.getvalue()})
    expect(page.locator(".in-files")).to_contain_text("bridge.xlsx")
    page.locator(".in-start button[type=submit]").click()
    expect(page.locator(".in-confirm input")).to_be_disabled()
    page.locator(".in-list button").last.click()
    expect(page.get_by_label("G10 y", exact=True)).to_have_attribute("aria-invalid", "true")
    page.get_by_label("G10 y", exact=True).fill("9")
    page.locator(".in-confirm input").check()
    page.locator(".in-confirm button").click()
    expect(page.locator(".m-id-label:visible")).to_have_count(2)
    page.locator(".m-id-label").filter(has_text="G10").click()
    expect(page.locator(".tw-model-view header")).to_contain_text("G10")
    page.locator(".tw-model-view footer button").click()
    field = page.locator("#tw-prompt")
    expect(field).to_be_focused()
    field.fill("G1 高度改为 1.8 米")
    send = page.locator(".tw-assistant form button")
    send.click()
    expect(page.locator(".tw-chat")).to_contain_text("其他构件编号")
    expect(page.locator(".tw-proposal")).to_have_count(0)
    field.fill("把 G10 的高度改为 1.8 米")
    send.click()
    expect(page.locator(".tw-proposal")).to_contain_text("1.5 → 1.8")
    changes = page.locator(".tm-bridge-changes")
    expect(changes.locator("button")).to_have_count(0)
    expect(page.locator("#ti-G10-height")).to_have_value("1.5")
    page.locator(".tw-proposal .tw-primary").click()
    expect(page.locator("#ti-G10-height")).to_have_value("1.8")
    page.locator(".tw-model-diff input").check()
    expect(page.locator(".m-id-label.is-preview")).to_contain_text("G10")
    page.reload()
    expect(page.locator("#ti-G10-height")).to_have_value("1.8")
    page.locator(".tw-components button").filter(has=page.get_by_text("G1", exact=True)).click()
    expect(page.locator("#ti-G1-height")).to_have_value("1.5")
    changes.locator("summary").click()
    expect(changes.locator("button")).to_have_count(1)
    expect(changes.locator("button code")).to_have_text("G10")
    changes.locator("button").click()
    expect(page.locator(".tw-model-diff")).to_contain_text("1.5 → 1.8")
    expect(page.locator("#ti-G10-height")).to_have_value("1.8")
    print("PASS applied-only bridge changes, reload and jump from G1 to G10", flush=True)
    first = downloaded(page, page.get_by_role("button", name="导出初版", exact=True))
    last = downloaded(page, page.get_by_role("button", name="导出模型", exact=True))
    assert first["components"][0] == last["components"][0]
    assert first["components"][1]["parameters"]["height"] == 1.5
    assert last["components"][1]["parameters"]["height"] == 1.8
    assert last["intake"]["parts"][1]["edited"] == ["y"]
    with page.expect_download() as download:
        page.get_by_role("button", name="GLB", exact=True).click()
    glb = Path(download.value.path()).read_bytes()
    assert glb[:4] == b"glTF" and glb[16:20] == b"JSON"
    model = json.loads(glb[20:20 + int.from_bytes(glb[12:16], "little")])
    nodes = {n["name"]: n for n in model["nodes"] if "name" in n}
    assert nodes["G10"]["translation"] == [123, 9, 2]
    assert nodes["G1"]["extras"]["componentId"] == "G1"
    assert len(model["meshes"]) == 2
    page.locator(".tw-back").click()
    upload(page.locator(".pr-side .pr-dropzone input"), last)
    expect(page.locator(".tw-model-view header")).to_contain_text("G1")
    page.locator(".tw-components button").last.click()
    expect(page.locator("#ti-G10-height")).to_have_value("1.8")
    assert [(c["id"], c["x"], c["y"], c["z"]) for c in last["components"]] == [("G1", 123, 9, -2), ("G10", 123, 9, 2)]
    print("PASS XLSX, missing Y, clickable off-origin IDs, G1/G10 isolation, preview, overlay, persistence, GLB and JSON reimport", flush=True)

    # Combine a PDF, a TXT and a schedule. Treat AI coordinates as suggestions only.
    parts = first["components"]
    parts[0]["x"] = 124
    requests = []

    def plan(route):
        requests.append(route.request.post_data_json)
        route.fulfill(json={"model": "mock", "plan": "Check sheet 2", "reviewItems": ["G10 · 核实支座"],
                            "incomplete": False, "modelDraft": {"components": parts}})
    page.route("**/api/ai/plan", plan)
    page.goto(origin + "/#/projects")
    files.set_input_files([
        {"name": "drawing.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.7\nfixture\n%%EOF"},
        {"name": "notes.txt", "mimeType": "text/plain", "buffer": b"Check supports"},
        {"name": "bridge.csv", "mimeType": "text/csv", "buffer": "\n".join(",".join(row) for row in rows).encode()},
    ])
    page.locator(".in-key-path summary").click()
    page.locator(".in-start input[type=password]").fill("synthetic-only")
    page.locator(".in-start button[type=submit]").click()
    expect(page.locator(".in-questions")).to_contain_text("x=124")
    assert requests[0]["pdf"]["name"] == "drawing.pdf" and "Check supports" in requests[0]["description"] and "G10" in requests[0]["description"]
    expect(page.get_by_label("G1 x", exact=True)).to_have_value("123")
    page.locator(".in-list button").last.click()
    page.get_by_label("G10 y", exact=True).fill("9")
    page.locator(".in-questions input").first.fill("查阅图纸 2")
    page.locator(".in-confirm input").check()
    page.locator(".in-confirm button").click()
    record = downloaded(page, page.locator(".tw-export"))
    assert record["task"]["reviewAnswers"][0] == "查阅图纸 2"
    assert "synthetic-only" not in json.dumps(record)
    assert record["components"][0]["x"] == 123
    assert record["components"][1]["y"] == 9
    page.locator(".tw-statusbar button").click()
    expect(page.locator("form.tw-question").first).to_be_visible()
    assert page.locator("form.tw-question").count() <= 3
    block(page, "下一步")
    review = page.locator("#tw-model-review")
    review.locator("textarea").fill("Model test")
    review.locator(".tw-ack input").check()
    expect(review.locator(".tw-primary")).to_be_disabled()
    answer_all(page)
    expect(page.locator(".tw-answered summary")).to_be_visible()
    block(page, "下一步")
    review.locator(".tw-ack input").check()
    expect(review.locator(".tw-primary")).to_be_enabled()
    print("PASS combined PDF/TXT/CSV request, simulated AI conflicts, table priority, open questions and approval gate", flush=True)

    page.goto(origin + "/#/projects")
    files.set_input_files({"name": "drawing.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.7\nfixture\n%%EOF"})
    page.locator(".in-key-path summary").click()
    page.locator(".in-start input[type=password]").fill("synthetic-only")
    page.locator(".in-start button[type=submit]").click()
    expect(page.locator(".in-list button")).to_have_count(2)
    expect(page.get_by_label("G1 x", exact=True)).to_have_value("124")
    page.locator(".in-confirm input").check()
    page.locator(".in-confirm button").click()
    expect(page.locator(".tw-scene canvas")).to_be_visible()
    page.locator(".tw-assistant select").select_option("gpt-5-mini")
    page.locator(".tw-assistant input[type=password]").fill("synthetic-only")
    targets = []

    def assistant(route):
        body = route.request.post_data_json
        targets.append(json.loads(body["messages"][-1]["content"]))
        answer = {"componentId": "G10" if len(targets) == 1 else "G1", "changes": {"width": 1.25}, "message": "Preview"}
        route.fulfill(json={"choices": [{"message": {"content": json.dumps(answer)}}]})
    page.route("https://api.openai.com/v1/chat/completions", assistant)
    field.fill("宽度改为 1.25 米")
    send.click()
    expect(page.locator(".tw-chat")).to_contain_text("编号与当前选择不一致")
    expect(page.locator(".tw-proposal")).to_have_count(0)
    field.fill("宽度改为 1.25 米")
    send.click()
    expect(page.locator(".tw-proposal")).to_contain_text("1.25")
    assert targets[1]["componentId"] == "G1" and targets[1]["taskContext"]["centreMetresBeforeOffsets"]["x"] == 124
    page.locator(".tw-proposal .tw-primary").click()
    expect(page.locator("#ti-G1-width")).to_have_value("1.25")
    print("PASS PDF-only mock, per-component AI context and rejection of incorrectly targeted proposals", flush=True)


def engineering(page, origin):
    page.goto(origin + "/")
    page.get_by_role("link", name="开始建模").first.click()
    expect(page).to_have_url(re.compile(r"#/projects$"))
    # A plan without a usable part list shows the draft and its open items, nothing else.
    page.route("**/api/ai/plan", lambda route: route.fulfill(json={
        "model": "fixture", "incomplete": False, "plan": "Draft for review",
        "reviewItems": ["Verify the support type."],
    }))
    page.locator(".in-ai-toggle input").check()
    plan = page.locator(".pr-ai")
    plan.locator(".in-key-path summary").click()
    plan.locator("input[type=password]").fill("fixture-only")
    plan.locator("textarea").fill("Single beam")
    plan.locator("button[type=submit]").click()
    expect(plan.locator(".pr-ai-result")).to_contain_text("Draft for review")
    expect(plan.locator(".pr-ai-result")).to_contain_text("Verify the support type.")
    expect(plan.locator(".pr-ai-result button")).to_have_count(0)
    project = downloaded(page, page.locator(".pr-template"))
    girder = next(item for item in project["components"] if item["kind"] == "girder")
    girder.update(id="USERG1", name="Custom girder", x=0, z=0, materialConfirmed=True)
    girder["parameters"].update(length=12, width=0.4, height=0.8, elasticModulus=30000)
    module = page.locator(".pr-side .pr-dropzone input")
    upload(module, {"components": [girder, girder]})
    expect(page.locator(".pr-error")).to_be_visible()
    page.locator(".pr-goal input").last.check()
    page.locator("#pr-project-name").fill("Custom 12m beam")
    upload(module, {"components": [girder], "length": 12, "structure": "girder"})
    expect(page.locator("#tw-model-review")).to_be_visible()
    path = page.url
    expect(page.locator(".tw-scene")).to_have_count(0)
    expect(page.locator("#tw-inspector")).to_have_count(0)
    page.locator(".tw-model-summary button").click()
    expect(page.locator(".tw-model-tag")).to_contain_text("1 个构件")
    expect(page.locator(".tw-scene canvas")).to_be_visible()
    expect(page.locator("#ti-USERG1-height")).to_have_value("0.8")
    block(page, "模型检查")
    expect(page.locator("#tw-checks")).to_be_visible()
    nav(page, "总览")
    expect(page.locator("#tw-checks")).to_have_count(0)
    block(page, "下一步")
    page.get_by_role("link", name="查看建模过程").click()
    expect(page).to_have_url(re.compile("/assembly$"))
    expect(page.locator(".m-project")).to_contain_text("Custom 12m beam")
    page.goto(path)
    nav(page, "分析结果")
    expect(page.locator(".tw-analysis-gate")).to_be_visible()
    expect(page.locator(".fe-primary")).to_be_disabled()
    nav(page, "校准")
    expect(page.locator(".tw-sidebar nav button[aria-current=page]")).to_contain_text("总览")
    approve(page, "Check a single rectangular beam.")
    page.reload()
    expect(page.locator(".tw-start-calibration")).to_be_visible()
    page.locator(".tw-start-calibration").click()
    expect(page).to_have_url(re.compile(r"#/calibration\?project=PRJ-"))
    page.goto(path)
    expect(page.locator(".tw-start-analysis")).to_be_visible()
    nav(page, "模型")
    page.locator("#tw-prompt").fill("高度改为 1.6 米")
    page.get_by_role("button", name="发送任务指令").click()
    expect(page.locator(".tw-proposal")).to_be_visible()
    expect(page.locator("#ti-USERG1-height")).to_have_value("0.8")
    page.locator(".tw-proposal .tw-primary").click()
    expect(page.locator("#ti-USERG1-height")).to_have_value("1.6")
    # A changed model needs a new review.
    expect(page.locator(".tw-statusbar button")).to_be_visible()
    record = downloaded(page, page.locator(".tw-export"))
    assert record["session"]["components"][0]["id"] == "USERG1"
    assert record["session"]["components"][0]["parameters"]["height"] == 1.6
    assert len(record["task"]["decisions"]) == 1 and record["task"]["decisions"][0]["revision"] == 0
    nav(page, "记录")
    expect(page.locator(".tw-decisions article")).to_have_count(1)
    expect(page.locator(".tw-decisions")).to_contain_text("历史记录")
    block(page, "修改记录")
    page.locator(".ch-undo-button").click()
    nav(page, "模型")
    expect(page.locator("#ti-USERG1-height")).to_have_value("0.8")
    print("PASS plan without parts, custom geometry, duplicate guard, model gate, calibration goal, AI edit, export and undo", flush=True)


def assembly(page, origin):
    # The replay is reached from 观看建模过程 (examples) or 查看建模过程 (总览 下一步);
    # only the example starts from an empty session, so it carries the pause/reload checks.
    page.goto(origin + "/#/examples")
    page.get_by_role("button", name="观看建模过程").click()
    expect(page).to_have_url(re.compile(r"#/modeling/uiuc-hydrosystems/assembly$"))
    page.get_by_role("button", name="开始分析与组装").click()
    page.get_by_role("button", name="暂停处理").click()
    page.reload()
    page.get_by_role("button", name="继续处理").click()
    expect(page.locator(".m-run-title")).to_contain_text("模型已就绪", timeout=30000)
    page.goto(origin + "/#/modeling/uiuc-hydrosystems")
    expect(page.locator(".tw-statusbar")).to_be_visible()
    expect(page.locator(".tw-components button").filter(has=page.get_by_text("H-N5", exact=True))).to_have_count(1)
    assert page.locator(".tw-components button").count() > 20
    print("PASS UIUC assembly replay, pause, reload, resume and return to the workspace", flush=True)


def examples(page, origin):
    for width in [1440, 390]:
        page.set_viewport_size({"width": width, "height": 850})
        page.goto(origin + "/#/")
        expect(page.get_by_role("link", name="开始建模")).to_have_attribute("href", "#/projects")
        expect(page.get_by_role("link", name="查看实例")).to_have_attribute("href", "#/examples")
        no_overflow(page)
        for gone in ["comparison", "cobuild"]:
            page.goto(origin + "/#/" + gone)
            expect(page).to_have_url(re.compile(r"#/$"))
        page.get_by_role("link", name="查看实例").click()
        expect(page).to_have_url(re.compile(r"#/examples$"))
        card = page.locator(".ex-featured")
        expect(card).to_be_visible()
        expect(card.locator(".ex-scene canvas")).to_be_visible()
        no_overflow(page)
    page.set_viewport_size({"width": 1440, "height": 900})
    page.get_by_role("button", name="打开实例").click()
    expect(page).to_have_url(re.compile(r"#/modeling/uiuc-hydrosystems"))
    expect(page.locator(".tw-scene canvas")).to_be_visible()
    page.locator(".tw-components button").filter(has=page.get_by_text("H-N5", exact=True)).click()
    expect(page.locator("#tw-inspector")).to_contain_text("H-N5")
    nav(page, "资料")
    block(page, "信息检查清单")
    expect(page.locator(".tw-checklist li")).to_have_count(5)
    block(page, "各构件的资料信息")
    sheet = page.locator(".tw-sheet")
    expect(sheet.locator("tbody tr").filter(has=page.get_by_text("H-N5", exact=True))).to_have_count(1)
    assert sheet.locator(".tw-tag-estimated").count() >= 1
    expect(sheet.locator(".tw-tag-estimated").first).to_have_text("框架估算")
    for width in [1440, 390]:
        page.set_viewport_size({"width": width, "height": 850})
        no_overflow(page)
    page.set_viewport_size({"width": 1440, "height": 900})
    sheet.get_by_role("button", name="H-N5", exact=True).click()
    expect(page.locator(".tw-sidebar nav button[aria-current=page]")).to_contain_text("模型")
    expect(page.locator("#tw-inspector")).to_contain_text("H-N5")
    nav(page, "总览")
    block(page, "需要你决定的问题")
    assert page.locator("form.tw-question").count() <= 3
    block(page, "建模进度")
    expect(page.locator(".tw-steps li")).to_have_count(7)
    nav(page, "分析结果")
    expect(page.locator(".tw-analysis-gate")).to_be_visible()
    nav(page, "校准")
    answer_all(page)
    approve(page, "Check UIUC import for numerical regression only.")
    page.locator(".tw-start-analysis").click()
    page.locator(".fe-grid form .fe-text").last.click()
    with page.expect_download() as job:
        page.locator(".m-abaqus .m-button.primary").click()
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "public" / "abaqus"))
    from run_smartbridge import read_job
    params = read_job(job.value.path())[2]
    assert len(json.loads(job.value.path().read_text())["components"]) == 41
    assert "c_n_point1_y" in params and abs(params["h_n1_width"] - 0.0381) < 1e-6
    page.keyboard.press("Escape")
    for check in page.locator(".fe-check input").all():
        check.check()
    page.locator(".fe-primary").click()
    expect(page.locator(".fe-current .fe-run-data")).to_be_visible()
    for width in (390, 1440):
        page.set_viewport_size({"width": width, "height": 900})
        no_overflow(page)
    page.locator(".tw-review textarea").fill("Only the selected member was solved.")
    page.locator(".tw-review .tw-primary").click()
    page.reload()
    expect(page.locator(".tw-review")).to_contain_text("本轮结果查阅已记录")
    page.locator(".fe-grid input[type=number]").fill("12")
    expect(page.locator(".tw-stale")).to_be_visible()
    expect(page.locator(".tw-review")).to_have_count(0)
    print("PASS UIUC 41-part Abaqus job, beam solve, review, reload and load change", flush=True)
    page.goto(origin + "/#/examples")
    page.get_by_role("button", name="观看建模过程").click()
    expect(page).to_have_url(re.compile(r"#/modeling/uiuc-hydrosystems/assembly$"))
    print("PASS home buttons, removed routes, UIUC example card, sources tags, model, overview, analysis gate and replay", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", default="http://127.0.0.1:4174")
    flows = ["navigation", "sections", "intake", "engineering", "assembly", "examples"]
    parser.add_argument("--only", choices=flows)
    args = parser.parse_args()
    assert urlparse(args.origin).hostname in ("127.0.0.1", "localhost")
    with sync_playwright() as automation:
        browser = automation.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        try:
            for check in [navigation, sections, intake, engineering, assembly, examples]:
                if args.only and check.__name__ != args.only:
                    continue
                page = browser.new_page(locale="zh-CN", viewport={"width":1440, "height":900})
                page.set_default_timeout(12000)
                page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(
                    (args.origin + "/", "blob:", "data:")) else route.abort())
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                try:
                    check(page, args.origin)
                    assert not errors, errors
                except Exception:
                    print("Browser errors", errors, page.url, page.locator("body").inner_text()[:1600])
                    raise
                finally:
                    page.close()
        finally:
            browser.close()
