"""Read the public GitHub latest release JSON on stdin and match it to a signed local APK."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys


RELEASES = "https://github.com/Eki-Raku/DaysJi/releases"
OUTPUT = Path(__file__).resolve().parents[2] / "releases/latest.json"


def build_manifest(release, apk):
    tag = release["tag_name"]
    if not re.fullmatch(r"v(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", tag):
        raise ValueError("需要正式版本标签")
    if (release["draft"] is not False or release["prerelease"] is not False
            or release["html_url"] != f"{RELEASES}/tag/{tag}"):
        raise ValueError("需要大世记已公开的正式版本")
    name = f"DaysJi-{tag[1:]}-Android.apk"
    assets = [asset for asset in release["assets"] if asset["name"] == name]
    if apk.name != name or len(assets) != 1:
        raise ValueError("本地 APK 与发布版文件名不匹配或发布资产不唯一")
    size = apk.stat().st_size
    if not 0 < size <= 256 * 1024 * 1024:
        raise ValueError("安装包大小超出限制")
    with apk.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    asset = dict(name=name, state="uploaded", size=size, digest="sha256:" + digest,
                 browser_download_url=f"{RELEASES}/download/{tag}/{name}")
    if any(assets[0].get(k) != v for k, v in asset.items()):
        raise ValueError("远端文件属性或摘要与本地 APK 不一致")
    data = {k: release[k] for k in ("tag_name", "draft", "prerelease", "html_url", "body")}
    data["assets"] = [asset]
    result = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if len(result.encode()) > 512 * 1024:
        raise ValueError("清单超出客户端读取限制")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    args = parser.parse_args()
    text = build_manifest(json.load(sys.stdin), args.apk)
    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_text(text, encoding="utf-8")
