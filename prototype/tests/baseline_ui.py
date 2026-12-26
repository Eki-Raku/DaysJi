"""Same-input baseline captures. Run after build with a screenshot directory argument."""
import json
import sys
from datetime import date, timedelta
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
import mobile_ui as ui
from mobile_ui import ACTIVE, button, open_app
from mobile_experience import BRIDGE, queue, ok


def capture(browser, output, before):
    today = date.today()
    panel_id = ACTIVE
    entries = [dict(id="plain", text="给阳台的薄荷换了盆", date=str(today), time="09:10", tags=[], object="", action="")]
    for n in (1, 2, 3):
        entries.append(dict(entries[0], id=str(n), date=f"{today.year - 1}-{n:02}-09", tags=["花园"],
                            important=True, text="阳台的薄荷长出了新叶子，趁天气转暖把它搬到光照更好的窗边，留下一张春天的记录。"))
    plans = [dict(id=str(n), title=title, due=str(today + timedelta(days=n)), mode="滚动", n=90, unit="天",
                  anchor=str(today - timedelta(days=90)), object="", action="")
             for n, title in ((0, "更换净水器滤芯"), (4, "阳台绿植追肥"), (8, "清洗空调滤网"))]
    output.mkdir(parents=True, exist_ok=True)

    def shot(name):
        page.wait_for_timeout(420)
        page.screenshot(path=output / f"{name}.png", animations="disabled")
        assert not page.page_errors(), page.page_errors()
        print(name, page.viewport_size, flush=True)

    page = open_app(browser, entries, 393, 852)
    page.emulate_media(reduced_motion="reduce")
    panel = page.locator(panel_id)
    shot("category")
    button(page, "搜索").tap()
    panel.locator("input[type=search]").first.fill("日常" if before else "未分类")
    if not before:
        expect(panel.get_by_text(entries[0]["text"], exact=True)).to_be_visible()
    shot("search")
    assert page.evaluate("window.daysjiBack()")
    button(page, "大事记").tap()
    expect(page.locator(".issue-index")).to_be_visible()
    shot("digest")
    page.context.close()
    page = open_app(browser, entries, 320, 640, theme="深色")
    page.emulate_media(reduced_motion="reduce")
    shot("compact")
    if not before:
        button(page, "显示周一").tap()
        expect(page.locator(".dates.week button").first).to_be_in_viewport(ratio=0.98)
        shot("monday")
    button(page, "选择日期").tap()
    expect(page.locator(".dates.month")).to_be_visible()
    shot("calendar")
    page.context.close()
    page = open_app(browser, entries, 393, 852, plans=plans)
    page.emulate_media(reduced_motion="reduce")
    button(page, "提醒").tap()
    button(page, "确认完成").first.wait_for()
    shot("plans")
    button(page, "确认完成").first.tap()
    panel = page.locator(panel_id)
    expect(panel.locator(".note").first).to_be_visible()
    if not before:
        assert panel.locator(".next-due strong").evaluate("e => e.getClientRects().length === 1")
    shot("confirm")
    button(panel, "确认完成").tap()
    expect(panel).to_have_count(0)
    if not before:
        expect(page.get_by_text("3 项未到期")).to_be_visible()
    shot("next")
    page.context.close()

    channel = dict(id="sample", name="演示渠道", base="https://model.invalid/v1", model="vision", key="fixture")
    page = open_app(browser, [], 393, 852, dict(allowed=True, active="sample", items=[channel]))
    page.evaluate(BRIDGE, "android")
    panel = page.locator(panel_id)
    button(page, "记一条").tap()
    button(page, "照片识别").tap()
    paper = page.evaluate("document.createElement('canvas').toDataURL()")
    queue(page, "scan", ok(dict(image=paper, lines=["去河边跑步"])))
    button(panel, "从相册选择").tap()
    button(panel, "通过").wait_for()
    shot("ocr")
    page.context.close()


if __name__ == "__main__":
    if len(sys.argv) > 2:
        ui.HTML = Path(sys.argv[2]).resolve()
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        capture(b, Path(sys.argv[1]), "--before" in sys.argv)
        b.close()
