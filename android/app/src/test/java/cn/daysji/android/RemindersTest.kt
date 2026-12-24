package cn.daysji.android

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

class RemindersTest {
    @Test
    fun oldAlarmDoesNotDeliverAfterMovingWestAndOnlyWallTimesMove() {
        val taipei = ZoneId.of("Asia/Taipei")
        val tokyo = ZoneId.of("Asia/Tokyo")
        val wall = millis("2026-06-02T09:00:00Z")
        val local = Reminders.Item("plan", 0, wall).inZone(tokyo)
        val fixed = Reminders.Item("snooze", millis("2026-06-02T00:30:00Z"))
        val queue = Reminders.Queue(listOf(local, fixed), emptyList())

        assertEquals(emptyList<Reminders.Item>(), queue.due(local.at, taipei))
        val restored = queue.inZone(taipei).refill(local.at)
        assertEquals(listOf(local.copy(at = millis("2026-06-02T01:00:00Z")), fixed), restored.items)
        assertEquals(listOf(fixed), restored.due(fixed.at, taipei))
        assertEquals(listOf(restored.items.first()), restored.refill(fixed.at).due(restored.items.first().at, taipei))
    }

    @Test
    fun restoreRebasesWaitingBeforeRefillingAndDoesNotBackfillMissedWallTimes() {
        val taipei = ZoneId.of("Asia/Taipei")
        val tokyo = ZoneId.of("Asia/Tokyo")
        val wall = millis("2026-06-02T09:00:00Z")
        val active = Reminders.Item("active", 0, wall).inZone(taipei)
        val waiting = Reminders.Item("waiting", 0, wall + 3_600_000).inZone(taipei)
        val now = millis("2026-06-02T00:30:00Z")
        val queue = Reminders.Queue(listOf(active), listOf(waiting))

        assertEquals(emptyList<Reminders.Item>(), queue.due(active.at, tokyo))
        val restored = queue.inZone(tokyo).refill(now)
        assertEquals(Reminders.Queue(listOf(waiting.copy(at = millis("2026-06-02T01:00:00Z"))), emptyList()), restored)
    }

    @Test
    fun deliveryPromotesOneFutureItemInPriorityOrder() {
        val active = (1L..48L).map { Reminders.Item("active-$it", it * 100) }
        val expired = Reminders.Item("expired", 100)
        val plan = Reminders.Item("plan", 5_000)
        val review = Reminders.Item("review", 300)
        val queue = Reminders.Queue(active, listOf(expired, plan, review))

        val afterFirst = queue.refill(100)
        assertEquals(active.drop(1) + plan, afterFirst.items)
        assertEquals(listOf(review), afterFirst.waiting)

        val afterSecond = afterFirst.refill(200)
        assertEquals(active.drop(2) + plan + review, afterSecond.items)
        assertEquals(emptyList<Reminders.Item>(), afterSecond.waiting)
    }

    @Test
    fun anOverdueCandidateNeverEntersTheActiveQueue() {
        val active = Reminders.Item("active", 100)
        val waiting = Reminders.Item("waiting", 200)
        val queue = Reminders.Queue(listOf(active), listOf(waiting))

        assertEquals(Reminders.Queue(emptyList(), emptyList()), queue.refill(201))
    }

    private fun millis(iso: String): Long = Instant.parse(iso).toEpochMilli()
}
