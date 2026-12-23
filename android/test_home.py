"""Cold-start the installed APK on a disposable emulator and check the rendered home page."""

import argparse
import re
import subprocess
import time
import xml.etree.ElementTree as ET


PACKAGE = "cn.daysji.android"
HOME = {"大世记", "搜索", "我的", "今天", "时间线", "记一条", "大事记", "提醒"}


def check_home(serial):
    def adb(*args):
        return subprocess.check_output(["adb", "-s", serial, *args], timeout=15)

    if not re.fullmatch(r"emulator-\d+", serial) or adb("shell", "getprop", "ro.kernel.qemu").strip() != b"1":
        raise SystemExit("请指定用于测试的 Android 模拟器。")
    adb("shell", "am", "force-stop", PACKAGE)
    adb("shell", "am", "start", "-W", "-n", PACKAGE + "/.MainActivity")
    deadline = time.monotonic() + 18
    while time.monotonic() < deadline:
        # An activity can start successfully while the WebView is still blank.
        # Inspect the accessibility tree in memory and never log journal content.
        raw = adb("exec-out", "uiautomator", "dump", "/dev/tty")
        xml, end, _ = raw.partition(b"</hierarchy>")
        if end:
            labels = {
                node.get("text") or node.get("content-desc")
                for node in ET.fromstring(xml + end).iter("node")
                if node.get("package") == PACKAGE
            }
            if HOME <= labels:
                print("冷启动通过，首页标题、搜索、我的和五个导航入口已显示。")
                return
            if labels & {"没有打开大世记", "暂时无法打开记录"}:
                raise SystemExit("启动时出现错误提示。")
        time.sleep(0.4)
    raise SystemExit("冷启动后未能读到完整的首页和导航。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("serial", help="例如 emulator-5554")
    check_home(parser.parse_args().serial)
