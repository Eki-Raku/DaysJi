import tempfile
import unittest
from pathlib import Path

from server.db import Database, legacy_counts


class Preflight(unittest.TestCase):
    def test_quarantines_residue_without_scrubbing_or_touching_ordinary_history(self):
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "old.db"
        db = Database(path)
        db.initialize()
        with db.transaction() as conn:
            conn.execute("INSERT INTO accounts(id,email) VALUES ('a','fixture@example.test')")
            conn.execute("INSERT INTO entry_history VALUES ('a','ordinary',1,'{}')")
            conn.execute("INSERT INTO items VALUES ('a','vault','old',1,0,'secret-marker')")
            conn.execute("INSERT INTO operations VALUES ('a','op',0,'envelope','id',1,'d',0)")
            for table in ("private_moves", "vault_guard", "vault_devices", "vault_invites"):
                conn.execute(f"CREATE TABLE {table} AS SELECT 1")
        original = path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, "停止启动") as error:
            db.initialize()
        self.assertNotIn("secret-marker", str(error.exception))
        self.assertEqual(original, path.read_bytes())
        with db.transaction() as conn:
            counts = legacy_counts(conn)
            self.assertEqual(list(counts.values()), [1] * 6)
            for table in counts:
                conn.execute(f"DELETE FROM {table}")
        db.initialize()
        with db.transaction(write=False) as conn:
            for table in ("accounts", "entry_history"):
                self.assertEqual(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 1)
