package app.sisoda.push

import android.annotation.SuppressLint
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONObject

// A ringing DM call: a CallStyle notification whose full-screen intent opens IncomingCallActivity
// over the lock screen, ringing until it is answered, declined, or the API says the ring is over.
object Calls {
  private const val PREFS = "sisoda_push_calls"
  private const val RING_ID = 3
  private const val MISSED_ID = 4

  @SuppressLint("MissingPermission")
  @Synchronized
  fun ring(context: Context, data: Map<String, String>) {
    val channelId = data.getValue("channel")
    val expiresAt = data.getValue("expiresAt").toLong()
    val left = expiresAt - System.currentTimeMillis()
    if (left <= 0 || !Channels.canNotify(context)) return
    val call = JSONObject()
      .put("callId", data.getValue("callId"))
      .put("name", data.getValue("callerName"))
      .put("username", data.getValue("callerUsername"))
      .put("avatar", data.getValue("callerAvatar"))
      .put("video", data.getValue("video") == "1")
      .put("url", data.getValue("url"))
      .put("origin", data.getValue("origin"))
      .put("lang", data.getValue("lang"))
      .put("expiresAt", expiresAt)
    prefs(context).edit().putString(channelId, call.toString()).apply()

    val avatar = Avatars.load(context, call.getString("avatar"), call.getString("username"))
    val caller = Person.Builder().setKey(call.getString("username")).setName(call.getString("name")).setIcon(IconCompat.createWithBitmap(avatar)).setImportant(true).build()
    val screen = PendingIntent.getActivity(
      context,
      "ring:$channelId".hashCode(),
      IncomingCallActivity.intent(context, channelId),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val answer = PendingIntent.getActivity(
      context,
      "answer:$channelId".hashCode(),
      IncomingCallActivity.intent(context, channelId).setAction(IncomingCallActivity.ACTION_ACCEPT),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val decline = ActionReceiver.pending(context, ActionReceiver.ACTION_DECLINE, channelId)
    val strings = Channels.localized(context, call.getString("lang"))
    val notification = NotificationCompat.Builder(context, Channels.CALLS)
      .setSmallIcon(Channels.smallIcon(context))
      .setColor(Channels.ACCENT)
      .setContentTitle(call.getString("name"))
      .setContentText(strings.getString(if (call.getBoolean("video")) R.string.call_incoming_video else R.string.call_incoming_voice))
      .setLargeIcon(avatar)
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer).setIsVideo(call.getBoolean("video")))
      .addPerson(caller)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(screen)
      .setFullScreenIntent(screen, true)
      .setOngoing(true)
      .setAutoCancel(false)
      .setTimeoutAfter(left)
      .build()
    // Rings again and again, like a phone call, until cancelled.
    notification.flags = notification.flags or Notification.FLAG_INSISTENT
    NotificationManagerCompat.from(context).notify(channelId, RING_ID, notification)
  }

  // The API ended the ring; callId empty matches whatever rings in that DM. Missed and cancelled
  // calls leave a missed-call notification, like a phone.
  @Synchronized
  fun end(context: Context, channelId: String, callId: String, reason: String) {
    val call = current(context, channelId) ?: return
    if (callId.isNotEmpty() && call.getString("callId") != callId) return
    stop(context, channelId)
    if (reason == "missed" || reason == "cancelled") missed(context, channelId, call)
  }

  // Answered or declined here: the ringing stops and nothing is missed. Returns the call it was.
  @Synchronized
  fun take(context: Context, channelId: String): JSONObject? {
    val call = current(context, channelId) ?: return null
    stop(context, channelId)
    return call
  }

  @Synchronized
  fun current(context: Context, channelId: String): JSONObject? =
    prefs(context).getString(channelId, null)?.let(::JSONObject)?.takeIf { it.getLong("expiresAt") > System.currentTimeMillis() }

  private fun stop(context: Context, channelId: String) {
    prefs(context).edit().remove(channelId).apply()
    NotificationManagerCompat.from(context).cancel(channelId, RING_ID)
    IncomingCallActivity.close(channelId)
  }

  @SuppressLint("MissingPermission")
  private fun missed(context: Context, channelId: String, call: JSONObject) {
    if (!Channels.canNotify(context)) return
    val strings = Channels.localized(context, call.getString("lang"))
    val notification = NotificationCompat.Builder(context, Channels.MISSED)
      .setSmallIcon(Channels.smallIcon(context))
      .setColor(Channels.ACCENT)
      .setContentTitle(call.getString("name"))
      .setContentText(strings.getString(if (call.getBoolean("video")) R.string.call_missed_video else R.string.call_missed))
      .setLargeIcon(Avatars.load(context, call.getString("avatar"), call.getString("username")))
      .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
      .setWhen(System.currentTimeMillis())
      .setShowWhen(true)
      .setAutoCancel(true)
      .setContentIntent(Channels.openApp(context, "missed:$channelId", call.getString("url")))
      .build()
    NotificationManagerCompat.from(context).notify(channelId, MISSED_ID, notification)
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
