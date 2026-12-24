"""Cold-start the installed APK on a disposable emulator and check the rendered home page."""

import argparse
import re
import subprocess
import time
import xml.etree.ElementTree as ET


PACKAGE = "cn.daysji.android"
HOME = {"大世记", "搜索", "设置", "今天", "时间线", "记一条", "大事记", "提醒"}


def check_home(serial, check_capture=False):
    def adb(*args):
        return subprocess.check_output(["adb", "-s", serial, *args], timeout=15)

    if not re.fullmatch(r"emulator-\d+", serial) or adb("shell", "getprop", "ro.kernel.qemu").strip() != b"1":
        raise SystemExit("请指定用于测试的 Android 模拟器。")
    adb("shell", "am", "force-stop", PACKAGE)
    adb("shell", "am", "start", "-W", "-n", PACKAGE + "/.MainActivity")

    def wait_for(labels, failure):
        deadline = time.monotonic() + 18
        while time.monotonic() < deadline:
            # A launched activity can still contain a blank or inaccessible WebView.
            # Check the system's tree in memory without logging any journal text.
            raw = adb("exec-out", "uiautomator", "dump", "/dev/tty")
            xml, end, _ = raw.partition(b"</hierarchy>")
            if end:
                nodes = {
                    node.get("text") or node.get("content-desc"): node
                    for node in ET.fromstring(xml + end).iter("node")
                    if node.get("package") == PACKAGE
                }
                if labels <= nodes.keys():
                    return nodes
                if nodes.keys() & {"没有打开大世记", "暂时无法打开记录"}:
                    raise SystemExit("启动时出现错误提示。")
            time.sleep(0.4)
        raise SystemExit(failure)

    def tap(node):
        left, top, right, bottom = map(int, re.findall(r"-?\d+", node.get("bounds", "")))
        if right <= left or bottom <= top:
            raise SystemExit("按钮没有可点击的区域。")
        adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))

    home = wait_for(HOME, "冷启动后未能读到完整的首页和导航。")
    print("冷启动通过，首页标题、搜索、设置和五个导航入口已显示。")
    if check_capture:
        tap(home["记一条"])
        menu = wait_for({"手动录入", "照片识别"}, "录入方式未出现在无障碍树中。")
        tap(menu["照片识别"])
        wait_for({"照片识别", "拍照识别", "从相册选择"}, "系统读屏无法访问照片识别页。")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(HOME, "退出照片识别后未回到首页。")
        print("录入菜单、照片识别页和返回通过。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("serial", help="例如 emulator-5554")
    parser.add_argument("--check-capture", action="store_true", help="打开照片识别入口后返回，不取图。")
    args = parser.parse_args()
    check_home(args.serial, args.check_capture)
