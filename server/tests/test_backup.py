import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import backup
from server.app import create_app
from server.auth import token_digest
from server.config import Settings
from server.db import Database, lifecycle
from server.tests.test_api import change, entry

EMAIL = "deleted@example.test"
OTHER = "retained@example.test"
START_NS = 2_000_000_000 * 1_000_000_000


class BackupLifecycle(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.snapshots = self.directory / "snapshots"
        self.current = self.directory / "current.sqlite3"
        self.output = self.directory / "restored.sqlite3"
        self.now_ns = START_NS
        self.clock = START_NS // 1_000_000_000
        self.inbox = {}
        self.enterContext(patch.object(backup, "time_ns", lambda: self.now_ns))
        self.client = self.open_service(self.current)

    def open_service(self, path):
        return self.enterContext(TestClient(create_app(
            Settings(path), deliver=self.inbox.__setitem__, now=lambda: self.clock, start_worker=False,
        )))

    def post(self, route, body=None, token=None, *, client=None, status=200):
        reply = (client or self.client).post(
            f"/v1/{route}", json=body or {},
            headers={"Authorization": f"Bearer {token}"} if token else {},
        )
        self.assertEqual(reply.status_code, status, reply.text)
        return reply.json()

    def code(self, email, client=None):
        self.clock += 61
        self.post("auth/code", {"email": email}, client=client)
        return self.inbox[email]

    def login(self, email, *, client=None):
        return self.post("auth/login", {
            "email": email, "code": self.code(email, client), "device": "隔离设备",
        }, client=client)

    def seed_account_state(self, login):
        account, device, token = (login[key] for key in ("userId", "deviceId", "token"))
        self.post("sync", {"changes": [change(entry(), "first")]}, token)
        self.post("sync", {"changes": [change(entry(text="更新后的记录"), "second", base=1)]}, token)
        with Database(self.current).transaction() as conn:
            conn.execute("UPDATE accounts SET ai=1, ai_policy='fixture', ai_epoch=4 WHERE id=?", (account,))
            conn.execute(
                """INSERT INTO jobs VALUES (?, ?, 'entry-1', 2, ?, 'pending', NULL, ?),
                                          (?, ?, 'old', 1, ?, 'ready', '{}', ?)""",
                (
                    f"{device}-pending", account, token_digest(f"Bearer {token}"), self.clock,
                    f"{device}-ready", account, token_digest(f"Bearer {token}"), self.clock,
                ),
            )

    def test_delete_and_recover_excludes_old_ids_and_clears_transient_state(self):
        deleted = self.login(EMAIL)
        retained = self.login(OTHER)
        second_device = self.login(EMAIL)
        for login in (deleted, retained):
            self.seed_account_state(login)
        old_code = self.code(EMAIL)
        other_code = self.code(OTHER)
        with Database(self.current).transaction() as conn:
            conn.execute(
                "INSERT INTO google_challenges VALUES (X'01', 'ios', '隔离设备', 'test', ?, ?, 0)",
                (self.clock, self.clock + 300),
            )
        first = backup.create(self.current, self.snapshots)
        if sys.platform == "win32":
            self.assertTrue(backup.restricted(first))
        else:
            self.assertEqual(first.stat().st_mode & 0o777, 0o600)
        self.post("account/delete", {"code": old_code}, deleted["token"])
        self.post("me", token=deleted["token"], status=401)
        self.post("me", token=second_device["token"], status=401)
        self.post("me", token=retained["token"])
        self.post("auth/login", {"email": EMAIL, "code": old_code, "device": "隔离设备"}, status=400)
        with Database(self.current).transaction(write=False) as conn:
            for table in ("accounts", "devices", "items", "operations", "entry_history", "jobs"):
                field = "id" if table == "accounts" else "account"
                self.assertIsNone(conn.execute(
                    f"SELECT 1 FROM {table} WHERE {field} = ?", (deleted["userId"],)
                ).fetchone())
            self.assertEqual(conn.execute("SELECT email FROM codes").fetchall()[0][0], OTHER)
            self.assertEqual(conn.execute("SELECT count(*) FROM codes").fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT count(*) FROM sessions").fetchone()[0], 1)
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])

        registered = self.login(EMAIL)
        self.assertNotEqual(registered["userId"], deleted["userId"])
        second = backup.create(self.current, self.snapshots)
        backup.restore(first, self.current, self.output)
        with Database(self.output).transaction(write=False) as conn:
            self.assertEqual([row[0] for row in conn.execute("SELECT id FROM accounts")], [retained["userId"]])
            for table in ("devices", "sessions", "codes", "google_challenges", "limits", "jobs"):
                self.assertEqual(conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)
            self.assertEqual(
                tuple(conn.execute("SELECT ai, ai_policy, ai_epoch FROM accounts").fetchone()), (0, None, 5),
            )
            self.assertEqual(conn.execute("SELECT count(*) FROM entry_history").fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT count(*) FROM operations").fetchone()[0], 2)
            self.assertEqual(lifecycle(conn)["deletion_serial"], 1)

        restored = self.open_service(self.output)
        self.post("me", token=retained["token"], client=restored, status=401)
        self.post(
            "auth/login", {"email": OTHER, "code": other_code, "device": "隔离设备"}, client=restored, status=400,
        )
        recovered = self.login(OTHER, client=restored)
        self.assertEqual(recovered["userId"], retained["userId"])
        synced = self.post("sync", token=recovered["token"], client=restored)
        record = next(item for item in synced["items"] if item["kind"] == "entry")
        self.assertEqual(record["value"]["text"], "更新后的记录")

        newer_output = self.output.with_name("newer.sqlite3")
        backup.restore(second, self.current, newer_output)
        with Database(newer_output).transaction(write=False) as conn:
            ids = {row[0] for row in conn.execute("SELECT id FROM accounts")}
            self.assertEqual(ids, {retained["userId"], registered["userId"]})

    def test_failure_preserves_inputs_and_existing_output(self):
        account = self.login(EMAIL)
        self.seed_account_state(account)
        stale = self.directory / "stale.sqlite3"
        with closing(sqlite3.connect(self.current)) as source, closing(sqlite3.connect(stale)) as target:
            source.backup(target)
        self.post("account/delete", {"code": self.code(EMAIL)}, account["token"])
        snapshot = backup.create(self.current, self.snapshots)
        unrelated = self.directory / "unrelated.sqlite3"
        Database(unrelated).initialize()
        malformed = self.directory / "malformed.sqlite3"
        malformed.write_bytes(b"sqlite input for failure")
        original = snapshot.read_bytes()
        for authority in (stale, snapshot, unrelated, malformed, self.directory / "missing.sqlite3"):
            with self.subTest(authority=authority.name):
                with self.assertRaises((backup.BackupError, sqlite3.DatabaseError)):
                    backup.restore(snapshot, authority, self.output)
                self.assertFalse(self.output.exists())
        with self.assertRaises(backup.BackupError):
            backup.restore(stale, self.current, self.output)
        with self.assertRaises(RuntimeError):
            Database(snapshot).initialize()
        self.output.write_bytes(b"existing")
        with self.assertRaises(backup.BackupError):
            backup.restore(snapshot, self.current, self.output)
        self.assertEqual(self.output.read_bytes(), b"existing")
        self.assertEqual(snapshot.read_bytes(), original)
        self.assertEqual(list(self.directory.glob(".daysji-stage-*")), [])

        result = subprocess.run(
            [sys.executable, "-B", "-m", "server.backup", "restore", "--backup", str(snapshot),
             "--current-db", str(malformed), "--output", str(self.directory / "new.sqlite3")],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertNotIn(str(malformed), result.stderr)
        self.assertNotIn("Traceback", result.stderr)

    def test_prune_and_restore_at_30_day_boundary(self):
        snapshot = backup.create(self.current, self.snapshots)
        match = backup.SNAPSHOT_NAME.fullmatch(snapshot.name)
        unrelated = self.snapshots / f"daysji-{match[1]}-{'0' * 32}.sqlite3"
        Database(unrelated).initialize()
        alias = self.snapshots / f"daysji-{match[1]}-{'1' * 32}.sqlite3"
        try:
            alias.symlink_to(unrelated)
        except OSError as error:
            if getattr(error, "winerror", None) != 1314:
                raise
            # Windows without developer mode forbids creating symlinks.
            # Exercise the same filter with a stand-in, retaining real links on POSIX.
            alias.touch()
            is_link = Path.is_symlink
            self.enterContext(patch.object(Path, "is_symlink", lambda path: path == alias or is_link(path)))
        cutoff = START_NS + 30 * backup.DAY_NS
        self.now_ns = cutoff - 1
        backup.restore(snapshot, self.current, self.output)
        self.assertEqual(backup.prune(self.snapshots), 0)
        self.now_ns = cutoff
        with self.assertRaisesRegex(backup.BackupError, "备份已到期"):
            backup.restore(snapshot, self.current, self.output.with_name("expired.sqlite3"))
        self.assertEqual(backup.prune(self.snapshots), 1)
        self.assertFalse(snapshot.exists())
        self.assertTrue(unrelated.exists())
        self.assertTrue(alias.is_symlink())

    def test_restore_rechecks_deadline_before_publication(self):
        account = self.login(OTHER)
        self.seed_account_state(account)
        snapshot = backup.create(self.current, self.snapshots)
        cutoff = START_NS + 30 * backup.DAY_NS
        with patch.object(backup, "time_ns", side_effect=[cutoff - 1, cutoff]):
            with self.assertRaisesRegex(backup.BackupError, "备份已到期"):
                backup.restore(snapshot, self.current, self.output)
        self.assertFalse(self.output.exists())
        self.assertEqual(list(self.directory.glob(".daysji-stage-*")), [])

    def test_restore_does_not_republish_ordinary_content_withdrawn_after_snapshot(self):
        login = self.login(OTHER)
        self.seed_account_state(login)
        token = login["token"]
        chain = {"id": "linked-chain", "name": "旧关联链", "ids": ["entry-1"]}
        self.post("sync", {"changes": [change(chain, "chain", kind="chain", item="linked-chain")]}, token)
        snapshot = backup.create(self.current, self.snapshots)
        self.post("sync", {"changes": [change(None, "ordinary-delete", base=2)]}, token)
        withdrawal = {**change(None, "withdraw", base=3), "withdraw": True}
        detached = change({**chain, "ids": []}, "detach", kind="chain", item="linked-chain", base=1)
        self.assertEqual(self.post("sync", {"changes": [withdrawal, detached]}, token)["conflicts"], [])
        backup.restore(snapshot, self.current, self.output)
        restored = self.open_service(self.output)
        session = self.login(OTHER, client=restored)
        self.assertEqual(self.post("sync", token=session["token"], client=restored)["items"], [{
            "kind": "entry", "id": "entry-1", "version": 4, "deleted": True, "value": None, "withdrawn": True,
        }])
        self.assertEqual(self.post("sync", {"history": "entry-1"}, session["token"], client=restored), {"versions": []})
        self.assertNotIn("更新后的记录".encode(), self.output.read_bytes())

    def test_backup_includes_committed_wal_writes(self):
        with closing(sqlite3.connect(self.current)) as writer:
            self.assertEqual(writer.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
            self.assertEqual(writer.execute("PRAGMA wal_autocheckpoint=0").fetchone()[0], 0)
            writer.execute("INSERT INTO accounts (id, email) VALUES ('wal-account', ?)", (EMAIL,))
            writer.commit()
            self.assertTrue(self.current.with_suffix(".sqlite3-wal").exists())
            snapshot = backup.create(self.current, self.snapshots)
            backup.restore(snapshot, self.current, self.output)
        with Database(self.output).transaction(write=False) as conn:
            self.assertEqual(conn.execute("SELECT id FROM accounts").fetchone()[0], "wal-account")
            self.assertEqual(conn.execute("PRAGMA journal_mode").fetchone()[0], "delete")
