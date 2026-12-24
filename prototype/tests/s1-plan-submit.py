"""Run against the local Vite dev URL with desktop Chromium and an empty test journal."""
import sys

from playwright.sync_api import expect, sync_playwright


def check(browser, url):
    page = browser.new_page()
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
    page.add_init_script("""(() => {
      const key = 'daysji:web-v3';
      const write = Storage.prototype.setItem;
      if (!localStorage.getItem(key)) {
        write.call(localStorage, key, JSON.stringify({
          data: { entries: [], plans: [], chains: [] }, drafts: [], pref: {},
        }));
      }
      window.planWrites = [];
      Storage.prototype.setItem = function (name, value) {
        if (name === key) window.planWrites.push(JSON.parse(value).data.plans);
        return write.call(this, name, value);
      };
    })()""")
    try:
        page.goto(url)
        page.get_by_role("button", name="提醒", exact=True).click()
        page.get_by_role("button", name="新建计划", exact=True).click()
        sheet = page.locator('[data-layer="active"]')
        sheet.get_by_placeholder("例如 更换滤芯").fill("连点测试换芯")
        sheet.locator('input[type="date"]').fill("2030-06-01")
        submit = sheet.get_by_role("button", name="启用计划", exact=True)
        expect(submit).to_be_enabled()
        submit.evaluate("button => { button.click(); button.click(); button.click(); }")
        expect(sheet.get_by_role("button", name="启用计划", exact=True)).to_have_count(0)
        writes = page.evaluate("window.planWrites.filter(plans => plans.length)")
        assert len(writes) == 1, writes
        assert [plan['title'] for plan in writes[0]] == ["连点测试换芯"], writes
        assert page.evaluate("JSON.parse(localStorage.getItem('daysji:web-v3')).data.plans") == writes[0]
    finally:
        page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        try:
            check(browser, sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173/")
        finally:
            browser.close()
    print("同轮连点仅持久化一次计划")
