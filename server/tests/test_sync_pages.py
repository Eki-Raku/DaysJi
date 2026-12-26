import unittest
from unittest.mock import patch

from server.tests import test_api as api


class SyncPages(unittest.TestCase):
    def setUp(self):
        self.case = api.API()
        self.case.setUp()
        self.addCleanup(self.case.doCleanups)
        self.token = self.case.login()["token"]

    def page(self, page=None, changes=None):
        reply = self.case.post("sync", {"page": page or {}, "changes": changes or []}, self.token)
        self.assertEqual(reply.status_code, 200, reply.text[:100])
        return reply.json()

    @patch("server.sync.PAGE_ROWS", 2)
    def test_snapshot_replay_conflicts_and_v1_concurrent_writes(self):
        changes = [api.change(api.entry(str(i)), str(i), item=str(i)) for i in range(5)]
        first = self.page(changes=changes)
        cursor = {"snapshot": first["snapshot"], "after": first["next"]}
        self.assertEqual(self.page(cursor), self.page(cursor))
        self.assertEqual(self.page(changes=changes), first)
        self.assertEqual(self.case.post("sync", {"page": cursor, "changes": changes}, self.token).status_code, 400)
        remove = {**api.change(None, "delete", item="0", base=1), "withdraw": True}
        self.assertEqual(self.case.sync(self.token, remove).status_code, 200)
        self.assertTrue(self.page(cursor)["restart"])
        page = self.page()
        rows = page["items"][:]
        self.assertTrue(rows[0]["withdrawn"])
        while page["next"]:
            page = self.page({"snapshot": page["snapshot"], "after": page["next"]})
            rows += page["items"]
        self.assertEqual(rows, self.case.sync(self.token).json()["items"])
        expected = {"snapshot": page["snapshot"]}
        updated = api.change(api.entry("1", "修改"), "update", item="1", base=1)
        receipt = self.page(expected, [updated])
        self.assertTrue(receipt["delta"])
        self.assertEqual([r["id"] for r in receipt["items"]], ["1"])
        self.assertFalse(self.page(expected, [updated])["delta"])
        conflict = self.page({"snapshot": receipt["snapshot"]}, [{**updated, "opId": "clash"}])
        self.assertFalse(conflict["delta"])
        self.assertEqual(conflict["conflicts"][0]["version"], 2)

    @patch("server.sync.PAGE_BYTES", 4600)
    def test_counts_utf8_and_limits_reminder_query(self):
        changes = [api.change(api.entry(str(i), "记" * 1000), str(i), item=str(i)) for i in range(3)]
        self.assertEqual(len(self.page(changes=changes)["items"]), 1)
        reply = self.case.client.post("/v1/sync", json={}, headers={
            "Authorization": f"Bearer {self.token}", "X-DaysJi-View": "reminders",
        })
        self.assertEqual(reply.json(), {"items": [], "conflicts": []})
        self.assertEqual(self.case.post("me", token=self.token).json()["syncPages"], 1)
        for body in ({"page": {"snapshot": "bad"}}, {"page": {"after": {"kind": "vault", "id": "x"}}}):
            self.assertEqual(self.case.post("sync", body, self.token).status_code, 422)
