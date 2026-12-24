import copy
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from unittest.mock import patch

import update_manifest as manifest


APK_BYTES = b"fake APK bytes"


def release(tag="v0.2.0", release_id=12, asset_id=34):
    name = f"DaysJi-{tag[1:]}-Android.apk"
    return {
        "id": release_id,
        "tag_name": tag,
        "draft": False,
        "prerelease": False,
        "html_url": f"{manifest.RELEASES}/tag/{tag}",
        "body": '发布说明\n$(echo text)\n`echo text`',
        "assets": [{
            "id": asset_id,
            "name": name,
            "state": "uploaded",
            "size": len(APK_BYTES),
            "digest": "sha256:" + hashlib.sha256(APK_BYTES).hexdigest(),
            "browser_download_url": f"{manifest.RELEASES}/download/{tag}/{name}",
        }],
    }


class ManifestTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(directory)
        self.output = self.root / "releases/latest.json"
        self.latest = release()
        self.enterContext(patch.object(manifest, "RETRY_DELAYS", (0, 1, 1)))
        self.sleep = self.enterContext(patch.object(manifest.time, "sleep"))
        self.get_latest = self.enterContext(patch.object(manifest, "get_latest",
                                                        return_value=self.latest))
        self.download = self.enterContext(patch.object(
            manifest, "download_apk", side_effect=lambda asset_id, size, apk: apk.write_bytes(APK_BYTES)
        ))
        self.enterContext(redirect_stdout(StringIO()))

    def install_manifest(self, data):
        text = manifest.manifest_text(manifest.release_data(data)[0])
        manifest.write_manifest(self.output, text)
        return text

    def test_local_manifest_keeps_contract(self):
        apk = self.root / self.latest["assets"][0]["name"]
        apk.write_bytes(APK_BYTES)
        expected = copy.deepcopy(self.latest)
        del expected["id"], expected["assets"][0]["id"]
        self.assertEqual(json.loads(manifest.build_manifest(self.latest, apk)), expected)

    def test_local_manifest_rejects_wrong_apk_name(self):
        apk = self.root / "DaysJi-0.1.9-Android.apk"
        apk.write_bytes(APK_BYTES)
        with self.assertRaisesRegex(ValueError, "文件名"):
            manifest.build_manifest(self.latest, apk)

    def test_waits_for_latest_and_the_exact_release_id(self):
        self.get_latest.side_effect = [release("v0.1.9"), release(release_id=11),
                                       self.latest, self.latest]
        self.assertTrue(manifest.sync_latest(self.output, ("v0.2.0", "12")))
        self.assertEqual(self.sleep.call_count, 2)
        asset_id, size, downloaded_path = self.download.call_args.args
        self.assertEqual((asset_id, size), (34, len(APK_BYTES)))
        self.assertFalse(downloaded_path.exists())
        self.assertEqual(json.loads(self.output.read_text())["tag_name"], "v0.2.0")

    def test_waits_for_apk_and_digest(self):
        uploading = release()
        uploading["assets"][0].update(state="new", digest=None)
        self.get_latest.side_effect = [
            manifest.PendingRelease("HTTP 404"), uploading, self.latest, self.latest,
        ]
        self.assertTrue(manifest.sync_latest(self.output, ("v0.2.0", "12")))
        self.download.assert_called_once()

    def test_latest_different_from_newer_event_never_writes(self):
        self.assertFalse(manifest.sync_latest(self.output, ("v0.2.1", "13")))
        self.download.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_delayed_old_event_syncs_actual_latest(self):
        self.assertTrue(manifest.sync_latest(self.output, ("v0.1.9", "11")))
        self.assertEqual(json.loads(self.output.read_text())["tag_name"], "v0.2.0")

    def test_no_downgrade_on_manual_or_automatic_sync(self):
        original = self.install_manifest(release("v0.10.0"))
        for signal in (None, ("v0.1.9", "11")):
            self.assertFalse(manifest.sync_latest(self.output, signal))
        self.download.assert_not_called()
        self.assertEqual(self.output.read_text(), original)

    def test_duplicate_run_skips_download_and_write(self):
        original = self.install_manifest(self.latest)
        with patch.object(manifest, "write_manifest") as write:
            self.assertFalse(manifest.sync_latest(self.output))
        write.assert_not_called()
        self.download.assert_not_called()
        self.assertEqual(self.output.read_text(), original)

    def test_invalid_release_or_asset_never_overwrites(self):
        original = self.install_manifest(release("v0.1.9"))
        asset = self.latest["assets"][0]
        cases = [
            (dict(prerelease=True), "正式版本"),
            (dict(draft=True), "正式版本"),
            (dict(tag_name="v0.2.0-rc.1"), "正式版本标签"),
            (dict(assets=[]), "匹配的 APK"),
            (dict(assets=[dict(asset, name="DaysJi-0.1.9-Android.apk")]), "匹配的 APK"),
            (dict(assets=[asset, asset]), "资产不唯一"),
            (dict(assets=[dict(asset, digest=None)]), "尚未提供摘要"),
            (dict(assets=[dict(asset, digest="sha256:bad")]), "摘要|SHA-256"),
            (dict(assets=[dict(asset, size=True)]), "大小"),
            (dict(assets=[dict(asset, size=manifest.MAX_APK_SIZE + 1)]), "大小"),
            (dict(assets=[dict(asset, browser_download_url="https://example.org/apk")]), "下载地址"),
            (dict(body="大" * (512 * 1024 // 3 + 1)), "客户端读取限制"),
        ]
        for changes, error in cases:
            with self.subTest(error=error):
                self.get_latest.return_value = dict(self.latest, **changes)
                with self.assertRaisesRegex(ValueError, error):
                    manifest.sync_latest(self.output)
                self.assertEqual(self.output.read_text(), original)
        self.download.assert_not_called()

    def test_hash_and_size_mismatch_preserve_previous_manifest(self):
        original = self.install_manifest(release("v0.1.9"))
        for data, error in [(b"short", "大小"), (b"x" * len(APK_BYTES), "摘要")]:
            with self.subTest(error=error):
                self.download.side_effect = lambda asset_id, size, apk: apk.write_bytes(data)
                with self.assertRaisesRegex(ValueError, error):
                    manifest.sync_latest(self.output)
                self.assertEqual(self.output.read_text(), original)

    def test_latest_change_during_download_restarts_validation(self):
        newer = release("v0.2.1", release_id=13, asset_id=35)
        self.get_latest.side_effect = [self.latest, newer, newer, newer]
        self.assertTrue(manifest.sync_latest(self.output))
        self.assertEqual([call.args[0] for call in self.download.call_args_list], [34, 35])
        self.assertEqual(json.loads(self.output.read_text())["tag_name"], "v0.2.1")

    def test_asset_replacement_during_download_restarts_validation(self):
        replaced = release(asset_id=35)
        self.get_latest.side_effect = [self.latest, replaced, replaced, replaced]
        self.assertTrue(manifest.sync_latest(self.output))
        self.assertEqual([call.args[0] for call in self.download.call_args_list], [34, 35])

    def test_invalid_event_id_fails_before_api_call(self):
        with self.assertRaisesRegex(ValueError, "发布事件"):
            manifest.sync_latest(self.output, ("v0.2.0", "$(echo 12)"))
        self.get_latest.assert_not_called()


class GitHubApiTest(unittest.TestCase):
    def test_latest_response_reads_json_and_handles_http_errors(self):
        base = b"HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n"
        with patch.object(manifest.subprocess, "run") as run:
            run.return_value = subprocess.CompletedProcess([], 0, base + b'{"id": 12}', b"")
            self.assertEqual(manifest.get_latest(), {"id": 12})
            self.assertIn("repos/Eki-Raku/DaysJi/releases/latest", run.call_args.args[0])
            run.return_value = subprocess.CompletedProcess([], 1, b"HTTP/2.0 404 Not Found\n", b"")
            with self.assertRaises(manifest.PendingRelease):
                manifest.get_latest()
            run.return_value = subprocess.CompletedProcess([], 1, b"HTTP/2.0 403 Forbidden\n", b"")
            with self.assertRaisesRegex(ValueError, "403"):
                manifest.get_latest()

    def test_download_uses_asset_id_and_rejects_oversized_response(self):
        # 用标准库子进程模拟 gh 输出，实际走流式下载与大小限制。
        with tempfile.TemporaryDirectory() as directory:
            apk = Path(directory) / "fixture.apk"
            command = [manifest.sys.executable, "-c", "import sys; sys.stdout.buffer.write(b'1234')"]
            with patch.object(manifest, "gh_api", return_value=command) as api:
                manifest.download_apk(34, 4, apk)
                api.assert_called_once_with("assets/34", "application/octet-stream")
                self.assertEqual(apk.read_bytes(), b"1234")
                with self.assertRaisesRegex(ValueError, "大小超过"):
                    manifest.download_apk(34, 3, apk)


if __name__ == "__main__":
    unittest.main()
