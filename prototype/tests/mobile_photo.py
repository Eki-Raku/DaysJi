"""Exercise the real editor with generated paper pixels and an in-memory inference bridge."""
import json
import sys
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from mobile_ui import ACTIVE, button, open_app
from mobile_experience import BRIDGE, calls, ok, queue, fail


def photo(browser, case="page"):
    model = "test/deepseek-chat:v1" if case == "text" else "vision"
    ios = browser.browser_type.name == "webkit"
    size = (360, 720) if case == "retry" else (393, 852)
    channel = dict(id="sample", name="演示渠道", base="https://model.invalid/v1", model=model, key="fixture")
    page = open_app(browser, [], *size, dict(allowed=case != "no-consent", active="sample", items=[channel]),
                    theme="深色" if case == "retry" else "系统")
    page.set_default_timeout(3800)
    panel = page.locator(ACTIVE)
    try:
        if ios:
            page.add_init_script(f"({BRIDGE})('ios')")
            page.reload()
        else:
            page.evaluate(BRIDGE, "android")
        if case == "retry":
            expect(page.locator(".app.dark")).to_be_visible()
        paper = page.evaluate("""portrait => {
            const c=document.createElement('canvas'), ctx=c.getContext('2d')
            c.width=720; c.height=portrait ? 1000 : 460
            ctx.fillStyle='#fdf8ec';ctx.fillRect(0,0,720,c.height)
            ctx.fillStyle='#dbdfd8'
            for(let i=1;i*72<c.height;i++)ctx.fillRect(0,i*72,720,2)
            ctx.fillStyle='#e3c7b7';ctx.fillRect(58,0,2,c.height)
            ctx.fillStyle='#364539';ctx.font='34px system-ui'
            ctx.fillText('2019 年',84,58)
            ctx.fillText('3.16    去看了河边的那套房子。',84,133)
            ctx.fillText('          和家人商量，周末再去一次。',84,205)
            ctx.fillText('电话  0000  0000',260,278)
            return c.toDataURL('image/jpeg')
        }""", case in ("retry", "save", "local"))

        def shot(name):
            page.wait_for_timeout(420)
            assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
            if os.getenv("DAYSJI_SHOTS"):
                path = Path(os.environ["DAYSJI_SHOTS"]) / browser.browser_type.name
                path.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=path / (name + ".png"))

        first = "去看了河边的那套房子。"
        second = "和家人商量，周末再去一次。"
        result = {"output": json.dumps({"items": [
            {"text": first, "date": "2019-03-16", "tags": ["搬家"]},
            {"text": second, "date": "", "tags": []},
        ]})}
        local = dict(image=paper, lines=["2019年", "3.16 看房", "4.20 签约"])
        button(page, "记一条").tap()
        button(page, "照片识别").tap()
        switch = panel.get_by_role("switch", name="AI 增强")
        field = panel.locator("textarea.ocr-textarea")
        rows = panel.locator(".review-feed .rec")
        current = panel.locator(".review-entry[data-current] .rec")

        def view(record):
            return record.evaluate("""row => [
              row.querySelector('.spot').className, row.querySelector('strong').textContent,
              row.querySelector('small').textContent, row.querySelector('.stamp').textContent
            ]""")
        if case in ("text", "local", "pending", "no-consent", "private-save"):
            if case == "text":
                expect(switch).to_have_count(0)
                expect(button(panel, "配置 AI 增强")).to_be_visible()
                expect(panel.get_by_text("当前模型仅支持文字")).to_be_visible()
            if case in ("pending", "no-consent", "private-save"):
                queue(page, "scan", ok(dict(image=paper, lines=["去河边跑步"])))
                button(panel, "从相册选择").tap()
                expect(current.locator(".stamp")).to_have_text("待定")
                disclosure = panel.locator(".review-disclosure")
                if case == "private-save":
                    button(panel, "普通").tap()
                    expect(disclosure).to_contain_text("不参与 AI")
                    queue(page, "unlock", ok({"vault": None}))
                elif case == "pending":
                    expect(disclosure).to_contain_text("不附原图")
                    queue(page, "inference", fail("模拟离线"))
                else:
                    expect(disclosure).to_have_count(0)
                shot("review-" + case)
                preview = view(current)
                button(panel, "通过").tap()
                expect(panel).to_have_count(0)
                if case == "private-save":
                    saves = calls(page, "save")
                    assert any("去河边跑步" in c["args"].get("vault", "") for c in saves)
                    assert all("去河边跑步" not in c["args"]["ordinary"] for c in saves)
                else:
                    home = page.locator("main .today-feed .rec").first
                    expect(home).to_be_visible()
                    assert preview == view(home)
                if case == "pending":
                    page.wait_for_function("experience.calls.some(c => c.op === 'inference')")
                    [request] = calls(page, "inference")
                    args = request["args"]
                    assert set(args) == {"base", "key", "model", "text"}
                    assert "去河边跑步" in args["text"] and "data:image/" not in args["text"]
                    print("授权普通记录 · 一次文字请求，未附图片")
                else:
                    # Wait past the deferred personal-provider queue.
                    page.wait_for_timeout(700)
                    assert not calls(page, "inference", "cloud")
                    print(case, "无模型请求")
                return
            queue(page, "scan", ok(local))
            button(panel, "从相册选择").tap()
            expect(current.locator("strong")).to_have_text("看房")
            if case == "local":
                button(panel, "查看整页原图").tap()
                expect(panel.get_by_text("原图对照", exact=True)).to_be_visible()
                assert page.evaluate("window.daysjiBack()")
                expect(current).to_be_visible()
                button(panel, "更多操作").tap()
                expect(button(panel, "识别原文")).to_be_visible()
                shot("more")
                assert page.evaluate("window.daysjiBack()")
                expect(button(panel, "更多操作")).to_be_visible()
                # In a mixed page, neither the marked item nor its ordinary
                # neighbour may offer to upload the original paper.
                expect(rows).to_have_count(2)
                button(panel, "普通").tap()
                expect(button(panel, "私密")).to_have_attribute("aria-pressed", "true")
                for index in (1, 0):
                    rows.nth(index).tap()
                    expect(switch).to_have_count(0)
                    expect(button(panel, "发送整页给 AI")).to_have_count(0)
                    assert not calls(page, "inference", "cloud")
                expect(button(panel, "私密")).to_have_attribute("aria-pressed", "true")
            assert not calls(page, "scan")[0]["args"].get("imageOnly")
            assert not calls(page, "inference")
            return
        expect(switch).to_have_attribute("aria-checked", "false")
        switch.tap()
        expect(switch).to_have_attribute("aria-checked", "true")
        if case == "save":
            shot("capture")
        camera = case == "retry"
        queue(page, "scan", ok(dict(image=paper, lines=[])))
        button(panel, "拍照识别" if camera else "从相册选择").tap()
        send = button(panel, "发送整页给 AI")
        expect(send).to_be_enabled()
        assert calls(page, "scan")[0]["args"]["imageOnly"] is True
        assert not calls(page, "inference") and not calls(page, "scanImage")
        expect(field).to_have_count(0)
        expect(button(panel, "选择校对内容")).to_have_count(0)
        dock = page.locator(".photo-tab")

        def dock_shot(name):
            if os.getenv("DAYSJI_SHOTS"):
                path = Path(os.environ["DAYSJI_SHOTS"]) / browser.browser_type.name
                path.mkdir(parents=True, exist_ok=True)
                page.wait_for_timeout(360)
                page.screenshot(path=path / (name + ".png"))

        def restore(state):
            expect(panel).to_have_count(0)
            expect(dock).to_have_attribute("data-state", state)
            expect(dock).to_be_visible()
            assert first not in page.locator("body").inner_text()
            assert not calls(page, "save")
            dock_shot("dock-" + state)
            dock.tap()

        if case in ("cancel", "lock", "parallel", "ready-lock", "private"):
            queue(page, "inference", {"hold": True})
            send.tap()
            expect(panel).to_have_count(0)
            expect(dock).to_have_attribute("data-state", "running")
            expect(dock).to_be_visible()
            if case == "private":
                button(page, "记一条").tap()
                button(page, "手动录入").tap()
                other = panel.locator("textarea.composer-textarea")
                other.fill("刚才想到的事")
                button(panel, "普通").tap()
                expect(other).to_be_focused()
                expect(button(panel, "私密")).to_have_attribute("aria-pressed", "true")
                assert not calls(page, "unlock", "save")
                queue(page, "unlock", {"hold": True})
                button(panel, "保存记录").tap()
                assert len(calls(page, "unlock")) == 1
                page.evaluate("out => window.experience.finish('inference',out)", result)
                expect(other).to_have_value("刚才想到的事")
                expect(dock).not_to_be_visible()
                page.evaluate("window.experience.finish('unlock',{vault:null})")
                expect(panel).to_have_count(0)
                saved, = calls(page, "save")
                data = saved["args"]
                assert "刚才想到的事" in data["vault"] and "刚才想到的事" not in data["ordinary"]
                assert first not in data["ordinary"] and first not in data["vault"]
                assert len(calls(page, "inference")) == 1
                button(page, "2 条待校对").tap()
                expect(rows).to_have_count(2)
                return
            if case == "parallel":
                dock_shot("dock-running")
                button(page, "时间线").tap()
                expect(dock).to_be_visible()
                page.wait_for_timeout(480)
                right = dock.bounding_box()
                assert right["x"] + right["width"] == size[0]
                page.mouse.move(right["x"] + 28, right["y"] + 25)
                page.mouse.down()
                page.mouse.move(14, 190, steps=10)
                page.mouse.up()
                page.wait_for_timeout(350)
                left = dock.bounding_box()
                assert left["x"] == 0 and left["y"] < right["y"], left
                expect(panel).to_have_count(0)
                dock.tap()
                expect(panel.get_by_text("正在识别整页…")).to_be_visible()
                shot("dock-progress")
                button(panel, "收起").tap()
                button(page, "记一条").tap()
                button(page, "手动录入").tap()
                other = panel.locator("textarea.composer-textarea")
                other.fill("一条没有写完的笔记")
                page.evaluate("out=>window.experience.finish('inference',out)", result)
                expect(other).to_have_value("一条没有写完的笔记")
                expect(dock).not_to_be_visible()
                other.fill("")
                assert page.evaluate("window.daysjiBack()")
                expect(button(page, "2 条待校对")).to_be_visible()
                assert dock.bounding_box()["x"] == 0
                restore("ready")
                expect(rows).to_have_count(2)
                assert len(calls(page, "inference")) == 1
                return
            if case == "ready-lock":
                page.evaluate("out=>window.experience.finish('inference',out)", result)
                expect(button(page, "2 条待校对")).to_be_visible()
                page.evaluate("window.daysjiEvent('background');window.daysjiEvent('foreground')")
                expect(dock).to_have_count(0)
                assert not calls(page, "save")
                return
            if case == "lock":
                page.evaluate("window.daysjiEvent('background')")
            else:
                dock.tap()
                button(panel, "放弃本次结果").tap()
            expect(dock).to_have_count(0)
            page.evaluate("out=>window.experience.finish('inference',out)", result)
            page.evaluate("window.daysjiEvent('foreground')")
            expect(dock).to_have_count(0)
            expect(panel).to_have_count(0)
            expect(panel.locator(".kms-photo-stage")).to_have_count(0)
            expect(field).to_have_count(0)
            assert len(calls(page, "inference")) == 1
            return
        if case == "save":
            shot("portrait")
            queue(page, "inference", ok(result), fail("模拟离线"))
            send.tap()
            restore("ready")
            expect(current.locator("strong")).to_have_text(first[:-1])
            expect(field).to_have_count(0)
            expect(button(panel, "通过")).to_be_enabled()
            preview = view(current)
            shot("ready")
            button(panel, "通过").tap()
            expect(current.locator("strong")).to_have_text(second[:-1])
            expect(current.locator(".stamp")).to_have_text("待定")
            expect(button(panel, "通过")).to_be_enabled()
            page.wait_for_function("experience.calls.filter(c => c.op === 'inference').length >= 2")
            image_request, text_request = [c["args"] for c in calls(page, "inference")]
            assert image_request["photo"]["kind"] == "image"
            assert set(text_request) == {"base", "key", "model", "text"}
            assert first in text_request["text"] and second not in text_request["text"]
            assert "data:image/" not in text_request["text"]
            print("整页单次授权 · 一次图片请求，保存后仅整理通过的文字")
            button(panel, "跳过").tap()
            expect(panel.get_by_text("已保存 1 条，跳过 1 条")).to_be_visible()
            button(panel, "完成").tap()
            home = page.locator("main .today-feed .rec").first
            expect(home).to_be_visible()
            assert view(home) == preview, (view(home), preview)
            if os.getenv("DAYSJI_SHOTS"):
                page.wait_for_timeout(650)
                page.screenshot(path=Path(os.environ["DAYSJI_SHOTS"]) / browser.browser_type.name / "home.png")
            return
        if case == "retry":
            shot("dark-editor")
            queue(page, "inference", fail("连接失败"))
            send.tap()
            restore("failed")
            expect(button(panel, "本机识别")).to_be_visible()
            queue(page, "scanImage", ok(local))
            button(panel, "本机识别").tap()
            expect(current.locator("strong")).to_have_text("看房")
            assert len(calls(page, "inference")) == 1
            assert calls(page, "scanImage")[0]["args"]["image"] == calls(page, "inference")[0]["args"]["photo"]["content"]
            shot("dark-review")
            assert panel.locator(".paper-strip").evaluate(
                "el => el.scrollHeight > el.clientHeight && el.scrollTop === 0")
            return
        queue(page, "inference", fail("连接失败"), ok(result))
        shot("editor")
        canvas = panel.locator(".kms-photo-stage")
        page.get_by_label("马赛克大小").press("End")

        def mark():
            canvas.scroll_into_view_if_needed()
            r = canvas.bounding_box()
            scale = min(r["width"] / 720, r["height"] / 460)
            x = r["x"] + r["width"] / 2 - 100 * scale
            y = r["y"] + r["height"] / 2 + 28 * scale
            page.mouse.move(x, y)
            page.mouse.down()
            expect(send).to_be_disabled()
            page.mouse.move(x + 280 * scale, y, steps=10)
            page.mouse.up()
            expect(send).to_be_enabled()
        mark()
        button(panel, "撤销").tap()
        expect(button(panel, "撤销")).to_be_disabled()
        mark()
        expect(button(panel, "撤销")).to_be_enabled()
        assert page.evaluate("window.daysjiBack()")
        button(panel, "继续编辑").tap()
        shot("masked")
        assert not calls(page, "inference")
        send.tap()
        restore("failed")
        expect(button(panel, "撤销")).to_be_enabled()
        expect(send).to_be_enabled()
        assert len(calls(page, "inference")) == 1
        send.tap()
        restore("ready")
        expect(current).to_be_visible()
        failed, sent = calls(page, "inference")
        assert sent["args"] == failed["args"]
        photo = sent["args"]["photo"]
        assert photo["confirmed"] and photo["provider"] == "model.invalid" and photo["kind"] == "image"
        assert photo["content"].startswith("data:image/png;base64,")
        assert page.evaluate("""async data=>{
            const img=new Image();img.src=data;await img.decode()
            const c=document.createElement('canvas'), ctx=c.getContext('2d')
            c.width=img.width;c.height=img.height;ctx.drawImage(img,0,0)
            const pixel=ctx.getImageData(403,258,1,1).data
            return img.width===720 && img.height===460 && pixel[2]>pixel[0] && pixel[3]===255
        }""", photo["content"]), "送出的整页必须带有不可透视的遮盖"
        expect(rows).to_have_count(2)
        expect(current.locator("strong")).to_have_text(first[:-1])
        expect(button(panel, "通过")).to_be_enabled()
        shot("review")
        rows.nth(1).tap()
        expect(current.locator(".stamp")).to_have_text("待定")
        expect(button(panel, "通过")).to_be_enabled()
        rows.nth(0).tap()
        expect(current.locator("strong")).to_have_text(first[:-1])
        assert page.evaluate("window.daysjiBack()")
        dialog = page.get_by_role("alertdialog", name="尚未完成校对")
        expect(dialog).to_be_visible()
        shot("exit")
        for label in ("留作草稿", "放弃进度并退出", "继续校对"):
            assert 40 <= button(dialog, label).bounding_box()["height"] <= 60
        button(dialog, "继续校对").tap()
        button(panel, "编辑").tap()
        expect(field).to_have_value(first)
        button(panel, "修改日期，2019年3月16日").tap()
        drawer = page.get_by_role("dialog", name="记录日期", exact=True)
        button(drawer, "仅年月").tap()
        expect(drawer.locator("input")).to_have_value("2019-03")
        button(drawer, "具体日期").tap()
        button(drawer, "确定").tap()
        field.fill("去看房。晚上和家人签约。")
        button(panel, "完成").tap()
        button(panel, "普通").tap()
        for operation in ("拆分这条", "合并下一条"):
            button(panel, "更多操作").tap()
            button(panel, operation).tap()
            expect(button(panel, "私密")).to_have_attribute("aria-pressed", "true")
        assert len(calls(page, "inference")) == 2
        assert not page.page_errors()
    except Exception:
        print(panel.inner_text()[:280] if panel.count() else page.locator("body").inner_text()[:160])
        raise
    finally:
        page.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for name in sys.argv[1:] or ["chromium"]:
            browser = getattr(pw, name).launch()
            for case in ("private", "parallel", "page", "retry", "cancel", "lock", "ready-lock", "text", "local", "save", "pending", "no-consent", "private-save"):
                photo(browser, case)
            browser.close()
            print(name, "贴边拖动、并行录入、整页发送、遮盖、一键通过、编辑、取消、失败回退、锁定和本机识别通过")
