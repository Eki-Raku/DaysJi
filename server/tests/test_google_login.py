import hashlib
import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from threading import Event
from time import time
from types import SimpleNamespace
from unittest.mock import patch

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from google.auth import crypt, jwt
from google.auth.exceptions import TransportError
from google.oauth2 import id_token

from server.app import create_app
from server.backup import create, restore
from server.config import Settings
from server.db import Database
from server.google_login import CHALLENGE_LIMIT, CHALLENGE_TTL, RATE_WINDOW, VERIFY_LIMIT

WEB = "daysji-test-web.apps.googleusercontent.com"
IOS = "daysji-test-ios.apps.googleusercontent.com"
ANDROID = "daysji-test-android.apps.googleusercontent.com"
EMAIL = "journal@example.test"
DEVICE = "开发测试设备"
TOKEN = "isolated-id-token"


class GoogleAPI(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.database = Path(temp) / "isolation.sqlite3"
        self.settings = Settings(
            self.database, google_web_client_id=WEB, google_ios_client_id=IOS,
            google_android_client_id=ANDROID,
        )
        self.clock = int(time())
        self.inbox = {}
        self.official_verify = id_token.verify_oauth2_token
        self.verify = self.enterContext(patch("server.google_login.id_token.verify_oauth2_token"))
        self.cert_request = self.enterContext(patch("server.google_login.Request"))
        self.cert_request.return_value.side_effect = AssertionError("禁止在隔离测试中访问真实 Google 服务")
        self.client = self.open_client(self.settings)

    def open_client(self, settings):
        app = create_app(
            settings, deliver=self.inbox.__setitem__, now=lambda: self.clock, start_worker=False,
        )
        return self.enterContext(TestClient(app))

    def post(self, route, body=None, *, token=None, client=None):
        return (client or self.client).post(
            f"/v1/{route}", json={} if body is None else body,
            headers={"Authorization": f"Bearer {token}"} if token else {},
        )

    def credential(self, platform="android", *, device=DEVICE, client=None, **claim_overrides):
        body = {"platform": platform, "device": device}
        response = self.post("auth/google/challenge", body, client=client)
        self.assertEqual(response.status_code, 200, response.text)
        challenge = response.json()
        self.assertEqual(set(challenge), {"nonce", "clientId"})
        self.assertEqual(challenge["clientId"], WEB if platform == "android" else IOS)
        self.verify.return_value = {
            "iss": "https://accounts.google.com", "aud": challenge["clientId"],
            "iat": self.clock, "exp": self.clock + 3600, "sub": "123456", "azp": ANDROID,
            "nonce": challenge["nonce"], "email": EMAIL, "email_verified": True,
            **claim_overrides,
        }
        return {**body, "nonce": challenge["nonce"], "idToken": TOKEN}

    def google_login(self, platform="android", **claims):
        response = self.post("auth/google", self.credential(platform, **claims))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def otp_code(self, email=EMAIL):
        response = self.post("auth/code", {"email": email})
        self.assertEqual(response.status_code, 200)
        return self.inbox[email]

    def test_native_audience_session_and_stable_subject(self):
        first = self.google_login()
        self.assertEqual(set(first), {"token", "userId", "email", "deviceId", "provider"})
        self.assertEqual(first["provider"], "google")
        self.assertEqual(self.verify.call_args.args[0], TOKEN)
        self.assertEqual(self.verify.call_args.kwargs, {"audience": WEB})

        second = self.google_login(
            "ios", email="changed@example.test", email_verified="true", iss="accounts.google.com",
        )
        self.assertEqual(self.verify.call_args.kwargs, {"audience": IOS})
        self.assertEqual(second["userId"], first["userId"])
        self.assertEqual(second["email"], EMAIL)
        self.assertNotEqual(second["deviceId"], first["deviceId"])
        profile = self.post("me", token=second["token"]).json()
        self.assertEqual(profile["userId"], first["userId"])
        self.assertFalse(profile["vaultAuthorized"])

    def test_android_release_and_previous_presenters_are_exact(self):
        release = "release.apps.googleusercontent.com"
        env = {
            "DAYSJI_DB_PATH": str(self.database), "DAYSJI_GOOGLE_WEB_CLIENT_ID": WEB,
            "DAYSJI_GOOGLE_ANDROID_CLIENT_ID": ANDROID, "DAYSJI_GOOGLE_ANDROID_RELEASE_CLIENT_ID": release,
        }
        with patch.dict("os.environ", env, clear=True):
            client = self.open_client(Settings.from_env())
        user = None
        for presenter in (ANDROID, release, release + ".fake", None, "", IOS, [release]):
            with self.subTest(presenter=presenter):
                body = self.credential(client=client, azp=presenter)
                result = self.post("auth/google", body, client=client)
                if presenter in (ANDROID, release):
                    self.assertEqual(result.status_code, 200)
                    identity = result.json()["userId"]
                    if user is not None:
                        self.assertEqual(user, identity)
                    user = identity
                else:
                    self.assertEqual(result.status_code, 401)

    def test_each_platform_configuration_is_independent(self):
        env = {
            "DAYSJI_DB_PATH": str(self.database), "DAYSJI_GOOGLE_WEB_CLIENT_ID": f" {WEB} ",
            "DAYSJI_GOOGLE_IOS_CLIENT_ID": f" {IOS} ", "DAYSJI_GOOGLE_ANDROID_CLIENT_ID": ANDROID,
        }
        with patch.dict("os.environ", env, clear=True):
            settings = Settings.from_env()
        self.assertEqual(settings, self.settings)

        for enabled, disabled, overrides in (
            ("android", "ios", {"google_ios_client_id": "", "google_android_client_id": ""}),
            ("ios", "android", {"google_web_client_id": ""}),
        ):
            with self.subTest(enabled=enabled):
                client = self.open_client(replace(settings, **overrides))
                self.assertEqual(self.post("auth/google/challenge", {
                    "platform": disabled, "device": DEVICE,
                }, client=client).status_code, 503)
                credential = self.credential(enabled, client=client, azp=None)
                self.assertEqual(self.post("auth/google", credential, client=client).status_code, 200)
                self.assertEqual(self.post("auth/google", {
                    **credential, "platform": disabled,
                }, client=client).status_code, 503)

    def test_strict_claims_and_invalid_signature_do_not_create_sessions(self):
        for claim, invalid in (
            ("iss", "https://other.example.test"), ("aud", IOS), ("aud", [WEB]),
            ("exp", self.clock), ("exp", str(self.clock + 60)), ("nonce", None),
            ("nonce", hashlib.sha256(b"another-nonce").hexdigest()), ("email_verified", False),
            ("email_verified", "false"), ("email_verified", 1), ("email", "bad"),
            ("sub", ""), ("azp", IOS), ("azp", None),
        ):
            with self.subTest(claim=claim, invalid=invalid):
                response = self.post("auth/google", self.credential(**{claim: invalid}))
                self.assertEqual(response.status_code, 401, response.text)
                self.assertNotIn(TOKEN, response.text)

        body = self.credential()
        self.verify.side_effect = ValueError(TOKEN)
        with self.assertNoLogs("server", level="DEBUG"):
            response = self.post("auth/google", body)
        self.assertEqual(response.status_code, 401)
        self.assertNotIn(TOKEN, response.text)
        self.verify.side_effect = None
        self.assertEqual(self.post("auth/google", body).status_code, 401)

        with Database(self.database).transaction(write=False) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM accounts").fetchone()[0], 0)

    def local_google_signer(self):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        private_pem = key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
        )
        public_pem = key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo,
        )
        signer = crypt.RSASigner.from_string(private_pem, key_id="test-key")
        self.cert_request.return_value.side_effect = None
        self.cert_request.return_value.return_value = SimpleNamespace(
            status=200, data=json.dumps({"test-key": public_pem.decode()}).encode(),
        )
        self.verify.side_effect = self.official_verify
        return signer

    def test_official_verifier_with_local_certificate(self):
        signer = self.local_google_signer()
        for expected in (200, 401):
            body = self.credential()
            valid_token = jwt.encode(signer, self.verify.return_value).decode()
            if expected == 401:
                unsigned, signature = valid_token.rsplit(".", 1)
                valid_token = unsigned + "." + ("A" if signature[0] != "A" else "B") + signature[1:]
            response = self.post("auth/google", {**body, "idToken": valid_token})
            self.assertEqual(response.status_code, expected, response.text)
        self.assertEqual(self.cert_request.return_value.call_args.kwargs, {"timeout": 5, "method": "GET"})

    def test_signed_deletion_invalidates_pending_google_logins_and_backup_identity(self):
        signer = self.local_google_signer()

        def signed_request():
            body = self.credential()
            return {**body, "idToken": jwt.encode(signer, self.verify.return_value).decode()}

        # Simulate a leftover email code on an older Google account.
        self.otp_code()
        db = Database(self.database)
        with db.transaction(write=False) as conn:
            email_code = tuple(conn.execute("SELECT * FROM codes").fetchone())
        login = self.post("auth/google", signed_request()).json()
        in_flight = signed_request()
        waiting = signed_request()
        deletion = signed_request()
        with db.transaction() as conn:
            conn.execute("INSERT INTO codes VALUES (?, ?, ?, ?, ?, ?, ?)", email_code)
        snapshot = create(self.database, self.database.parent / "snapshots")
        verifying = Event()
        proceed = Event()

        def verify(token, *args, **kwargs):
            if token == in_flight["idToken"]:
                verifying.set()
                if not proceed.wait(5):
                    raise AssertionError("隔离验证等待超时")
            return self.official_verify(token, *args, **kwargs)

        self.verify.side_effect = verify
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.post, "auth/google", in_flight)
            try:
                self.assertTrue(verifying.wait(5))
                response = self.post("account/delete/google", deletion, token=login["token"])
                self.assertEqual(response.status_code, 200, response.text)
            finally:
                proceed.set()
            self.assertEqual(future.result().status_code, 401)
        self.assertEqual(self.post("auth/google", waiting).status_code, 401)
        self.assertEqual(self.post("me", token=login["token"]).status_code, 401)
        with db.transaction(write=False) as conn:
            for table in ("accounts", "codes", "google_challenges", "google_identities"):
                self.assertEqual(conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)

        fresh = self.post("auth/google", signed_request()).json()
        self.assertNotEqual(fresh["userId"], login["userId"])
        restored = self.database.with_name("restored.sqlite3")
        restore(snapshot, self.database, restored)
        with Database(restored).transaction(write=False) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM google_identities").fetchone()[0], 0)

    def test_delete_does_not_invalidate_another_users_challenge(self):
        signed_in = self.google_login()
        waiting = self.credential(sub="second", email="second@example.test")
        other_claims = self.verify.return_value
        self.assertEqual(self.post(
            "account/delete/google", self.credential(), token=signed_in["token"],
        ).status_code, 200)
        self.verify.return_value = other_claims
        response = self.post("auth/google", waiting)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["email"], "second@example.test")
        with Database(self.database).transaction(write=False) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM google_exclusions").fetchone()[0], 0)

    def test_challenge_validation_and_concurrent_single_use(self):
        body = self.credential()
        for changed in ({"platform": "ios"}, {"device": "另一台设备"}):
            self.assertEqual(self.post("auth/google", {**body, **changed}).status_code, 401)
        self.verify.assert_not_called()
        with ThreadPoolExecutor(max_workers=2) as pool:
            status = list(pool.map(lambda _: self.post("auth/google", body).status_code, range(2)))
        self.assertEqual(sorted(status), [200, 401])
        self.verify.assert_called_once()

        expired = self.credential()
        self.clock += CHALLENGE_TTL
        self.assertEqual(self.post("auth/google", expired).status_code, 401)
        self.verify.assert_called_once()
        self.assertEqual(self.post("auth/google", {**body, "nonce": "no"}).status_code, 422)
        self.assertEqual(self.post("auth/google/challenge", {"platform": "desktop", "device": DEVICE}).status_code, 422)

    def test_challenge_expires_during_verification_and_transport_failure_consumes_it(self):
        body = self.credential()

        def verify_slow(*args, **kwargs):
            self.clock += CHALLENGE_TTL
            return self.verify.return_value

        self.verify.side_effect = verify_slow
        self.assertEqual(self.post("auth/google", body).status_code, 401)
        body = self.credential()
        self.verify.side_effect = TransportError(TOKEN)
        response = self.post("auth/google", body)
        self.assertEqual(response.status_code, 503)
        self.assertNotIn(TOKEN, response.text)
        self.verify.side_effect = None
        self.assertEqual(self.post("auth/google", body).status_code, 401)

    def test_challenge_and_verify_rate_limits(self):
        challenge = {"platform": "ios", "device": DEVICE}
        for _ in range(CHALLENGE_LIMIT):
            self.assertEqual(self.post("auth/google/challenge", challenge).status_code, 200)
        self.assertEqual(self.post("auth/google/challenge", challenge).status_code, 429)
        self.clock += RATE_WINDOW
        self.assertEqual(self.post("auth/google/challenge", challenge).status_code, 200)

        credential = {**challenge, "nonce": "A" * 43, "idToken": TOKEN}
        for _ in range(VERIFY_LIMIT):
            self.assertEqual(self.post("auth/google", credential).status_code, 401)
        self.assertEqual(self.post("auth/google", credential).status_code, 429)
        self.verify.assert_not_called()

    def test_email_collision_and_otp_isolation(self):
        otp_email = "otp@example.test"
        otp = {"email": otp_email, "device": DEVICE, "code": self.otp_code(otp_email)}
        legacy = self.post("auth/login", otp).json()
        self.assertEqual(self.post("auth/google", self.credential(email=otp_email.upper())).status_code, 409)
        self.assertEqual(self.post("me", token=legacy["token"]).status_code, 200)

        stale = self.otp_code()
        google = self.google_login()
        self.assertEqual(self.post("auth/google", self.credential(sub="654321")).status_code, 409)
        self.assertEqual(self.post("auth/login", {**otp, "email": EMAIL, "code": stale}).status_code, 400)
        self.assertEqual(self.post("account/delete", {"code": stale}, token=google["token"]).status_code, 403)
        self.clock += 61
        self.inbox.clear()
        self.assertEqual(self.post("auth/code", {"email": EMAIL}).json(), {})
        self.assertNotIn(EMAIL, self.inbox)
        self.assertEqual(self.post("me", token=google["token"]).status_code, 200)

    def test_existing_database_keeps_its_otp_account(self):
        legacy_db = self.database.with_name("legacy.sqlite3")
        with sqlite3.connect(legacy_db) as conn:
            conn.execute(
                """CREATE TABLE accounts (
                       id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
                       ai INTEGER NOT NULL DEFAULT 0, ai_policy TEXT
                   )""",
            )
            conn.execute("INSERT INTO accounts (id, email) VALUES (?, ?)", ("legacy-account", EMAIL))
        client = self.open_client(replace(self.settings, database=legacy_db))
        self.assertEqual(self.post("auth/google", self.credential(client=client), client=client).status_code, 409)
        self.assertEqual(self.post("auth/code", {"email": EMAIL}, client=client).json(), {})
        existing = self.post("auth/login", {
            "email": EMAIL, "code": self.inbox[EMAIL], "device": DEVICE,
        }, client=client)
        self.assertEqual(existing.status_code, 200)
        self.assertEqual(existing.json()["userId"], "legacy-account")

    def test_delete_requires_bearer_fresh_challenge_and_same_subject(self):
        before_session = self.credential()
        previous_claims = self.verify.return_value
        self.clock += 1
        first = self.google_login()
        second = self.google_login("ios")
        other = self.google_login(sub="another", email="other@example.test")
        self.verify.return_value = previous_claims
        self.assertEqual(self.post("account/delete/google", before_session, token=first["token"]).status_code, 401)

        incorrect = self.credential(sub="another")
        self.assertEqual(self.post("account/delete/google", incorrect).status_code, 401)
        self.assertEqual(self.post("account/delete/google", incorrect, token=first["token"]).status_code, 403)
        self.assertEqual(self.post("me", token=first["token"]).status_code, 200)

        current = self.credential("ios", email="changed@example.test")
        self.assertEqual(self.post("account/delete/google", current, token=second["token"]).json(), {})
        self.assertEqual(self.post("me", token=first["token"]).status_code, 401)
        self.assertEqual(self.post("me", token=second["token"]).status_code, 401)
        self.assertEqual(self.post("me", token=other["token"]).status_code, 200)
        with Database(self.database).transaction(write=False) as conn:
            self.assertIsNone(conn.execute("SELECT account FROM google_identities WHERE subject = '123456'").fetchone())
        self.assertNotEqual(self.google_login()["userId"], first["userId"])
