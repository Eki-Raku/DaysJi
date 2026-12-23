package cn.daysji.android

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONArray
import java.util.concurrent.Executors

internal class Reminders(private val context: Context) {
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

    fun replace(times: List<Long>) {
        remember(times)
        schedule(times)
        notifications.cancel(NOTIFICATION_ID)
    }

    fun restore() = schedule(read())

    fun deliver() {
        val times = read()
        val now = System.currentTimeMillis()
        val remaining = times.filter { it > now }
        if (remaining.size < times.size) {
            channel()
            if (enabled()) {
                val home = Intent(context, MainActivity::class.java)
                    .setAction(ACTION_HOME)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                val open = PendingIntent.getActivity(context, 0, home, PendingIntent.FLAG_IMMUTABLE)
                val notification = Notification.Builder(context, CHANNEL)
                    .setSmallIcon(R.drawable.ic_reminder)
                    .setContentTitle(context.getString(R.string.app_name))
                    .setContentText(context.getString(R.string.reminder_text))
                    .setContentIntent(open)
                    .setAutoCancel(true)
                    .setShowWhen(false)
                    .setVisibility(Notification.VISIBILITY_PRIVATE)
                    .build()
                try {
                    notifications.notify(NOTIFICATION_ID, notification)
                } catch (_: SecurityException) {
                    // The user can revoke permission between the check and the delivery.
                }
            }
            remember(remaining)
        }
        schedule(remaining)
    }

    private fun schedule(times: List<Long>) {
        val target = Intent(context, ReminderReceiver::class.java).setAction(ACTION_ALARM)
        val alarm = PendingIntent.getBroadcast(context, 0, target, PendingIntent.FLAG_IMMUTABLE)
        val first = times.minOrNull()
        if (first == null) {
            alarms.cancel(alarm)
            alarm.cancel()
        } else {
            // Day-level reminders are inexact and need no special exact-alarm permission.
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, maxOf(first, System.currentTimeMillis()), alarm)
        }
    }

    private fun remember(times: List<Long>) {
        check(preferences.edit().putString(SCHEDULE, JSONArray(times).toString()).commit())
    }

    private fun read(): List<Long> {
        val encoded = JSONArray(preferences.getString(SCHEDULE, "[]"))
        return List(encoded.length()) { encoded.getLong(it) }
    }

    companion object {
        val worker = Executors.newSingleThreadExecutor()
        const val ACTION_ALARM = "cn.daysji.android.REMINDER"
        const val ACTION_HOME = "cn.daysji.android.HOME"
        private const val CHANNEL = "reminders"
        private const val NOTIFICATION_ID = 1
        private const val SCHEDULE = "times"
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
