import unittest

from server.tests import test_api as api


class S1Intelligence(unittest.TestCase):
    def setUp(self):
        self.api = api.API()
        self.addCleanup(self.api.doCleanups)
        self.api.setUp()
        self.first = self.api.login()["token"]
        self.second = self.api.login()["token"]

    def test_old_consent_cannot_submit_after_other_device_withdraws_and_reenables(self):
        first_epoch = self.api.enable(self.first)
        self.assertEqual(first_epoch, self.api.enable(self.second))
        self.api.sync(self.first, api.change(api.entry(), "source"))
        self.assertEqual(self.api.enqueue(self.first).status_code, 200)
        self.api.post("ai/consent", {"enabled": False}, self.second)
        current_epoch = self.api.enable(self.second)
        self.assertNotEqual(first_epoch, current_epoch)
        body = {"id": "entry-1", "version": 1}
        self.assertEqual(self.api.post("ai/run", body, self.first).status_code, 409)
        self.assertEqual(self.api.post("ai/run", {**body, "aiEpoch": first_epoch}, self.first).status_code, 409)
        self.assertFalse(self.api.app.state.ai.process_next())
        self.assertEqual(self.api.fragments, [])
        self.assertEqual(self.api.post("ai/run", {**body, "aiEpoch": current_epoch}, self.second).status_code, 200)
        self.assertTrue(self.api.app.state.ai.process_next())
        self.assertEqual(self.api.fragments, [api.entry()["text"]])

    def test_concurrent_plan_blocks_atomic_move_until_review_and_blocks_late_references(self):
        opaque = {"ciphertext": "dGVzdA=="}
        vault = api.change(opaque, "vault1", kind="vault", item="root")
        envelope = api.change(opaque, "envelope", kind="envelope", item="root")
        self.assertEqual(self.api.post(
            "sync", {"changes": [vault, envelope], "registerVault": "a" * 43}, self.first,
        ).status_code, 200)
        self.api.sync(self.first, api.change(api.entry(), "source"))
        plan = {
            "id": "plan", "title": "测试维护", "due": "2026-04-12", "mode": "一次",
            "n": 1, "unit": "天", "anchor": "2026-04-12", "object": "", "action": "",
            "source": "entry-1", "completed": ["entry-1"],
        }
        self.assertEqual(self.api.sync(
            self.second, api.change(plan, "new-plan", kind="plan", item="plan"),
        ).status_code, 200)
        sealed = api.change(opaque, "vault2", kind="vault", item="root", base=1)
        move = {**api.change(None, "private", base=1), "privacyTransfer": True}
        blocked = self.api.sync(self.first, sealed, move).json()
        self.assertEqual([row["value"] for row in blocked["conflicts"]], [plan])
        self.assertEqual({row["kind"]: row["version"] for row in blocked["items"]}["vault"], 1)
        self.assertFalse(next(row for row in blocked["items"] if row["kind"] == "entry")["deleted"])
        detached = {**plan, "completed": []}
        del detached["source"]
        saved = self.api.sync(
            self.first, sealed, move, api.change(detached, "detach", kind="plan", item="plan", base=1),
        ).json()
        self.assertEqual(saved["conflicts"], [])
        self.assertTrue(next(row for row in saved["items"] if row["kind"] == "entry")["privacyTransfer"])
        self.assertEqual(self.api.sync(
            self.second, api.change(plan, "late-plan", kind="plan", item="plan", base=2),
        ).status_code, 409)
        ordinary = self.api.sync(self.second).json()["items"]
        self.assertEqual(next(row["value"] for row in ordinary if row["kind"] == "plan"), detached)
        self.assertFalse(any(row["kind"] == "vault" for row in ordinary))
