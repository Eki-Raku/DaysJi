import unittest
from datetime import datetime, timedelta, timezone

from server.ai import prepare_fragment, validate_result
from server.tests import test_api as api


class AIOrganize(unittest.TestCase):
    def test_date_boundaries_do_not_expose_links_or_phone_numbers(self):
        for prefix, expected in (("10", "10"), ("13812345678", "█")):
            self.assertEqual(prepare_fragment(f"{prefix} 2026-04-05 09:00", ()), f"{expected} 2026-04-05 09:00")
        self.assertEqual(prepare_fragment("链接 https://example.test/2026-04-05", ()), "链接 █")

    def test_cross_midnight_queue_keeps_the_recorded_reference_and_original(self):
        test = api.API()
        self.addCleanup(test.doCleanups)
        test.setUp()
        recorded = datetime(2026, 12, 24, 23, 55, tzinfo=timezone(timedelta(hours=-8)))
        test.clock = recorded.timestamp()
        token = test.login()["token"]
        second = test.login()["token"]
        test.enable(token)
        text = "昨天和林晓在河畔书店取了相机"
        value = api.entry(
            text=text, date="2020-02-02", icon="camera", object="手动对象",
            writtenAt=recorded.astimezone(timezone.utc).isoformat(), aiReferenceDate="2026-12-24",
        )
        test.model_reply = {
            "tags": ["相机"], "object": "相机", "action": "取了", "summary": text,
            "state": "fact", "evidence": text,
            "people": ["林晓"], "places": ["河畔书店"], "objects": ["相机"], "eventTime": "昨天",
        }
        test.clock += 2 * 3600  # Upload and process on the following local day.
        self.assertEqual(test.sync(token, api.change(value, "new")).status_code, 200)
        self.assertEqual(test.enqueue(token).status_code, 200)
        self.assertTrue(test.app.state.ai.process_next())
        self.assertEqual(test.fragments, [text])
        expected = {
            "id": "entry-1", "version": 1, "status": "ready", **test.model_reply,
            "eventTime": {"text": "昨天", "date": "2026-12-23"},
        }
        self.assertEqual(test.results(token), [expected])
        self.assertEqual(test.results(second), [expected])
        self.assertEqual(test.sync(second).json()["items"][0]["value"], value)

    def test_dates_keep_precision_validate_bounds_and_need_a_stored_reference(self):
        cases = (
            ("昨天上午 9 点", {"aiReferenceDate": "2026-12-24"}, "2026-12-23"),
            ("上周五", {"aiReferenceDate": "2026-12-24"}, "2026-12-18"),
            ("明年 3 月", {"aiReferenceDate": "2026-12-24"}, "2027-03"),
            ("90 天后", {"aiReferenceDate": "2026-01-01"}, "2026-04-01"),
            ("一个月后", {"aiReferenceDate": "2024-01-31"}, "2024-02-29"),
            ("昨天", {"writtenAt": "2026-12-24T00:02:00+08:00"}, "2026-12-23"),
            ("昨天", {"date": "2026-12-24"}, None),
            ("2026-04-05", {}, "2026-04-05"),
            ("2026年2月29日", {}, None),
            ("2026年13月", {}, None),
        )
        for expression, entry, expected in cases:
            with self.subTest(expression=expression, entry=entry):
                original = f"{expression}取相机"
                result = {
                    "tags": [], "object": "", "action": "取", "summary": original,
                    "state": "pending", "evidence": original, "eventTime": expression,
                }
                self.assertEqual(prepare_fragment(original, ()), original)
                validated = validate_result(result, original, original, False, entry)
                self.assertEqual(validated["eventTime"], {
                    "text": expression, **({"date": expected} if expected else {}),
                })

    def test_classes_and_event_time_must_come_from_the_same_evidence(self):
        original = "昨天和林晓在河畔书店取了相机。陈云记下周一。"
        evidence = original.split("。")[0]
        result = {
            "tags": [], "object": "相机", "action": "取了", "summary": evidence,
            "state": "pending", "evidence": evidence,
        }
        for field, forged in (
            ("people", ["陈云"]), ("places", ["公园"]), ("objects", ["手机"]),
            ("eventTime", "下周一"), ("eventTime", {"text": "昨天", "date": "2020-01-01"}),
        ):
            with self.subTest(field=field, forged=forged), self.assertRaises(ValueError):
                validate_result({**result, field: forged}, original, original, False)
