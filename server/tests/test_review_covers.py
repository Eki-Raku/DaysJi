import hashlib
import tempfile
import unittest
from pathlib import Path

from server import vault_access
from server.auth import APIError, Session
from server.db import Database
from server.sync import Change, SyncRequest, json_text, sync, validate


def cover_change(kind="period", target="2026-04", icon="boat", base=0, **extra):
    digest = hashlib.sha256(json_text(target).encode("utf-8")).hexdigest()
    identifier = f"review-cover:{kind}:{digest}"
    value = {
        "id": identifier,
        "name": "封面",
        "ids": [],
        "hidden": True,
        "frozen": True,
        "reviewCover": {"target": target, "icon": icon},
        **extra,
    }
    return Change(kind="chain", id=identifier, base=base, opId=f"{kind}-{base}", deleted=False, value=value)


class ReviewCovers(unittest.TestCase):
    def test_sync_preserves_cover_slots_and_automatic_reset(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Database(Path(directory) / "covers.sqlite")
            database.initialize(vault_access.SCHEMA)
            first = Session("a", "journal", "journal@example.test", "a", 0, False, None)
            second = Session("b", "journal", "journal@example.test", "b", 0, False, None)
            month = cover_change()
            chain = cover_change("chain", "home", "house")

            with database.transaction() as connection:
                connection.execute("INSERT INTO accounts(id, email) VALUES (?, ?)", (first.account, first.email))
                saved = sync(connection, first, SyncRequest(changes=[month, chain]), 1)
                self.assertEqual(saved["conflicts"], [])
            with database.transaction() as connection:
                received = sync(connection, second, SyncRequest(), 2)
                self.assertEqual(
                    {item["id"]: item["value"] for item in received["items"]},
                    {month.id: month.value, chain.id: chain.value},
                )
                reset = cover_change(icon=None, base=1)
                sync(connection, second, SyncRequest(changes=[reset]), 3)
            with database.transaction() as connection:
                items = {item["id"]: item for item in sync(connection, first, SyncRequest(), 4)["items"]}
                self.assertEqual(items[month.id]["value"], reset.value)
                self.assertEqual(items[month.id]["version"], 2)
                self.assertEqual(items[chain.id]["value"], chain.value)

    def test_rejects_invalid_motifs_and_unscoped_cover_rows(self):
        for invalid in (
            cover_change(icon="unknown"),
            cover_change(target="2026-13"),
            cover_change(private=True),
            cover_change(frozen=False),
            cover_change(ids=["source"]),
            cover_change(reviewCover=None),
            cover_change(reviewCover={"target": "2026-05", "icon": "boat"}),
        ):
            with self.subTest(invalid=invalid.value), self.assertRaises(APIError) as caught:
                validate(invalid)
            self.assertEqual(caught.exception.status, 400)
