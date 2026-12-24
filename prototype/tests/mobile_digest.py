"""After npm run build, run python3 tests/mobile_digest.py chromium (or webkit)."""
import sys

from mobile_ui import ACTIVE, button, open_app, sync_playwright

TEXT = "去图书馆还了两本书，顺便办好了新借书证。"


def row(date, text, **extra):
    return dict(id=date, date=date, text=text, time="10:18", important=True,
                object="", action="", tags=[], **extra)


def settle(page):
    page.wait_for_function("!document.querySelector('.bridge-base,.bridge-next,[data-layer=leaving]')")
    page.evaluate("() => Promise.all(document.getAnimations().filter(a => "
                  "a.effect.getComputedTiming().iterations < Infinity).map(a => a.finished.catch(()=>{})))")


def check_cards(panel):
    cards = panel.locator(".browse-excerpt:visible")
    assert cards.count()
    problems = cards.evaluate_all("""cards => cards.flatMap(card => {
      const bounds = card.getBoundingClientRect()
      const issues = []
      if (bounds.left < 0 || bounds.right > innerWidth || card.scrollWidth > card.clientWidth + 1)
        issues.push('overflow')
      for (const el of card.querySelectorAll('time,.digest-quote,.digest-reason,strong,input,p,.link')) {
        const r = el.getBoundingClientRect()
        if (r.left - bounds.left < 15 || bounds.right - r.right < 15 ||
            r.top < bounds.top || r.bottom > bounds.bottom + 1) issues.push(el.outerHTML.slice(0,90))
      }
      for (const el of card.querySelectorAll('button')) {
        if (el.offsetHeight < 48) issues.push('touch target')
      }
      return issues
    })""")
    assert not problems, problems


def run(browser, width, theme):
    entries = [
        row("2025-12-24", TEXT),
        row("2025-12-22", "冬至，回家和爸妈包了三鲜饺子。"),
        row("2025-12-14", "长文本\n" + "daysji" * 25, icon="journal",
            periods={"2025-12": {"title": "标题" * 15}}),
        row("2025-12", "冬天的第一场雪"),
        row("2025-11-24", TEXT),
        row("2025-10-24", "带家人看展。"),
    ]
    pg = open_app(browser, entries, width, 820, theme=theme)
    try:
        panel = pg.locator(ACTIVE)
        button(pg, "大事记").tap()
        pg.locator(".issue-cover").tap()
        panel.locator(".digest-source").first.wait_for()
        settle(pg)
        check_cards(panel)
        panel.locator(".digest-quote").filter(has_text=TEXT).first.tap()
        pg.locator(ACTIVE + '[data-page="entry"]').wait_for(state="attached")
        settle(pg)
        assert TEXT in panel.inner_text()
        button(panel, "返回").tap()
        settle(pg)
        button(panel, "调整").tap()
        panel.locator(".digest-adjust").first.wait_for()
        check_cards(panel)
        button(panel, "返回").tap()
        settle(pg)
        button(pg, "年度").tap()
        pg.locator(".issue-cover h2").get_by_text("2025 年", exact=True).wait_for()
        pg.locator(".issue-cover").tap()
        panel.locator(".digest-month-link").first.wait_for()
        settle(pg)
        assert button(panel, "12月大事记").count() == 1
        panel.locator(".browse-disclosure summary").tap()
        settle(pg)
        check_cards(panel)
        button(panel, "11月大事记").tap()
        panel.locator(".digest-lead h2").get_by_text("2025年11月大事记", exact=True).wait_for()
        settle(pg)
        check_cards(panel)
        assert not pg.page_errors()
    finally:
        pg.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        for engine in sys.argv[1:] or ["chromium", "webkit"]:
            browser = getattr(playwright, engine).launch()
            for width, theme in [(320, "深色"), (440, "浅色")]:
                run(browser, width, theme)
                print(engine, width, theme, "OK")
            browser.close()
