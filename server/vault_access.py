"""Server grants gate delivery of ciphertext, independently of the login session.

Only the client opens envelopes. The random bearer proof inside the recovery
envelope is independent of both the recovery code and the data encryption key.
"""
import hashlib
import hmac

from .auth import APIError, Session

SCHEMA = """
CREATE TABLE IF NOT EXISTS vault_guard (
    account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    verifier BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS vault_devices (
    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS vault_invites (
    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    verifier BLOB NOT NULL, expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS private_moves (
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    item TEXT NOT NULL, PRIMARY KEY (account, item)
);
"""


def authorized(conn, session: Session) -> bool:
    return conn.execute(
        "SELECT 1 FROM vault_devices WHERE device=?", (session.device,)
    ).fetchone() is not None


def _digest(proof: str) -> bytes:
    return hashlib.sha256(proof.encode("ascii")).digest()


def grant(conn, session, proof, now):
    protected = conn.execute(
        "SELECT verifier FROM vault_guard WHERE account=?", (session.account,)
    ).fetchone()
    if proof:
        invite = conn.execute(
            "SELECT verifier FROM vault_invites WHERE device=? AND expires>?", (session.device, now)
        ).fetchone()
        actual = _digest(proof)
        if not protected or not any(
            row and hmac.compare_digest(actual, row["verifier"]) for row in (protected, invite)
        ):
            raise APIError(403, "恢复或授权已失效，请重新验证")
        conn.execute("DELETE FROM vault_invites WHERE device=?", (session.device,))
        conn.execute("INSERT OR IGNORE INTO vault_devices VALUES (?)", (session.device,))
    return bool(protected), authorized(conn, session)


def enroll(conn, session, proof, changes):
    if not all(any(c.kind == kind and c.id == "root" and not c.deleted for c in changes)
               for kind in ("vault", "envelope")):
        raise APIError(400, "需要同时保存私密资料和恢复凭据")
    conn.execute("INSERT INTO vault_guard VALUES (?,?)", (session.account, _digest(proof)))
    conn.execute("INSERT INTO vault_devices VALUES (?)", (session.device,))


def invite_device(conn, session, changes, proof, now):
    offers = [c for c in changes if c.kind == "envelope" and c.id != "root" and not c.deleted]
    if len(offers) != 1 or not conn.execute(
        "SELECT 1 FROM devices WHERE account=? AND id=? AND id<>?",
        (session.account, offers[0].id, session.device),
    ).fetchone():
        raise APIError(400, "请选择当前账号的另一台有效设备")
    conn.execute("INSERT OR REPLACE INTO vault_invites VALUES (?,?,?)",
                 (offers[0].id, _digest(proof), now + 600))
