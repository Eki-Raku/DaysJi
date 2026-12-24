"""Generate the DaysJi manifest from GitHub Latest and a verified APK."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time


REPO = "Eki-Raku/DaysJi"
RELEASES = f"https://github.com/{REPO}/releases"
API = f"repos/{REPO}/releases"
OUTPUT = Path(__file__).resolve().parents[2] / "releases/latest.json"
TAG = r"v(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}"
MAX_APK_SIZE = 256 * 1024 * 1024
RETRY_DELAYS = (0, 5, 10, 20, 30, 30)


class PendingRelease(ValueError):
    pass


def version(tag):
    if not isinstance(tag, str) or not re.fullmatch(TAG, tag):
        raise ValueError("需要正式版本标签")
    return tuple(map(int, tag[1:].split(".")))


def release_data(release):
    tag = release["tag_name"]
    version(tag)
    if (release["draft"] is not False or release["prerelease"] is not False
            or release["html_url"] != f"{RELEASES}/tag/{tag}"):
        raise ValueError("需要大世记已公开的正式版本")
    name = f"DaysJi-{tag[1:]}-Android.apk"
    assets = [asset for asset in release["assets"] if asset["name"] == name]
    if not assets:
        raise PendingRelease("尚无与正式版本匹配的 APK")
    if len(assets) != 1:
        raise ValueError("发布资产不唯一")
    asset = assets[0]
    if asset["state"] != "uploaded" or asset.get("digest") is None:
        raise PendingRelease("APK 尚未上传完成或 GitHub 尚未提供摘要")
    size = asset["size"]
    if type(size) is not int or not 0 < size <= MAX_APK_SIZE:
        raise ValueError("安装包大小超出限制")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", asset["digest"]):
        raise ValueError("GitHub 提供的 SHA-256 格式无效")
    if asset["browser_download_url"] != f"{RELEASES}/download/{tag}/{name}":
        raise ValueError("APK 下载地址与正式版本不匹配")
    data = {k: release[k] for k in ("tag_name", "draft", "prerelease", "html_url", "body")}
    if data["body"] is not None and not isinstance(data["body"], str):
        raise ValueError("发布说明格式无效")
    data["assets"] = [
        {k: asset[k] for k in ("name", "state", "size", "digest", "browser_download_url")}
    ]
    return data, asset


def manifest_text(data):
    result = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if len(result.encode("utf-8")) > 512 * 1024:
        raise ValueError("清单超出客户端读取限制")
    return result


def verify_apk(asset, apk):
    if apk.name != asset["name"]:
        raise ValueError("本地 APK 与发布版文件名不匹配")
    if apk.stat().st_size != asset["size"]:
        raise ValueError("APK 大小与 GitHub 记录不一致")
    with apk.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if "sha256:" + digest != asset["digest"]:
        raise ValueError("APK 摘要与 GitHub 记录不一致")


def build_manifest(release, apk):
    data, asset = release_data(release)
    verify_apk(asset, apk)
    return manifest_text(data)


def gh_api(endpoint, accept):
    return ["gh", "api", "--hostname", "github.com", "-H", f"Accept: {accept}",
            f"{API}/{endpoint}"]


def get_latest():
    command = gh_api("latest", "application/vnd.github+json")
    result = subprocess.run([*command, "--include"], capture_output=True, timeout=30)
    response = result.stdout.replace(b"\r\n", b"\n")
    if result.returncode:
        status = re.match(rb"HTTP/\S+ (\d{3})\b", response)
        code = int(status[1]) if status else 0
        if code in (0, 404, 429) or code >= 500:
            raise PendingRelease("GitHub Latest 暂不可用")
        raise ValueError(f"读取 GitHub Latest 失败（HTTP {code}）")
    return json.loads(response.partition(b"\n\n")[2])


def download_apk(asset_id, size, apk):
    command = gh_api(f"assets/{asset_id}", "application/octet-stream")
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        with apk.open("wb") as target:
            remaining = size
            while chunk := proc.stdout.read(min(remaining + 1, 1024 * 1024)):
                remaining -= len(chunk)
                if remaining < 0:
                    proc.kill()
                    raise ValueError("APK 大小超过 GitHub 记录")
                target.write(chunk)
        if proc.wait():
            raise PendingRelease("GitHub 暂未能提供 APK 下载")


def release_snapshot(release):
    data, asset = release_data(release)
    ids = (release["id"], asset["id"])
    if any(type(value) is not int or value <= 0 for value in ids):
        raise ValueError("GitHub Release 或资产 ID 无效")
    return ids, manifest_text(data), data["assets"][0]


def write_manifest(output, text):
    output.parent.mkdir(exist_ok=True)
    output.write_text(text, encoding="utf-8")


def sync_latest(output, published=None):
    current = output.read_text(encoding="utf-8") if output.exists() else None
    current_version = version(json.loads(current)["tag_name"]) if current is not None else None
    event_version = None
    if published is not None:
        tag, release_id = published
        event_version = version(tag)
        if not re.fullmatch("[1-9][0-9]*", release_id):
            raise ValueError("发布事件需要有效的 Release ID")
        event_id = int(release_id)

    for delay in RETRY_DELAYS:
        if delay:
            print(f"{pending}，{delay} 秒后重试")
            time.sleep(delay)
        non_latest_event = False
        try:
            release = get_latest()
            latest_version = version(release["tag_name"])
            if event_version is not None and latest_version < event_version:
                non_latest_event = True
                raise PendingRelease("发布版本尚未成为 GitHub Latest")
            if event_version is not None and event_version == latest_version and release["id"] != event_id:
                raise PendingRelease("GitHub Latest 尚未对应本次发布的 Release ID")
            if current_version is not None and latest_version < current_version:
                print("GitHub Latest 低于当前清单版本，保留现有清单")
                return False

            snapshot = release_snapshot(release)
            (_, asset_id), text, asset = snapshot
            if text == current:
                print("发布清单已同步")
                return False
            with tempfile.TemporaryDirectory() as directory:
                apk = Path(directory) / asset["name"]
                download_apk(asset_id, asset["size"], apk)
                verify_apk(asset, apk)
            if release_snapshot(get_latest()) != snapshot:
                raise PendingRelease("校验期间 GitHub Latest 或资产已变更")
            write_manifest(output, text)
            return True
        except (PendingRelease, subprocess.TimeoutExpired) as error:
            pending = error

    if non_latest_event:
        print("本次发布未成为 GitHub Latest，保留现有清单")
        return False
    raise ValueError(f"同步重试已用尽（{pending}）")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path, nargs="?", help="本地已签名 APK，Release JSON 从 stdin 读取")
    parser.add_argument("--github", action="store_true", help="通过 GitHub API 同步 Latest")
    parser.add_argument("--published", nargs=2, metavar=("TAG", "ID"), help="触发同步的正式发布标签和 ID")
    args = parser.parse_args()
    if args.github == (args.apk is not None) or (args.published and not args.github):
        parser.error("请选择本地 APK 或 --github")
    try:
        if args.github:
            sync_latest(OUTPUT, args.published)
        else:
            write_manifest(OUTPUT, build_manifest(json.load(sys.stdin), args.apk))
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(1, f"发布清单未更新（{error}）\n")


if __name__ == "__main__":
    main()
