import base64
import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from server.ai import PHOTO_INSTRUCTIONS, CompatibleModel
from server.app import BODY_LIMIT, create_app
from server.config import SMTP, Model, Settings

MODEL = Model("https://model.invalid/v1", "test-key", "test-model", "隔离测试替身", "仅内存测试")
EMAIL = "journal@example.test"


def entry(item="entry-1", text="2026 年 4 月 5 日换芯", **extra):
    return {
        "id": item,
        "text": text,
        "date": "2026-04-05",
        "time": "09:00",
        "tags": [],
        "object": "",
        "action": "",
        **extra,
    }


def change(value, op, *, kind="entry", item="entry-1", base=0):
    return {"kind": kind, "id": item, "base": base, "opId": op, "value": value, "deleted": value is None}


class API(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "isolation.sqlite3"
        self.clock = 2_000_000_000.0
        self.inbox = {}
        self.fragments = []
        self.on_request = lambda _: None
        self.model_reply = {
            "tags": ["换芯"],
            "object": "",
            "action": "换芯",
            "state": "fact",
            "summary": "2026 年 4 月 5 日换芯",
            "evidence": "2026 年 4 月 5 日换芯",
        }

        def deliver(email, code):
            self.inbox[email] = code

        def complete(fragment):
            self.fragments.append(fragment)
            self.on_request(fragment)
            return self.model_reply

        self.app = create_app(
            Settings(self.db, ("http://127.0.0.1:5173",), model=MODEL),
            deliver=deliver,
            complete=complete,
            now=lambda: self.clock,
            start_worker=False,
        )
        self.client = self.enterContext(TestClient(self.app))

    def post(self, op, data=None, token=None):
        return self.client.post(
            f"/v1/{op}",
            json={} if data is None else data,
            headers={"Authorization": f"Bearer {token}"} if token else {},
        )

    def get_code(self, email=EMAIL):
        self.clock += 61
        self.assertEqual(self.post("auth/code", {"email": email}).json(), {})
        return self.inbox[email.lower()]

    def login(self, email=EMAIL, device="开发设备"):
        code = self.get_code(email)
        response = self.post("auth/login", {"email": email, "code": code, "device": device})
        self.assertEqual(response.status_code, 200)
        return response.json()

    def sync(self, token, *changes):
        return self.post("sync", {"changes": list(changes)}, token)

    def enable(self, token):
        response = self.post("ai/consent", {"enabled": True}, token)
        self.assertEqual(response.status_code, 200)
        return response.json()["aiEpoch"]

    def enqueue(self, token, version=1, item="entry-1"):
        epoch = self.post("me", token=token).json().get("aiEpoch")
        return self.post("ai/run", {"id": item, "version": version, "aiEpoch": epoch}, token)

    def results(self, token):
        return self.post("ai/results", token=token).json()["items"]

    def test_photo_enhancement_needs_consent_and_is_never_queued(self):
        token = self.login()["token"]
        body = {"kind": "text", "content": "墙上的钟", "confirmed": True, "provider": MODEL.provider}
        with patch.object(CompatibleModel, "chat", return_value='{"items":[]}') as chat:
            self.assertEqual(self.post("ai/photo", body, token).status_code, 403)
            self.enable(token)
            for invalid in ({"confirmed": False}, {"provider": "other"}, {"kind": "image"},
                            {"content": "data:image/png;base64,SGVsbG8="}, {"extra": "禁止附带其它草稿"}):
                self.assertIn(self.post("ai/photo", body | invalid, token).status_code, (403, 422))
            chat.assert_not_called()
            self.assertEqual(self.post("ai/photo", body, token).json(), {"output": '{"items":[]}'})
            self.assertEqual(chat.call_args.args[:2], (PHOTO_INSTRUCTIONS, body["content"]))
            for bad_image in ("data:image/jpeg;base64,/9j/AA==", "data:image/png;base64,SGVsbG8="):
                self.assertEqual(self.post("ai/photo", body | {"kind": "image", "content": bad_image}, token).status_code, 422)
            png = ("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
                   "+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            self.assertEqual(self.post("ai/photo", body | {"kind": "image", "content": png}, token).status_code, 200)
            self.assertEqual(chat.call_args.args[2], 8192)
            parts = chat.call_args.args[1]
            self.assertEqual(parts[0], {"type": "text", "text": PHOTO_INSTRUCTIONS})
            self.assertEqual(parts[1:], [{"type": "image_url", "image_url": {"url": png}}])

            def revoke(*_):
                self.post("ai/consent", {"enabled": False}, token)
                return "late"

            chat.side_effect = revoke
            self.assertEqual(self.post("ai/photo", body, token).status_code, 403)
        with sqlite3.connect(self.db) as conn:
            for table in ("jobs", "items"):
                self.assertEqual(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)

    def test_otp_expiry_attempts_rate_and_concurrent_single_use(self):
        code = self.get_code("Journal@example.test")
        self.assertEqual(self.post("auth/code", {"email": EMAIL}).status_code, 429)
        payload = {"email": EMAIL, "code": code, "device": "开发一号"}
        self.clock += 600
        self.assertEqual(self.post("auth/login", payload).status_code, 400)

        code = self.get_code()
        payload["code"] = f"{(int(code) + 1) % 1_000_000:06d}"
        for _ in range(5):
            self.assertEqual(self.post("auth/login", payload).status_code, 400)
        payload["code"] = code
        self.assertEqual(self.post("auth/login", payload).status_code, 400)

        payload["code"] = self.get_code()
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda _: self.post("auth/login", payload), range(2)))
        self.assertEqual(sorted(response.status_code for response in responses), [200, 400])
        success = next(response.json() for response in responses if response.status_code == 200)
        self.assertEqual(success["email"], EMAIL)
        self.assertEqual(self.login()["userId"], success["userId"])
        self.assertEqual(self.post("auth/code", {"email": EMAIL}).status_code, 429)

    def test_sessions_revoke_logout_delete_and_account_isolation(self):
        one = self.login()
        two = self.login(device="开发二号")
        other = self.login("other@example.test")
        token = one["token"]
        self.assertEqual(one["userId"], two["userId"])
        self.assertNotEqual(one["userId"], other["userId"])
        profile = self.post("me", token=token).json()
        self.assertEqual({d["id"] for d in profile["devices"]}, {one["deviceId"], two["deviceId"]})
        self.assertEqual(
            set(profile),
            {"userId", "email", "deviceId", "devices", "vaultAuthorized", "ai", "aiEpoch", "configured", "provider", "retention"},
        )
        self.assertFalse(profile["ai"])
        self.assertTrue(profile["configured"])
        self.assertEqual(self.sync(token, change(entry(), "create")).status_code, 200)
        self.assertEqual(self.sync(other["token"]).json()["items"], [])
        self.post("devices/revoke", {"id": other["deviceId"]}, token)
        self.assertEqual(self.post("me", token=other["token"]).status_code, 200)
        self.post("devices/revoke", {"id": two["deviceId"]}, token)
        self.assertEqual(self.sync(two["token"]).status_code, 401)

        another = self.login()
        self.assertEqual(self.post("logout", token=another["token"]).json(), {})
        self.assertEqual(self.post("me", token=another["token"]).status_code, 401)
        self.assertEqual(
            self.post("account/delete", {"code": self.inbox[EMAIL]}, token).status_code, 400
        )
        self.assertEqual(self.post("account/delete", {"code": self.get_code()}, token).json(), {})
        self.assertEqual(self.sync(token).status_code, 401)
        self.assertEqual(self.sync(other["token"]).status_code, 200)
        with sqlite3.connect(self.db) as conn:
            for table in ("items", "operations", "jobs"):
                self.assertEqual(
                    conn.execute(
                        f"SELECT count(*) FROM {table} WHERE account = ?", (one["userId"],)
                    ).fetchone()[0],
                    0,
                )
        fresh = self.login()
        self.assertNotEqual(fresh["userId"], one["userId"])
        self.assertEqual(self.sync(fresh["token"]).json()["items"], [])
        self.clock += 30 * 24 * 3600
        self.assertEqual(self.post("me", token=fresh["token"]).status_code, 401)

    def test_unconfigured_and_failed_email_delivery(self):
        def fail_delivery(_email, code):
            raise RuntimeError(code)

        for deliver in (None, fail_delivery):
            with TestClient(
                create_app(Settings(self.db), deliver=deliver, start_worker=False)
            ) as client:
                response = client.post("/v1/auth/code", json={"email": EMAIL})
                self.assertEqual(response.status_code, 503)
                self.assertEqual(set(response.json()), {"error"})
                response = client.post(
                    "/v1/auth/login", json={"email": EMAIL, "code": "123456", "device": "开发"}
                )
                self.assertEqual(response.status_code, 503 if deliver is None else 400)
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM codes").fetchone()[0], 0)

    def test_sync_replay_conflict_atomicity_and_tombstone(self):
        a, b = self.login()["token"], self.login()["token"]
        first = change(
            entry(icon="tree", periods={"2026-04": {"title": "手工标题", "selected": True}}), "first"
        )
        created = self.sync(a, first).json()["items"][0]
        self.assertEqual(created["version"], 1)
        self.assertEqual(self.sync(b, first).json()["items"], [created])
        self.assertEqual(self.sync(a, change(entry(text="变动"), "first")).status_code, 400)
        update = change(entry(text="改订"), "update", base=1)
        preferences = change(
            {"timeZone": "Asia/Taipei", "due": True, "deviceIds": [], "omitted": []},
            "preferences",
            kind="preferences",
            item="main",
        )
        conflict = self.sync(b, preferences, update, change(entry(text="过期"), "old")).json()
        self.assertEqual(conflict, {"items": [created], "conflicts": [created]})
        self.assertEqual(self.sync(a, preferences, update).json()["conflicts"], [])
        self.assertEqual(self.sync(b, change(None, "delete", base=2)).status_code, 200)
        resurrect = self.sync(a, change(entry(), "resurrect", base=3)).json()
        tombstone = {"kind": "entry", "id": "entry-1", "version": 3, "deleted": True, "value": None}
        self.assertEqual(resurrect["conflicts"], [tombstone])
        self.assertEqual(self.sync(a, first).json()["items"][0], tombstone)
        with sqlite3.connect(self.db) as conn:
            self.assertIsNone(conn.execute("SELECT value FROM items WHERE kind = 'entry'").fetchone()[0])
            self.assertEqual(conn.execute("SELECT count(*) FROM operations").fetchone()[0], 4)

    def test_revision_scope_and_purge(self):
        token = self.login()["token"]
        other = self.login("another@example.test")["token"]
        original = entry()
        self.sync(token, change(original, "one"))
        self.sync(token, change(entry(text="已修改"), "two", base=1))

        def versions(key):
            return self.post("sync", {"history": "entry-1"}, key).json()["versions"]

        self.assertEqual(versions(token)[0]["value"], original)
        self.assertEqual(versions(other), [])
        self.sync(token, change(None, "three", base=2))
        self.assertEqual(versions(token), [])
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM entry_history").fetchone()[0], 0)

    def test_vault_recovery_and_revocation_do_not_follow_a_new_login(self):
        first = self.login()
        second = self.login(device="模拟器 B")
        a, b = first["token"], second["token"]
        cipher = {"ciphertext": base64.b64encode(b"sample").decode()}
        vault = change(cipher, "v1", kind="vault", item="root")
        envelope = change(cipher, "r1", kind="envelope", item="root")
        proof = "a" * 43
        self.assertEqual(self.post("sync", {"changes": [vault, envelope], "registerVault": proof}, a).status_code, 200)
        self.assertTrue(self.post("me", token=a).json()["vaultAuthorized"])
        self.assertFalse(self.post("me", token=b).json()["vaultAuthorized"])
        self.assertEqual([r["kind"] for r in self.sync(b).json()["items"]], ["envelope"])
        self.assertEqual(self.sync(b, vault).status_code, 403)
        self.assertEqual(self.post("sync", {"vaultProof": "b"*43}, b).status_code, 403)
        self.assertEqual(self.post("sync", {"vaultProof": proof}, b).status_code, 200)
        self.assertTrue(self.post("me", token=b).json()["vaultAuthorized"])
        self.assertEqual(self.post("devices/revoke", {"id": second["deviceId"]}, a).status_code, 200)
        self.assertEqual(self.sync(b).status_code, 401)
        revoked = self.login(device="模拟器 B")
        again = revoked["token"]
        update = change(cipher, "v2", base=1, kind="vault", item="root")
        self.assertEqual(self.sync(a, update).status_code, 200)
        self.assertFalse(self.post("me", token=again).json()["vaultAuthorized"])
        self.assertFalse(any(r["kind"] == "vault" for r in self.sync(again).json()["items"]))
        invitation = change(cipher, "offer", kind="envelope", item=revoked["deviceId"])
        self.assertEqual(self.post("sync", {"changes": [invitation], "inviteProof": "c"*43}, a).status_code, 200)
        self.clock += 601
        self.assertEqual(self.post("sync", {"vaultProof": "c"*43}, again).status_code, 403)
        invitation.update(base=1, opId="offer2")
        self.assertEqual(self.post("sync", {"changes": [invitation], "inviteProof": "d"*43}, a).status_code, 200)
        unlocked = self.post("sync", {"vaultProof": "d"*43}, again)
        self.assertEqual([r["version"] for r in unlocked.json()["items"] if r["kind"] == "vault"], [2])
        self.assertEqual(self.post("sync", {"vaultProof": "d"*43}, again).status_code, 403)

    def test_private_move_is_atomic_and_suppresses_old_content_for_other_devices(self):
        a, b = self.login()["token"], self.login()["token"]
        cipher = {"ciphertext": base64.b64encode(b"opaque").decode()}
        vault = change(cipher, "v1", kind="vault", item="root")
        envelope = change(cipher, "r1", kind="envelope", item="root")
        self.assertEqual(self.post("sync", {"changes": [vault, envelope], "registerVault": "a"*43}, a).status_code, 200)
        self.assertEqual(self.sync(a, change(entry(), "source")).status_code, 200)
        self.enable(a)
        self.enqueue(a)
        move = {**change(None, "move", base=1), "privacyTransfer": True}
        self.assertEqual(self.sync(a, move).status_code, 409)
        stale = change(cipher, "bad", base=0, kind="vault", item="root")
        self.assertTrue(self.sync(a, move, stale).json()["conflicts"])
        original = next(r for r in self.sync(b).json()["items"] if r["kind"] == "entry")
        self.assertEqual(original["value"], entry())
        self.assertNotIn("privacyTransfer", original)
        sealed = change(cipher, "v2", base=1, kind="vault", item="root")
        self.assertEqual(self.sync(b, move, sealed).status_code, 403)
        for _ in range(2):
            self.assertEqual(self.sync(a, move, sealed).json()["conflicts"], [])
        visible = self.sync(b).json()["items"]
        tombstone = next(r for r in visible if r["kind"] == "entry")
        self.assertTrue(tombstone["privacyTransfer"])
        self.assertTrue(tombstone["deleted"])
        self.assertIsNone(tombstone["value"])
        self.assertFalse(any(r["kind"] == "vault" for r in visible))
        self.assertEqual(self.results(a), [])
        self.assertTrue(self.sync(b, change(entry(), "delayed", base=1)).json()["conflicts"])

    def test_plaintext_private_fields_and_drafts_rejected(self):
        token = self.login()["token"]
        private_id = "d5b43ce3953a4fa8ba9876df64819721"
        cipher = {"ciphertext": base64.b64encode(b"test-only opaque packet").decode()}
        vault = change(cipher, "vault", kind="vault", item=private_id)
        envelope = change(cipher, "envelope", kind="envelope", item="root")
        bad = [
            change(entry(private=True), "x"),
            change(entry(draftChain="draft"), "x"),
            change(entry(text="data:image/png;base64,aaaa"), "x"),
            change({"unexpected": {"private": False}}, "x", kind="preferences", item="main"),
            change({"drafts": []}, "x", kind="preferences", item="main"),
            change({"dark": True}, "x", kind="preferences", item="main"),
            change({**cipher, "key": "dev-secret"}, "x", kind="vault", item=private_id),
            change({"ciphertext": "bad!"}, "x", kind="vault", item=private_id),
            change(cipher, "x", kind="vault", item="readable-id"),
        ]
        for payload in bad:
            with self.subTest(payload=payload):
                self.assertEqual(self.sync(token, vault, payload).status_code, 400)
                self.assertEqual(self.sync(token).json()["items"], [])
        self.assertEqual(self.sync(token, vault, envelope).status_code, 403)
        root = change(cipher, "root-vault", kind="vault", item="root")
        result = self.post("sync", {"changes": [root, envelope], "registerVault": "a" * 43}, token).json()
        self.assertEqual(
            {row["kind"]: row["value"] for row in result["items"]}, {"vault": cipher, "envelope": cipher}
        )
        self.enable(token)
        self.assertEqual(self.enqueue(token, item="root").status_code, 409)
        self.assertFalse(self.app.state.ai.process_next())

    def test_ai_extracts_same_source_without_identifiers_and_clears(self):
        token = self.login()["token"]
        second = self.login()["token"]
        value = entry(
            text=f"2026 年 4 月 5 日换芯，邮箱 {EMAIL}，条目 entry-1", hidden=True, title="不发送标题"
        )
        self.sync(token, change(value, "item"))
        self.assertEqual(self.enqueue(token).status_code, 403)
        self.enable(token)
        self.assertEqual(self.results(token), [])
        self.assertEqual(self.enqueue(token, version=2).status_code, 409)
        self.assertEqual(self.enqueue(token).json(), {})
        self.assertEqual(self.enqueue(second).json(), {})
        self.assertEqual(self.results(second), [{"id": "entry-1", "version": 1, "status": "pending"}])
        self.assertTrue(self.app.state.ai.process_next())
        self.assertFalse(self.app.state.ai.process_next())
        self.assertEqual(self.fragments, ["2026 年 4 月 5 日换芯，邮箱 █，条目 █"])
        self.assertEqual(
            self.results(second),
            [{"id": "entry-1", "version": 1, "status": "ready", **self.model_reply}],
        )
        self.assertEqual(self.sync(token).json()["items"][0]["value"], value)
        self.post("ai/consent", {"enabled": False}, second)
        self.assertEqual(self.results(token)[0]["status"], "ready")
        self.post("ai/clear", token=second)
        self.assertEqual(self.results(token), [])

    def test_ai_rejects_unsupported_or_false_completion_and_can_retry(self):
        token = self.login()["token"]
        self.enable(token)
        examples = [
            ("本来打算周五签约，后来没签", "签约", "negative"),
            ("下个月可能搬家", "搬家", "pending"),
            ("90 天后换芯", "换芯", "pending"),
        ]
        for version, (text, action, state) in enumerate(examples, 1):
            self.sync(token, change(entry(text=text), f"update-{version}", base=version - 1))
            self.model_reply = {
                "tags": [],
                "object": "",
                "action": action,
                "state": "fact",
                "summary": action,
                "evidence": text,
            }
            self.enqueue(token, version)
            self.app.state.ai.process_next()
            self.assertEqual(self.results(token)[0]["status"], "failed")
            self.model_reply.update(state=state, summary=text, tags=["原文没有这个词"])
            self.enqueue(token, version)
            self.app.state.ai.process_next()
            self.assertEqual(self.results(token)[0]["status"], "failed")
            self.model_reply["tags"] = []
            self.enqueue(token, version)
            self.app.state.ai.process_next()
            self.assertEqual(self.results(token)[0]["state"], state)
        self.assertEqual(len(self.sync(token).json()["items"]), 1)

    def test_ai_withdrawal_clear_logout_update_and_private_conversion_discard_inflight(self):
        token = self.login()["token"]
        other = self.login()["token"]
        self.enable(token)
        self.sync(token, change(entry(), "create"))
        self.enqueue(token)
        self.post("ai/consent", {"enabled": False}, other)
        self.enable(other)
        self.assertFalse(self.app.state.ai.process_next())

        def clear_and_restart(_fragment):
            self.post("ai/clear", token=other)
            self.enqueue(other)

        self.on_request = clear_and_restart
        self.enqueue(token)
        self.app.state.ai.process_next()
        self.assertEqual(self.results(other)[0]["status"], "pending")
        self.on_request = lambda _: self.sync(other, change(entry(text="换了净水芯"), "edit", base=1))
        self.app.state.ai.process_next()
        self.assertEqual(self.results(other), [])

        self.enqueue(token, 2)
        self.on_request = lambda _: self.post("logout", token=token)
        self.app.state.ai.process_next()
        self.assertEqual(self.results(other), [])

        self.enqueue(other, 2)
        opaque = {"ciphertext": "dGVzdC1wYWNrZXQ="}
        changes = [
            {**change(None, "move-to-vault", base=2), "privacyTransfer": True},
            change(opaque, "sealed", kind="vault", item="root"),
            change(opaque, "recovery", kind="envelope", item="root"),
        ]
        self.on_request = lambda _: self.post("sync", {"changes": changes, "registerVault": "b" * 43}, other)
        self.app.state.ai.process_next()
        self.assertEqual(self.results(other), [])
        self.assertEqual(
            {row["kind"]: row["value"] for row in self.sync(other).json()["items"]},
            {"entry": None, "vault": opaque, "envelope": opaque},
        )

    def test_authorization_change_and_expired_sessions_stop_pending_request(self):
        token = self.login()["token"]
        other = self.login()["token"]
        self.enable(token)
        self.sync(token, change(entry(), "create"))
        self.enqueue(token)
        self.on_request = lambda _: self.post("ai/consent", {"enabled": False}, other)
        self.app.state.ai.process_next()
        self.assertEqual(self.results(other), [])
        self.assertFalse(self.post("me", token=token).json()["ai"])

        self.enable(token)
        self.enqueue(token)
        changed = Model("https://different.invalid/v1", "test-key", "model", "新提供方", "测试")
        with TestClient(
            create_app(Settings(self.db, model=changed), now=lambda: self.clock, start_worker=False)
        ) as client:
            headers = {"Authorization": f"Bearer {other}"}
            self.assertFalse(client.post("/v1/me", json={}, headers=headers).json()["ai"])
            self.assertEqual(
                client.post(
                    "/v1/ai/run", json={"id": "entry-1", "version": 1}, headers=headers
                ).status_code,
                403,
            )
        self.clock += 30 * 24 * 3600
        self.assertTrue(self.app.state.ai.process_next())
        self.assertEqual(len(self.fragments), 1)

    def test_http_errors_are_safe_and_cors_uses_explicit_origins(self):
        token = self.login()["token"]
        response = self.client.post("/v1/sync", content=b"x" * (BODY_LIMIT + 1))
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        response = self.post("ai/consent", {"enabled": "secret-data"}, token)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(set(response.json()), {"error"})
        self.assertNotIn("secret-data", response.text)
        self.assertEqual(self.post("nonexistent").status_code, 404)
        self.assertEqual(self.client.get("/v1/me").status_code, 405)
        with_headers = {
            "Origin": "http://127.0.0.1:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization, content-type",
        }
        self.assertEqual(self.client.options("/v1/me", headers=with_headers).status_code, 200)
        self.assertEqual(
            self.client.options(
                "/v1/me", headers={**with_headers, "Origin": "https://other.invalid"}
            ).status_code,
            400,
        )


