import hashlib
import secrets
from contextlib import contextmanager
from collections.abc import Callable
from functools import partial
from typing import Literal

from google.auth.exceptions import GoogleAuthError, TransportError
from google.auth.transport.requests import Request
from google.oauth2 import id_token
from requests import Session as HTTPSession

from .auth import (
    APIError,
    allow_request,
    create_session,
    normalize_device,
    normalize_email,
    require_session,
)
from .config import Settings
from .db import Database, delete_account

Platform = Literal["android", "ios"]
CHALLENGE_TTL = 300
RATE_WINDOW = 600
CHALLENGE_LIMIT = 25
VERIFY_LIMIT = 50
GOOGLE_ISSUERS = ("accounts.google.com", "https://accounts.google.com")


def _nonce_digest(nonce: str) -> bytes:
    return hashlib.sha256(nonce.encode("ascii")).digest()


def _exclusion(digest: bytes, subject: str) -> bytes:
    # Bind the proof to this random request only. Never retain the retired
    # subject or a reusable identifier for that user.
    return hashlib.sha256(digest + subject.encode()).digest()


class GoogleLogin:
    def __init__(self, db: Database, settings: Settings, now: Callable[[], float]):
        self.db = db
        self.now = now
        self.audiences = {
            "android": settings.google_web_client_id,
            "ios": settings.google_ios_client_id,
        }
        self.android_presenters = tuple(client for client in (
            settings.google_android_client_id, settings.google_android_release_client_id,
        ) if client)

    def _audience(self, platform: Platform) -> str:
        audience = self.audiences[platform]
        if not audience:
            raise APIError(503, "此平台暂未配置 Google 登录")
        return audience

    def challenge(self, platform: Platform, device: str, client: str) -> dict:
        audience = self._audience(platform)
        device = normalize_device(device)
        nonce = secrets.token_urlsafe(32)
        with self.db.transaction() as conn:
            now = self.now()
            conn.execute("DELETE FROM google_challenges WHERE expires <= ?", (now,))
            conn.execute("DELETE FROM limits WHERE timestamp <= ?", (now - 3600,))
            allowed = allow_request(conn, "google-challenge", client, now, RATE_WINDOW, CHALLENGE_LIMIT)
            if allowed:
                conn.execute(
                    """INSERT INTO google_challenges(nonce_digest, platform, device, audience, issued, expires)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    (_nonce_digest(nonce), platform, device, audience, now, now + CHALLENGE_TTL),
                )
        if not allowed:
            raise APIError(429, "Google 验证请求过于频繁，请稍后再试")
        return {"nonce": nonce, "clientId": audience}

    def _consume_challenge(
        self, platform: Platform, device: str, audience: str, nonce: str, client: str, *, after: float,
    ) -> float:
        with self.db.transaction() as conn:
            now = self.now()
            conn.execute("DELETE FROM limits WHERE timestamp <= ?", (now - 3600,))
            allowed = allow_request(conn, "google-verify", client, now, RATE_WINDOW, VERIFY_LIMIT)
            if allowed:
                challenge = conn.execute(
                    """UPDATE google_challenges SET claimed = 1
                       WHERE claimed = 0 AND nonce_digest = ? AND platform = ? AND device = ? AND audience = ?
                         AND expires > ? AND issued >= ?
                       RETURNING expires""",
                    (_nonce_digest(nonce), platform, device, audience, now, after),
                ).fetchone()
        if not allowed:
            raise APIError(429, "Google 验证请求过于频繁，请稍后再试")
        if challenge is None:
            raise APIError(401, "Google 验证已失效，请重新获取验证请求")
        return challenge["expires"]

    @contextmanager
    def _verify(
        self, platform: Platform, device: str, nonce: str, token: str, client: str, *, after: float = 0,
    ):
        audience = self._audience(platform)
        # Commit consumption before fetching keys, so concurrent attempts can never verify the same nonce.
        expires = self._consume_challenge(platform, device, audience, nonce, client, after=after)
        digest = _nonce_digest(nonce)
        try:
            subject, email, token_expiry = self._claims(platform, nonce, token, audience)
            with self.db.transaction() as conn:
                now = self.now()
                challenge = conn.execute(
                    """DELETE FROM google_challenges
                       WHERE nonce_digest = ? AND claimed = 1
                         AND NOT EXISTS (
                           SELECT 1 FROM google_exclusions WHERE nonce_digest = ? AND proof = ?
                         ) RETURNING expires""",
                    (digest, digest, _exclusion(digest, subject)),
                ).fetchone()
                if challenge is None or min(token_expiry, expires) <= now:
                    raise APIError(401, "Google 验证已失效，请重新获取验证请求")
                # Check and create/revoke the session under the same write lock.
                yield conn, subject, email, now
        except BaseException:
            # The final transaction rolled back or verification failed before it began.
            with self.db.transaction() as conn:
                conn.execute("DELETE FROM google_challenges WHERE nonce_digest = ?", (digest,))
            raise

    def _claims(self, platform: Platform, nonce: str, token: str, audience: str):
        try:
            with HTTPSession() as http:
                request = partial(Request(http), timeout=5)
                claims = id_token.verify_oauth2_token(token, request, audience=audience)
        except TransportError:
            raise APIError(503, "Google 验证服务暂不可用，请稍后再试") from None
        except (GoogleAuthError, ValueError, TypeError, KeyError):
            raise APIError(401, "Google 凭证无效，请重新验证") from None

        subject = claims.get("sub")
        email = claims.get("email")
        verified = claims.get("email_verified")
        token_expiry = claims.get("exp")
        if (
            claims.get("iss") not in GOOGLE_ISSUERS
            or claims.get("aud") != audience
            or type(token_expiry) is not int
            or claims.get("nonce") != nonce
            or (platform == "android" and self.android_presenters and claims.get("azp") not in self.android_presenters)
            or not isinstance(subject, str)
            or not 1 <= len(subject) <= 255
            or not subject.isascii()
            or not subject.isprintable()
            or subject != subject.strip()
            or not isinstance(email, str)
            or (verified is not True and verified != "true")
        ):
            raise APIError(401, "Google 凭证无效，请重新验证")
        try:
            email = normalize_email(email)
        except APIError:
            raise APIError(401, "Google 凭证无效，请重新验证") from None
        return subject, email, token_expiry

    def login(self, platform: Platform, device: str, nonce: str, token: str, client: str) -> dict:
        device = normalize_device(device)
        with self._verify(platform, device, nonce, token, client) as (conn, subject, email, now):
            existing = conn.execute(
                """SELECT a.id, a.email FROM google_identities g JOIN accounts a ON a.id = g.account
                   WHERE g.subject = ?""",
                (subject,),
            ).fetchone()
            if existing is None:
                if conn.execute("SELECT 1 FROM accounts WHERE email = ?", (email,)).fetchone():
                    raise APIError(409, "此邮箱已用于其他大世记账号，请使用原登录方式")
                account = secrets.token_urlsafe(24)
                conn.execute("INSERT INTO accounts (id, email) VALUES (?, ?)", (account, email))
                conn.execute("INSERT INTO google_identities VALUES (?, ?)", (account, subject))
                conn.execute("DELETE FROM codes WHERE email = ?", (email,))
            else:
                account, email = existing["id"], existing["email"]
            return {**create_session(conn, account, email, device, now), "provider": "google"}

    def delete_account(
        self, authorization: str | None, platform: Platform, device: str, nonce: str, token: str, client: str,
    ) -> None:
        device = normalize_device(device)
        with self.db.transaction(write=False) as conn:
            session = require_session(conn, authorization, self.now())
        with self._verify(platform, device, nonce, token, client, after=session.created) as (conn, subject, _, now):
            session = require_session(conn, authorization, now)
            identity = conn.execute(
                "SELECT subject FROM google_identities WHERE account = ?", (session.account,)
            ).fetchone()
            if identity is None or identity["subject"] != subject:
                raise APIError(403, "请用当前大世记账号绑定的 Google 账号验证")
            # The identity of challenges awaiting verification is unknown. Exclude
            # this subject only, including during the public-key fetch. Each marker
            # disappears with its single-use challenge (maximum validity 5 minutes).
            conn.execute("DELETE FROM google_challenges WHERE expires <= ?", (now,))
            pending = conn.execute("SELECT nonce_digest FROM google_challenges")
            conn.executemany(
                "INSERT OR IGNORE INTO google_exclusions VALUES (?, ?)",
                ((row[0], _exclusion(row[0], subject)) for row in pending),
            )
            delete_account(conn, session.account, session.email)
