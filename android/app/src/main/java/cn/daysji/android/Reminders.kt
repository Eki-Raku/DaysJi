package cn.daysji.android

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.Executors

internal class Reminders(private val context: Context) {
    data class Item(val id: String, val at: Long, val localAt: Long? = null) {
        fun inZone(zone: ZoneId): Item = localAt?.let {
            val clock = LocalDateTime.ofInstant(Instant.ofEpochMilli(it), ZoneOffset.UTC)
            copy(at = clock.atZone(zone).toInstant().toEpochMilli())
        } ?: this
    }

    data class Queue(val items: List<Item>, val waiting: List<Item>) {
        fun inZone(zone: ZoneId): Queue =
            Queue(items.map { it.inZone(zone) }, waiting.map { it.inZone(zone) })

        // The old alarm can arrive before Android dispatches the time-zone broadcast.
        fun due(now: Long, zone: ZoneId): List<Item> =
            items.filter { it.at <= now && it.inZone(zone).at == it.at }

        fun refill(now: Long): Queue {
            val active = items.filter { it.at > now }
            val standby = waiting.filter { it.at > now }
            val slots = LIMIT - active.size
            return Queue(active + standby.take(slots), standby.drop(slots))
        }
    }

    private val alarms = context.getSystemService(AlarmManager::class.java)
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val preferences = context.getSharedPreferences("reminders", Context.MODE_PRIVATE)

