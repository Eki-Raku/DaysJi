"""Offline navigation and recognition regression. Every native call is simulated in memory."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import sys

from playwright.sync_api import expect, sync_playwright

from mobile_experience import BRIDGE, ok, queue
from mobile_ui import ACTIVE, button, open_app


def run(browser):
    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    entry = dict(id="a", text="净水器换芯", date=str(today - timedelta(days=1)), time="09:00",
                 object="净水器", action="换芯", tags=[])
    earlier = dict(entry, id="b", date=str(today - timedelta(days=51)), text="净水器更换滤芯")
    pending = dict(entry, id="c", date="待定", text="未标年份")
    plan = dict(id="p", title="厨房滤芯保养", due=str(today + timedelta(days=7)), anchor=earlier["date"],
                mode="滚动", n=90, unit="天", source="b", completed=["a"], clock="10:00",
                object="净水器", action="换芯")
    page = open_app(browser, [pending, earlier, entry], 393, 852, plans=[plan])
    page.emulate_media(reduced_motion="reduce")
    layer = page.locator(ACTIVE)
    try:
        page.evaluate(BRIDGE, "android")
        page.wait_for_function("window.latestSchedule?.items?.some(i=>i.id.startsWith('p'))")
        target = page.evaluate("window.latestSchedule.items.find(i=>i.id.startsWith('p')).id")
        expect(page.get_by_text(entry["text"], exact=True).first).to_be_visible()
        page.get_by_text(entry["text"], exact=True).first.tap()
        layer.get_by_text("移入私密区", exact=True).tap()
        layer.get_by_text("保留原区计划并解除关联", exact=True).tap()
        expect(layer).to_contain_text("50 天")
        expect(layer).to_contain_text(plan["due"])
        expect(layer).to_contain_text(entry["date"])
        print("转区显示日期、间隔和下期，缺年条目不占据最近位置")
        page.reload()
        button(page, "设置").wait_for()
        page.evaluate(BRIDGE, "android")
        button(page, "记一条").tap()
        button(page, "手动录入").tap()
        field = layer.locator(".composer-textarea")
        field.fill("保存前收到提醒")
        queue(page, "notificationTarget", ok(dict(id=target)))
        page.evaluate("window.dispatchEvent(new Event('daysji-notification'))")
        expect(page.get_by_text("完成编辑后查看提醒", exact=True)).to_be_visible()
        expect(field).to_have_value("保存前收到提醒")
        button(layer, "保存记录").tap()
        expect(layer).to_have_attribute("data-page", "plan")
        expect(layer).to_contain_text(plan["title"])
        print("编辑中点击通知保留原文，保存后进入对应计划")
        button(layer, "返回").tap()
        button(page, "记一条").tap()
        button(page, "照片识别").tap()
        queue(page, "unlock", ok(dict(vault=None)))
        button(layer, "从相册选择").tap()
        button(layer, "普通").tap()
        button(layer, "更多操作").tap()
        button(layer, "验证后查重").first.tap()
        button(layer, "更多操作").tap()
        button(layer, "相册").first.tap()
        button(layer, "继续选图").tap()
        page.wait_for_function("window.experience.calls.filter(c=>c.op==='scan').length===2")
        ops = page.evaluate("window.experience.calls.map(c=>c.op).filter(o=>['scan','unlock','lock'].includes(o))")
        assert ops[-4:] == ["scan","unlock","lock","scan"], ops
        print("私密查重后先锁定，再选图")
        assert not page.page_errors()
    finally:
        page.close()
    negative = dict(entry, text="换芯未能如期进行")
    page = open_app(browser, [negative], 393, 852)
    try:
        button(page, "大事记").tap()
        index = page.locator(".issue-index")
        expect(index).to_be_visible()
        expect(index).not_to_contain_text(negative["text"])
        expect(index).not_to_contain_text("1 条入选")
        print("否定记录未入选大事记")
    finally:
        page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for name in sys.argv[1:] or ["chromium"]:
            browser = getattr(pw, name).launch()
            try:
                run(browser)
            finally:
                browser.close()
