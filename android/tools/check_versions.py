"""Keep native version identifiers aligned and reject reuse on a new release tag."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GRADLE = "android/app/build.gradle.kts"


def version(source: str):
    name = re.search(r'versionName = "(\d+\.\d+\.\d+)"', source)[1]
    code = int(re.search(r"versionCode = (\d+)", source)[1])
    return tuple(map(int, name.split("."))), code


def main():
    native, code = version((ROOT / GRADLE).read_text(encoding="utf8"))
    name = ".".join(map(str, native))
    ios = (ROOT / "ios/project.yml").read_text(encoding="utf8")
    web = json.loads((ROOT / "prototype/package.json").read_text(encoding="utf8"))["version"]
    if (name != web or not re.search(rf"(?m)^ +MARKETING_VERSION: {re.escape(name)}$", ios)
            or not re.search(rf"(?m)^ +CURRENT_PROJECT_VERSION: {code}$", ios)):
        raise SystemExit("双端版本、构建号或前端版本不一致")
    if "--release" in sys.argv:
        tag = os.environ.get("GITHUB_REF_NAME")
        if tag != "v" + name:
            raise SystemExit("版本与发布标签不一致")
        public = json.loads((ROOT / "releases/latest.json").read_text(encoding="utf8"))["tag_name"]
        prior = subprocess.check_output(["git", "show", f"{public}:{GRADLE}"], cwd=ROOT, encoding="utf8")
        previous, build = version(prior)
        if native <= previous or code <= build:
            raise SystemExit("新发布必须递增版本和构建号")
    print(f"DaysJi Android/iOS/web {name} ({code})")


if __name__ == "__main__":
    main()