    fun channel() {
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.reminder_channel), NotificationManager.IMPORTANCE_DEFAULT)
        )
    }

    fun enabled(): Boolean =
        notifications.areNotificationsEnabled() &&
            notifications.getNotificationChannel(CHANNEL)?.let {
                it.importance != NotificationManager.IMPORTANCE_NONE
            } == true

    fun replace(items: List<Item>, waiting: List<Item> = emptyList(), keepDelivered: Set<String> = emptySet()) = synchronized(queueLock) {
        val queue = Queue(items, waiting).inZone(ZoneId.systemDefault()).refill(System.currentTimeMillis())
        remember(queue, state()?.binding)
        schedule(queue.items)
        val times = queue.items.associate { it.id to it.at }
        notifications.activeNotifications.forEach { active ->
            val tag = active.tag
            if (active.id == NOTIFICATION_ID && (tag == null || (tag !in keepDelivered && times[tag] != active.notification.`when`))) {
                notifications.cancel(tag, NOTIFICATION_ID)
            }
        }
    }

    fun restore() = synchronized(queueLock) {
        notifications.cancel(NOTIFICATION_ID)
        if (inFlight != revision) refill(read(), System.currentTimeMillis(), ZoneId.systemDefault())
    }

    fun target(intent: Intent): String? {
        if (intent.action != ACTION_OPEN) return null
        val key = preferences.getString(TAP_KEY, null) ?: return null
        if (runCatching { intent.getStringExtra(TAP_KEY) }.getOrNull() != key) return null
        return intent.data?.lastPathSegment?.takeIf(idPattern::matches)
    }

    fun deliver(finish: () -> Unit) {
        val delivery = synchronized(queueLock) {
            if (inFlight == revision) return finish()
            val queue = read()
            val now = System.currentTimeMillis()
            val zone = ZoneId.systemDefault()
            if (queue.due(now, zone).isEmpty()) {
                refill(queue, now, zone)
                return finish()
            }
            val binding = preferences.getString(BINDING, null)?.let(ReminderPolicy::binding)
            Delivery(revision, queue, now, binding, state()).also { inFlight = it.revision }
        }
        val session = delivery.state?.session
        if (session == null || delivery.binding?.let { it.owner != session.owner } == true ||
            !delivery.state.preferences.allowsDevice(session.owner.deviceId)
        ) {
            complete(delivery, ReminderPolicy.Check.Unavailable, finish)
        } else {
            Cloud.reminderCheck(session.token, session.owner.deviceId)
                .thenAccept { check -> complete(delivery, check, finish) }
        }
    }

    private data class Delivery(
        val revision: Long,
        val queue: Queue,
        val cutoff: Long,
        val binding: ReminderPolicy.Binding?,
        val state: ReminderPolicy.State?,
    )

    private fun complete(delivery: Delivery, check: ReminderPolicy.Check, finish: () -> Unit) {
        // Serialize the final session read and delivery with ordinary journal saves.
        JournalStore.worker.execute {
            try {
                synchronized(queueLock) {
                    if (inFlight == delivery.revision) inFlight = null
                    if (revision == delivery.revision) finishDelivery(delivery, check)
                }
            } catch (_: Exception) {
                // Leave the persisted schedule available for the next restore.
            } finally {
                finish()
            }
        }
    }

    private fun finishDelivery(delivery: Delivery, check: ReminderPolicy.Check) {
        val current = state()
        when (ReminderPolicy.delivery(delivery.binding, delivery.state, current, check)) {
            ReminderPolicy.Delivery.CLEAR -> return clear()
            ReminderPolicy.Delivery.RETRY -> return schedule(delivery.queue.items)
            ReminderPolicy.Delivery.CHECKED -> Unit
        }
        val local = (current ?: delivery.state)?.preferences
        val baseline = delivery.binding?.preferences ?: delivery.state?.preferences ?: local
        val remote = (check as? ReminderPolicy.Check.Current)?.preferences
        val now = minOf(delivery.cutoff, System.currentTimeMillis())
        val zone = ZoneId.systemDefault()
        channel()
        if (check != ReminderPolicy.Check.Revoked && enabled()) {
            delivery.queue.due(now, zone).filter { item ->
                baseline == null || (local?.allows(item, baseline, zone, local = true) != false &&
                    remote?.allows(item, baseline, zone) != false)
            }.forEach(::post)
        }
        // Existing installations may have an unbound queue until the first alarm or replacement.
        refill(delivery.queue, now, zone, current?.binding.takeIf { delivery.binding == null })
    }

    private fun state(): ReminderPolicy.State? =
        runCatching { ReminderPolicy.state(JournalStore(context).load()) }.getOrNull()

    private fun clear() {
        val empty = Queue(emptyList(), emptyList())
        remember(empty, null)
        schedule(empty.items)
        notifications.activeNotifications.filter { it.id == NOTIFICATION_ID }.forEach {
            notifications.cancel(it.tag, NOTIFICATION_ID)
        }
    }

    private fun refill(queue: Queue, now: Long, zone: ZoneId, binding: ReminderPolicy.Binding? = null) {
        val next = queue.inZone(zone).refill(now)
        if (binding != null) remember(next, binding)
        else if (next != queue) remember(next)
        schedule(next.items)
    }

    private fun post(item: Item) {
        val target = Uri.Builder().scheme("daysji-reminder").authority("notification").appendPath(item.id).build()
        // The launcher activity is exported. Only our immutable notification intents carry this key.
        val key = preferences.getString(TAP_KEY, null) ?: UUID.randomUUID().toString().also {
            check(preferences.edit().putString(TAP_KEY, it).commit())
        }
        val home = Intent(context, MainActivity::class.java)
            .setAction(ACTION_OPEN)
            .setData(target)
            .putExtra(TAP_KEY, key)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val open = PendingIntent.getActivity(context, 0, home, PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_reminder)
            .setContentTitle(context.getString(R.string.app_name))
            .setContentText(context.getString(R.string.reminder_text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setWhen(item.at)
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .build()
        try {
            notifications.notify(item.id, NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
            // The user can revoke permission between the check and the delivery.
        }
    }

    private fun schedule(items: List<Item>) {
        val target = Intent(context, ReminderReceiver::class.java).setAction(ACTION_ALARM)
        val alarm = PendingIntent.getBroadcast(context, 0, target, PendingIntent.FLAG_IMMUTABLE)
        val first = items.minOfOrNull { it.at }
        if (first == null) {
            alarms.cancel(alarm)
            alarm.cancel()
        } else {
            // Day-level reminders are inexact and need no special exact-alarm permission.
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, maxOf(first, System.currentTimeMillis()), alarm)
        }
    }

    private fun remember(queue: Queue) = write(queue, preferences.edit())

    private fun remember(queue: Queue, binding: ReminderPolicy.Binding?) =
        write(queue, preferences.edit().putString(BINDING, binding?.encode()))

    private fun write(queue: Queue, edit: android.content.SharedPreferences.Editor) {
        fun encode(items: List<Item>) =
            JSONArray(items.map { JSONObject().put("id", it.id).put("at", it.at).put("localAt", it.localAt) }).toString()
        check(edit
            .putString(SCHEDULE, encode(queue.items))
            .putString(WAITING, encode(queue.waiting))
            .remove("times").commit())
        revision++
    }

    private fun read(): Queue {
        fun decode(key: String): List<Item> {
            val encoded = JSONArray(preferences.getString(key, "[]"))
            return List(encoded.length()) { index ->
                val item = encoded.getJSONObject(index)
                Item(item.getString("id"), item.getLong("at"), if (item.has("localAt")) item.getLong("localAt") else null)
            }
        }
        return Queue(decode(SCHEDULE), decode(WAITING))
    }

    companion object {
        val worker = Executors.newSingleThreadExecutor()
        private val queueLock = Any()
        private var revision = 0L
        private var inFlight: Long? = null
        const val ACTION_ALARM = "cn.daysji.android.REMINDER"
        const val MAX_LOCAL_AT = 253_402_300_740_000L
        val idPattern = Regex("[a-zA-Z0-9_-]{1,80}")
        private const val ACTION_OPEN = "cn.daysji.android.OPEN_REMINDER"
        private const val TAP_KEY = "tapKey"
        private const val CHANNEL = "reminders"
        private const val NOTIFICATION_ID = 1
        private const val SCHEDULE = "items"
        private const val WAITING = "waiting"
        private const val BINDING = "binding"
        private const val LIMIT = 48
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != Reminders.ACTION_ALARM && action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_TIME_CHANGED && action != Intent.ACTION_TIMEZONE_CHANGED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) return
        val pending = goAsync()
        Reminders.worker.execute {
            try {
                val reminders = Reminders(context.applicationContext)
                if (action == Reminders.ACTION_ALARM) {
                    reminders.deliver(pending::finish)
                    return@execute
                }
                reminders.restore()
            } catch (_: Exception) {
                // A failed dispatch leaves its persisted schedule available for the next restore.
            }
            pending.finish()
        }
    }
}