class Transport(unittest.TestCase):
    def test_lifespan_worker_processes_a_queued_record(self):
        processed = Event()
        inbox = {}

        def complete(fragment):
            processed.set()
            return {
                "tags": ["换芯"],
                "object": "",
                "action": "换芯",
                "state": "fact",
                "summary": fragment,
                "evidence": fragment,
            }

        with tempfile.TemporaryDirectory() as temp:
            app = create_app(
                Settings(Path(temp) / "worker.sqlite3", model=MODEL),
                deliver=inbox.__setitem__,
                complete=complete,
            )
            with TestClient(app) as client:
                self.assertEqual(client.post("/v1/auth/code", json={"email": EMAIL}).status_code, 200)
                login = client.post(
                    "/v1/auth/login", json={"email": EMAIL, "code": inbox[EMAIL], "device": "开发"}
                )
                headers = {"Authorization": f"Bearer {login.json()['token']}"}
                consent = client.post("/v1/ai/consent", json={"enabled": True}, headers=headers)
                self.assertEqual(consent.status_code, 200)
                self.assertEqual(
                    client.post(
                        "/v1/sync", json={"changes": [change(entry(), "first")]}, headers=headers
                    ).status_code,
                    200,
                )
                self.assertEqual(
                    client.post(
                        "/v1/ai/run",
                        json={"id": "entry-1", "version": 1, "aiEpoch": consent.json()["aiEpoch"]},
                        headers=headers,
                    ).status_code,
                    200,
                )
                self.assertTrue(processed.wait(3))
                deadline = monotonic() + 2
                while monotonic() < deadline:
                    status = client.post("/v1/ai/results", json={}, headers=headers).json()["items"][0][
                        "status"
                    ]
                    if status != "pending":
                        break
                    sleep(0.01)
                self.assertEqual(status, "ready")

    def test_smtp_upgrades_to_tls_before_login_and_delivery(self):
        config = SMTP("smtp.invalid", 587, "sender@example.test", "test-user", "test-password")
        with patch("server.config.smtplib.SMTP") as smtp:
            config.deliver(EMAIL, "123456")
            client = smtp.return_value
            self.assertEqual(
                [call[0] for call in client.method_calls], ["starttls", "login", "send_message"]
            )
            message = client.send_message.call_args.args[0]
            self.assertEqual(message["To"], EMAIL)
            self.assertIn("123456", message.get_content())

    def test_rejects_truncated_page_even_if_first_entry_is_valid_json(self):
        choice = {"finish_reason": "length", "message": {"content": '{"items":[{"text":"第一条"}]}'}}
        with patch("server.ai.httpx.Client") as client:
            stream = client.return_value.__enter__.return_value.stream.return_value.__enter__.return_value
            stream.iter_bytes.return_value = [json.dumps({"choices": [choice]}).encode()]
            with self.assertRaisesRegex(ValueError, "incomplete page"):
                CompatibleModel(MODEL).chat(PHOTO_INSTRUCTIONS, [{"type": "image_url"}], 8192)

    def test_compatible_https_wire_protocol_without_network(self):
        observed = []

        def fake(request):
            observed.append(request)
            return httpx.Response(200, json={"choices": [{"message": {"content": '{"state":"fact"}'}}]})

        original_client = httpx.Client
        with patch(
            "server.ai.httpx.Client",
            side_effect=lambda **kw: original_client(**kw, transport=httpx.MockTransport(fake)),
        ) as configured:
            self.assertEqual(CompatibleModel(MODEL)("原文片段"), {"state": "fact"})
        (request,) = observed
        self.assertEqual(str(request.url), "https://model.invalid/v1/chat/completions")
        self.assertEqual(request.headers["Authorization"], "Bearer test-key")
        body = json.loads(request.content)
        self.assertEqual(body["model"], "test-model")
        self.assertEqual(body["messages"][1], {"role": "user", "content": "原文片段"})
        self.assertNotIn("user", body)
        self.assertFalse(configured.call_args.kwargs["follow_redirects"])
        with self.assertRaises(ValueError):
            Model("http://model.invalid/v1", "test-key", "test-model", "测试", "测试")


if __name__ == "__main__":
    unittest.main()
