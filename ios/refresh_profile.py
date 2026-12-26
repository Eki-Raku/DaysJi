"""Ask Xcode for a fresh DaysJi Personal Team profile on physical-device builds."""
import datetime as dt
import fcntl
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile


APP = "cn.daysji.ios"
EMBEDDED = Path("build/Build/Products/Debug-iphoneos/DaysJi.app/embedded.mobileprovision")


def decode(path):
    result = subprocess.run(["/usr/bin/security", "cms", "-D", "-i", str(path)],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
    return plistlib.loads(result.stdout)


def personal(profile, team):
    entitlements = profile.get("Entitlements", {})
    return (profile.get("LocalProvision") and profile.get("IsXcodeManaged")
            and profile.get("TimeToLive") == 7 and team in profile.get("TeamIdentifier", [])
            and entitlements.get("get-task-allow")
            and entitlements.get("application-identifier") == f"{team}.{APP}")


def cached_profiles(team):
    for folder in ("Library/Developer/Xcode/UserData", "Library/MobileDevice"):
        for path in (Path.home() / folder / "Provisioning Profiles").glob("*.mobileprovision"):
            if path.is_symlink():
                continue
            try:
                profile = decode(path)
            except (subprocess.CalledProcessError, plistlib.InvalidFileException):
                continue
            if personal(profile, team):
                yield path, profile["ExpirationDate"]


def build(command, team):
    # Xcode requests a profile only when there is no compatible local one.
    # Keep the originals until the signed product itself shows an extension.
    old = {}
    extended = False
    with tempfile.TemporaryDirectory(prefix="daysji-profile-", dir="build") as tmp:
        previous = Path(tmp) / "previous.app"
        valid = False
        try:
            for path, expiry in cached_profiles(team):
                backup = Path(tmp) / str(len(old))
                path.rename(backup)
                old[path] = (backup, expiry)
            # Xcode may replace embedded.mobileprovision but skip CodeSign when
            # the source is unchanged. Regenerate only the device app bundle.
            if old and EMBEDDED.is_file() and personal(decode(EMBEDDED), team):
                EMBEDDED.parent.rename(previous)
            result = subprocess.call(command)
            if result:
                return result
            subprocess.run(["/usr/bin/codesign", "--verify", "--strict", str(EMBEDDED.parent)],
                           check=True)
            profile = decode(EMBEDDED)
            if not personal(profile, team):
                if old:
                    raise RuntimeError("构建包的团队或描述文件类型发生了变化，请先核对签名。")
                return 0
            valid = True
            expiry = profile["ExpirationDate"]
            local = expiry.replace(tzinfo=dt.timezone.utc).astimezone()
            print(f"大世记真机包描述文件有效至 {local:%Y-%m-%d %H:%M:%S %Z}", flush=True)
            if old:
                extended = expiry > max(item[1] for item in old.values())
                if not extended:
                    print("Apple 未延长有效期，已保留原描述文件。", file=sys.stderr)
            return 0
        finally:
            if not extended:
                for path, (backup, _) in old.items():
                    if not path.exists():
                        backup.rename(path)
            if previous.exists() and not valid:
                if EMBEDDED.parent.exists():
                    EMBEDDED.parent.rename(Path(tmp) / "incomplete.app")
                previous.rename(EMBEDDED.parent)


def main(command):
    settings = dict(arg.split("=", 1) for arg in command if "=" in arg)
    team = settings.get("DEVELOPMENT_TEAM")
    if (not team or "-allowProvisioningUpdates" not in command
            or not any(arg.startswith("platform=iOS,id=") for arg in command)
            or settings.get("CODE_SIGNING_ALLOWED") == "NO"
            or settings.get("CODE_SIGN_STYLE", "Automatic") != "Automatic"
            or settings.get("PRODUCT_BUNDLE_IDENTIFIER", APP) != APP
            or settings.get("PROVISIONING_PROFILE_SPECIFIER") or settings.get("PROVISIONING_PROFILE")):
        return subprocess.call(command)
    Path("build").mkdir(exist_ok=True)
    with open("build/refresh-profile.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return build(command, team)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
