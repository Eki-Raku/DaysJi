import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
    ai INTEGER NOT NULL DEFAULT 0, ai_policy TEXT, ai_epoch INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS google_identities (
    account TEXT NOT NULL PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    subject TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS google_challenges (
    nonce_digest BLOB NOT NULL PRIMARY KEY, platform TEXT NOT NULL, device TEXT NOT NULL,
    audience TEXT NOT NULL, issued REAL NOT NULL, expires REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS google_challenges_expiry ON google_challenges(expires);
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


class Database:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self, vault_schema: str = ""):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path.touch(mode=0o600, exist_ok=True)
        with self.transaction(write=False) as conn:
            conn.executescript(SCHEMA + vault_schema)
        with self.transaction() as conn:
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
