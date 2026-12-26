import hashlib
import sqlite3
from contextlib import contextmanager
from pathlib import Path

ORDINARY_KINDS_SQL = "('entry', 'chain', 'plan', 'preferences')"
WITHDRAWN = 2  # An ordinary entry tombstone whose former content must never be restored.

SCHEMA = """
CREATE TABLE IF NOT EXISTS daysji_lifecycle (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    lineage TEXT NOT NULL,
    deletion_serial INTEGER NOT NULL DEFAULT 0
);
INSERT INTO daysji_lifecycle (singleton, lineage) VALUES (1, lower(hex(randomblob(16))))
    ON CONFLICT(singleton) DO NOTHING;
CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
    ai INTEGER NOT NULL DEFAULT 0, ai_policy TEXT, ai_epoch INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_heads (
    account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, snapshot TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_origin (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), snapshot TEXT NOT NULL
);
INSERT OR IGNORE INTO sync_origin VALUES (1, lower(hex(randomblob(16))));
CREATE TABLE IF NOT EXISTS google_identities (
    account TEXT NOT NULL PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    subject TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS google_challenges (
    nonce_digest BLOB NOT NULL PRIMARY KEY, platform TEXT NOT NULL, device TEXT NOT NULL,
    audience TEXT NOT NULL, issued REAL NOT NULL, expires REAL NOT NULL,
    claimed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS google_challenges_expiry ON google_challenges(expires);
CREATE TABLE IF NOT EXISTS google_exclusions (
    nonce_digest BLOB NOT NULL REFERENCES google_challenges(nonce_digest) ON DELETE CASCADE,
    proof BLOB NOT NULL, PRIMARY KEY(nonce_digest, proof)
);
CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL, created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS devices_account ON devices(account, created);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, device TEXT NOT NULL UNIQUE REFERENCES devices(id) ON DELETE CASCADE,
    created REAL NOT NULL, expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS codes (
    email TEXT PRIMARY KEY, challenge TEXT NOT NULL UNIQUE, verifier BLOB NOT NULL,
    issued REAL NOT NULL, expires REAL NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    delivered INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS codes_expiry ON codes(expires);
CREATE TABLE IF NOT EXISTS limits (
    scope TEXT NOT NULL, subject BLOB NOT NULL, timestamp REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS limits_subject ON limits(scope, subject, timestamp);
CREATE INDEX IF NOT EXISTS limits_age ON limits(timestamp);
CREATE TABLE IF NOT EXISTS items (
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
    deleted INTEGER NOT NULL, value TEXT,
    PRIMARY KEY (account, kind, id)
);
CREATE TABLE IF NOT EXISTS operations (
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL, fingerprint BLOB NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL,
    version INTEGER NOT NULL, device TEXT NOT NULL, timestamp REAL NOT NULL,
    PRIMARY KEY (account, id)
);
CREATE INDEX IF NOT EXISTS operation_versions ON operations(account, kind, item, version);
CREATE TABLE IF NOT EXISTS entry_history (
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    item TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (account, item, version)
);
CREATE TABLE IF NOT EXISTS jobs (
    job TEXT NOT NULL UNIQUE,
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL, version INTEGER NOT NULL, session TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending', 'ready', 'failed')),
    result TEXT, updated REAL NOT NULL,
    PRIMARY KEY (account, id)
);
CREATE INDEX IF NOT EXISTS pending_jobs ON jobs(status, updated);
CREATE INDEX IF NOT EXISTS session_jobs ON jobs(session, status);
"""


def has_backup_marker(conn: sqlite3.Connection) -> bool:
    return conn.execute(
        "SELECT 1 FROM sqlite_schema WHERE name = 'daysji_backup'"
    ).fetchone() is not None


def lifecycle(conn: sqlite3.Connection) -> sqlite3.Row:
    return conn.execute(
        "SELECT lineage, deletion_serial FROM daysji_lifecycle WHERE singleton = 1"
    ).fetchone()


def delete_account(conn: sqlite3.Connection, account: str, email: str) -> None:
    conn.execute("DELETE FROM codes WHERE email = ?", (email,))
    conn.execute(
        "DELETE FROM limits WHERE scope IN ('send-email-minute', 'send-email-hour') AND subject = ?",
        (hashlib.sha256(email.encode()).digest(),),
    )
    conn.execute("DELETE FROM accounts WHERE id = ?", (account,))
    conn.execute("UPDATE daysji_lifecycle SET deletion_serial = deletion_serial + 1 WHERE singleton = 1")


def legacy_counts(conn: sqlite3.Connection) -> dict[str, int]:
    """Read-only preflight. Never read a payload or remove a legacy object."""
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_schema WHERE type = 'table'")}
    counts = {}
    for table in ("items", "operations", "private_moves", "vault_guard", "vault_devices", "vault_invites"):
        if table in tables:
            where = " WHERE kind IN ('vault', 'envelope')" if table in ("items", "operations") else ""
            counts[table] = conn.execute(f"SELECT count(*) FROM {table}{where}").fetchone()[0]
    return counts


class Database:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path.touch(mode=0o600, exist_ok=True)
        with self.transaction(write=False) as conn:
            if has_backup_marker(conn):
                raise RuntimeError("备份必须通过恢复命令处理后才能启动服务")
            counts = legacy_counts(conn)
            if any(counts.values()):
                raise RuntimeError(f"检测到旧私密资料，停止启动。请核验在线库及备份并人工处理。{counts}")
            conn.executescript(SCHEMA)
        with self.transaction() as conn:
            if not any(column["name"] == "claimed" for column in conn.execute("PRAGMA table_info(google_challenges)")):
                conn.execute("ALTER TABLE google_challenges ADD COLUMN claimed INTEGER NOT NULL DEFAULT 0")
            if not any(column["name"] == "ai_epoch" for column in conn.execute("PRAGMA table_info(accounts)")):
                conn.execute("ALTER TABLE accounts ADD COLUMN ai_epoch INTEGER NOT NULL DEFAULT 0")

    @contextmanager
    def transaction(self, *, write: bool = True):
        conn = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA secure_delete = ON")
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield conn
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()
