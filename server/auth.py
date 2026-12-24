import hashlib
import hmac
import re
import secrets
from collections.abc import Callable
from dataclasses import dataclass
from time import time

from .db import Database

OTP_TTL = 600
SESSION_TTL = 30 * 24 * 3600
EMAIL_PATTERN = re.compile(
    r"[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*@"
    r"(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+"
    r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?"
)
TOKEN_PATTERN = re.compile(r"Bearer ([a-zA-Z0-9_-]{43})", re.IGNORECASE | re.ASCII)


class APIError(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        self.message = message


@dataclass(frozen=True)
class Session:
    token: str
    account: str
    email: str
    device: str
    created: float
    ai: bool
    ai_policy: str | None
    ai_epoch: int = 0


def normalize_email(email: str) -> str:
    email = email.strip().lower()
    if len(email) > 254 or not EMAIL_PATTERN.fullmatch(email) or len(email.split("@")[0]) > 64:
        raise APIError(400, "请输入有效的邮箱地址")
    return email


def normalize_device(device: str) -> str:
    device = device.strip()
    if not device or any(not char.isprintable() for char in device):
        raise APIError(400, "请输入有效的设备名称")
    return device


def token_digest(authorization: str | None) -> str:
    match = TOKEN_PATTERN.fullmatch(authorization or "")
    if not match:
        raise APIError(401, "请先登录")
    return hashlib.sha256(match[1].encode()).hexdigest()


def active_session(conn, token: str, now: float) -> Session | None:
    row = conn.execute(
        """SELECT s.token, d.account, a.email, d.id AS device, s.created, a.ai, a.ai_policy, a.ai_epoch
           FROM sessions s JOIN devices d ON s.device = d.id JOIN accounts a ON d.account = a.id
           WHERE s.token = ? AND s.expires > ?""",
        (token, now),
    ).fetchone()
    if row is None:
        return None
    return Session(
        row["token"],
        row["account"],
        row["email"],
        row["device"],
        row["created"],
        bool(row["ai"]),
        row["ai_policy"],
        row["ai_epoch"],
    )


def require_session(conn, authorization: str | None, now: float) -> Session:
    session = active_session(conn, token_digest(authorization), now)
    if session is None:
        raise APIError(401, "登录已失效，请重新登录")
    return session


def revoke_device(conn, account: str, device: str) -> None:
    conn.execute(
        """DELETE FROM jobs WHERE status = 'pending' AND account = ?
           AND session IN (SELECT token FROM sessions WHERE device = ?)""",
        (account, device),
    )
    conn.execute("DELETE FROM devices WHERE account = ? AND id = ?", (account, device))


def create_session(conn, account: str, email: str, device: str, now: float) -> dict:
    device_id = secrets.token_urlsafe(24)
    token = secrets.token_urlsafe(32)
    conn.execute("INSERT INTO devices VALUES (?, ?, ?, ?)", (device_id, account, device, now))
    conn.execute(
        "INSERT INTO sessions VALUES (?, ?, ?, ?)",
        (token_digest(f"Bearer {token}"), device_id, now, now + SESSION_TTL),
    )
    return {"token": token, "userId": account, "email": email, "deviceId": device_id}


def allow_request(conn, scope: str, subject: str, now: float, window: int, maximum: int) -> bool:
    key = hashlib.sha256(subject.encode()).digest()
    count = conn.execute(
        "SELECT count(*) FROM limits WHERE scope = ? AND subject = ? AND timestamp > ?",
        (scope, key, now - window),
    ).fetchone()[0]
    if count >= maximum:
        return False
    conn.execute("INSERT INTO limits VALUES (?, ?, ?)", (scope, key, now))
    return True


def _google_email(conn, email: str) -> bool:
    return conn.execute(
        "SELECT 1 FROM accounts a JOIN google_identities g ON g.account = a.id WHERE a.email = ?",
        (email,),
    ).fetchone() is not None


class Auth:
    def __init__(
        self,
        db: Database,
        deliver: Callable[[str, str], None] | None,
        now: Callable[[], float] = time,
    ):
        self.db = db
        self.deliver = deliver
        self.now = now
        self.code_key = secrets.token_bytes(32)

    def _verifier(self, challenge: str, code: str) -> bytes:
        return hmac.digest(self.code_key, f"{challenge}:{code}".encode(), "sha256")

    def _require_delivery(self):
        if self.deliver is None:
            raise APIError(503, "邮箱验证服务暂不可用，请稍后再试")
        return self.deliver

    def send(self, email: str, client: str) -> None:
        deliver = self._require_delivery()
        email = normalize_email(email)
        code = f"{secrets.randbelow(1_000_000):06d}"
        challenge = secrets.token_urlsafe(24)
        with self.db.transaction() as conn:
            now = self.now()
            conn.execute("DELETE FROM limits WHERE timestamp <= ?", (now - 3600,))
            conn.execute("DELETE FROM codes WHERE expires <= ?", (now,))
            allowed = (
                allow_request(conn, "send-address", client, now, 3600, 25)
                and allow_request(conn, "send-email-minute", email, now, 60, 1)
                and allow_request(conn, "send-email-hour", email, now, 3600, 5)
            )
            if allowed:
                if _google_email(conn, email):
                    return
                conn.execute(
                    """INSERT OR REPLACE INTO codes (email, challenge, verifier, issued, expires)
                       VALUES (?, ?, ?, ?, ?)""",
                    (email, challenge, self._verifier(challenge, code), now, now + OTP_TTL),
                )
        if not allowed:
            raise APIError(429, "验证码请求过于频繁，请稍后再试")
        try:
            deliver(email, code)
        except (OSError, RuntimeError, ValueError):
            with self.db.transaction() as conn:
                conn.execute("DELETE FROM codes WHERE challenge = ?", (challenge,))
            raise APIError(503, "验证码暂时无法发送，请稍后再试") from None
        with self.db.transaction() as conn:
            conn.execute("UPDATE codes SET delivered = 1 WHERE challenge = ?", (challenge,))

    def _consume(
        self, conn, email: str, code: str, client: str, now: float, *, after: float = 0
    ) -> bool:
        conn.execute("DELETE FROM limits WHERE timestamp <= ?", (now - 3600,))
        if not allow_request(conn, "verify-address", client, now, 600, 50) or _google_email(conn, email):
            return False
        row = conn.execute("SELECT * FROM codes WHERE email = ?", (email,)).fetchone()
        if (
            row is None
            or not row["delivered"]
            or row["expires"] <= now
            or row["issued"] < after
            or row["attempts"] >= 5
        ):
            return False
        if not hmac.compare_digest(row["verifier"], self._verifier(row["challenge"], code)):
            conn.execute("UPDATE codes SET attempts = attempts + 1 WHERE email = ?", (email,))
            return False
        conn.execute("DELETE FROM codes WHERE email = ?", (email,))
        return True

    def login(self, email: str, code: str, device: str, client: str) -> dict:
        self._require_delivery()
        email = normalize_email(email)
        device = normalize_device(device)
        with self.db.transaction() as conn:
            now = self.now()
            if self._consume(conn, email, code, client, now):
                proposed = secrets.token_urlsafe(24)
                conn.execute(
                    "INSERT INTO accounts (id, email) VALUES (?, ?) ON CONFLICT(email) DO NOTHING",
                    (proposed, email),
                )
                account = conn.execute("SELECT id FROM accounts WHERE email = ?", (email,)).fetchone()[0]
                return create_session(conn, account, email, device, now)
        raise APIError(400, "验证码无效或已失效，请重新获取")

    def delete_account(self, authorization: str | None, code: str, client: str) -> None:
        self._require_delivery()
        with self.db.transaction() as conn:
            now = self.now()
            session = require_session(conn, authorization, now)
            if _google_email(conn, session.email):
                raise APIError(403, "请用原 Google 账号验证后注销")
            if self._consume(conn, session.email, code, client, now, after=session.created):
                conn.execute("DELETE FROM accounts WHERE id = ?", (session.account,))
                return
        raise APIError(400, "验证码无效或已失效，请重新获取")
