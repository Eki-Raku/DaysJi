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

    fun replace(items: List<Item>, waiting: List<Item> = emptyList()) {
        val queue = Queue(items, waiting).inZone(ZoneId.systemDefault()).refill(System.currentTimeMillis())
        remember(queue)
        schedule(queue.items)
        val times = queue.items.associate { it.id to it.at }
        notifications.activeNotifications.forEach { active ->
            val tag = active.tag
            if (active.id == NOTIFICATION_ID && (tag == null || times[tag] != active.notification.`when`)) {
                notifications.cancel(tag, NOTIFICATION_ID)
            }
        }
    }

    fun restore() {
        notifications.cancel(NOTIFICATION_ID)
        refill(read(), System.currentTimeMillis(), ZoneId.systemDefault())
    }

    fun target(intent: Intent): String? {
        if (intent.action != ACTION_OPEN) return null
        val key = preferences.getString(TAP_KEY, null) ?: return null
        if (runCatching { intent.getStringExtra(TAP_KEY) }.getOrNull() != key) return null
        return intent.data?.lastPathSegment?.takeIf(idPattern::matches)
    }

    fun deliver() {
        val queue = read()
        val now = System.currentTimeMillis()
        val zone = ZoneId.systemDefault()
        val due = queue.due(now, zone)
        if (due.isNotEmpty()) {
            channel()
            if (enabled()) {
                due.forEach(::post)
            }
        }
        refill(queue, now, zone)
    }

    private fun refill(queue: Queue, now: Long, zone: ZoneId) {
        val next = queue.inZone(zone).refill(now)
        if (next != queue) remember(next)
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

    private fun remember(queue: Queue) {
        fun encode(items: List<Item>) =
            JSONArray(items.map { JSONObject().put("id", it.id).put("at", it.at).put("localAt", it.localAt) }).toString()
        check(preferences.edit()
            .putString(SCHEDULE, encode(queue.items))
            .putString(WAITING, encode(queue.waiting))
            .remove("times").commit())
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
        const val ACTION_ALARM = "cn.daysji.android.REMINDER"
        const val MAX_LOCAL_AT = 253_402_300_740_000L
        val idPattern = Regex("[a-zA-Z0-9_-]{1,80}")
        private const val ACTION_OPEN = "cn.daysji.android.OPEN_REMINDER"
        private const val TAP_KEY = "tapKey"
        private const val CHANNEL = "reminders"
        private const val NOTIFICATION_ID = 1
        private const val SCHEDULE = "items"
        private const val WAITING = "waiting"
        private const val LIMIT = 48
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        Reminders.worker.execute {
            try {
                val reminders = Reminders(context)
                when (intent.action) {
                    Reminders.ACTION_ALARM -> reminders.deliver()
                    Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED,
                    Intent.ACTION_MY_PACKAGE_REPLACED -> reminders.restore()
                }
            } catch (_: Exception) {
                // A failed dispatch leaves its persisted schedule available for the next restore.
            } finally {
                pending.finish()
            }
        }
    }
}
