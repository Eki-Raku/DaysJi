package cn.daysji.android

import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

internal object ReminderPolicy {
    data class Owner(val userId: String, val deviceId: String)

    class Session(val owner: Owner, val token: String) {
        fun matches(other: Session?): Boolean = other != null && owner == other.owner && token == other.token
    }

    data class State(val session: Session?, val preferences: Preferences) {
        val binding get() = Binding(session?.owner, preferences)
    }

    data class Binding(val owner: Owner?, val preferences: Preferences) {
        fun encode(): String = preferences.encode()
            .put("userId", owner?.userId).put("deviceId", owner?.deviceId).toString()
    }

    data class Preferences(
        val devices: List<String>?,
        val due: Boolean?,
        val memory: Boolean?,
        val month: Boolean?,
        val year: Boolean?,
        val delivery: String?,
        val timeZone: String?,
    ) {
        fun encode(): JSONObject = JSONObject()
            .put("due", due).put("memory", memory).put("month", month).put("year", year)
            .put("delivery", delivery).put("timeZone", timeZone)

        fun allowsDevice(deviceId: String): Boolean = devices?.contains(deviceId) != false

        fun allows(
            item: Reminders.Item, baseline: Preferences, zone: ZoneId, local: Boolean = false
        ): Boolean = when {
            item.id.startsWith('p') -> due != false
            item.id.startsWith('r') -> allowsReview(item, baseline, zone, local)
            else -> true
        }

        private fun allowsReview(item: Reminders.Item, baseline: Preferences, zone: ZoneId, local: Boolean): Boolean {
            if (memory == false && month == false && year == false) return false
            if ((memory != null && memory != baseline.memory) ||
                (month != null && month != baseline.month) ||
                (year != null && year != baseline.year) ||
                (delivery != null && delivery != baseline.delivery) ||
                ((local || timeZone != null) && timeZone != baseline.timeZone)
            ) return false

            val day = reviewId.matchEntire(item.id)?.groupValues?.get(1) ?: return true
            return runCatching {
                val date = LocalDate.parse(day, DateTimeFormatter.BASIC_ISO_DATE)
                val clock = LocalTime.parse(delivery ?: baseline.delivery ?: "09:00")
                val actual = if (item.localAt != null) {
                    Instant.ofEpochMilli(item.localAt).atZone(ZoneOffset.UTC)
                } else {
                    Instant.ofEpochMilli(item.at).atZone((timeZone ?: baseline.timeZone)?.let(ZoneId::of) ?: zone)
                }
                actual.toLocalDate() == date && actual.toLocalTime() == clock
            }.getOrDefault(false)
        }
    }

    sealed interface Check {
        object Unavailable : Check
        object Revoked : Check
        data class Current(val preferences: Preferences) : Check
    }

    enum class Delivery { CHECKED, RETRY, CLEAR }

    fun delivery(binding: Binding?, before: State?, current: State?, check: Check): Delivery {
        if (current == null) return Delivery.CHECKED
        val old = before?.session
        val new = current.session
        if (binding != null && binding.owner != new?.owner ||
            binding == null && before != null && old?.owner != new?.owner
        ) return Delivery.CLEAR
        if (new != null) {
            if (!current.preferences.allowsDevice(new.owner.deviceId)) return Delivery.CLEAR
            if (old?.matches(new) != true || before.preferences.devices != current.preferences.devices)
                return Delivery.RETRY
        }
        return if (check == Check.Revoked) Delivery.CLEAR else Delivery.CHECKED
    }

    fun state(ordinary: String?): State {
        val json = ordinary?.let(::JSONObject) ?: JSONObject()
        val session = if (json.isNull("session")) null else json.getJSONObject("session").let {
            Session(Owner(it.getString("userId"), it.getString("deviceId")), it.getString("token"))
        }
        return State(session, preferences(json.optJSONObject("pref") ?: JSONObject(), default = true))
    }

    fun binding(encoded: String): Binding {
        val json = JSONObject(encoded)
        val owner = if (json.isNull("userId")) null else Owner(json.getString("userId"), json.getString("deviceId"))
        return Binding(owner, preferences(json, default = true))
    }

    fun check(response: JSONObject, deviceId: String): Check {
        val items = response.optJSONArray("items") ?: return Check.Unavailable
        for (index in 0 until items.length()) {
            val row = items.optJSONObject(index) ?: continue
            if (row.opt("kind") != "preferences" || row.opt("id") != "main" || row.opt("deleted") != false) continue
            val prefs = preferences(row.optJSONObject("value") ?: return Check.Unavailable)
            return if (prefs.allowsDevice(deviceId)) Check.Current(prefs) else Check.Revoked
        }
        // Accounts with no explicit selection retain the existing device fallback.
        return Check.Unavailable
    }

    private fun preferences(json: JSONObject, default: Boolean? = null): Preferences {
        val devices = json.optJSONArray("deviceIds")?.let { rows ->
            List(rows.length()) { index -> rows.get(index) as String }
        }
        return Preferences(
            devices, json.opt("due") as? Boolean ?: default, json.opt("memory") as? Boolean ?: default,
            json.opt("month") as? Boolean ?: default, json.opt("year") as? Boolean ?: default,
            (json.opt("delivery") as? String)?.takeIf { it.isNotEmpty() } ?: default?.let { "09:00" },
            json.opt("timeZone") as? String,
        )
    }

    private val reviewId = Regex("r([0-9]{8})[a-f0-9]{64}")
}
