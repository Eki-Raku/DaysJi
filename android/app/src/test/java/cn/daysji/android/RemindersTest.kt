package cn.daysji.android

import org.junit.Assert.assertEquals
import org.junit.Test

class RemindersTest {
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
}
