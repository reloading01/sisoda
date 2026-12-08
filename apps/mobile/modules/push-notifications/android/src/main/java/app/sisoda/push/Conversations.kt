package app.sisoda.push

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONArray
import org.json.JSONObject

// One notification per conversation (DM, group, channel or thread) in MessagingStyle, its last few
// messages kept in SharedPreferences so new ones stack and reads, deletes and edits can redraw it.
object Conversations {
  private const val TAG = "SisodaPush"
  private const val PREFS = "sisoda_push_conversations"
  private const val GROUP = "app.sisoda.push.MESSAGES"
  private const val NOTIFICATION_ID = 1
  private const val SUMMARY_TAG = "app.sisoda.push.summary"
  private const val SUMMARY_ID = 2
  private const val KEEP = 8

  @Synchronized
  fun received(context: Context, data: Map<String, String>) {
    val channelId = data.getValue("tag")
    val conversation = load(context, channelId) ?: JSONObject()
    val messages = conversation.optJSONArray("messages") ?: JSONArray()
    val messageId = data.getValue("messageId")
    // FCM may deliver a message twice.
    if (ids(messages).contains(messageId)) return
    messages.put(
      JSONObject()
        .put("id", messageId)
        .put("author", data.getValue("authorId"))
        .put("username", data.getValue("authorUsername"))
        .put("name", data.getValue("authorName"))
        .put("avatar", data.getValue("authorAvatar"))
        .put("text", data.getValue("text"))
        .put("at", data.getValue("sentAt").toLong()),
    )
    while (messages.length() > KEEP) messages.remove(0)
    conversation
      .put("title", data.getValue("conversation"))
      .put("kind", data.getValue("kind"))
      .put("url", data.getValue("url"))
      .put("origin", data.getValue("origin"))
      .put("lang", data.getValue("lang"))
      .put("messages", messages)
      .remove("failed")
    save(context, channelId, conversation)
    show(context, channelId, conversation, alert = true)
  }

  // Read up to lastReadMessageId (all of it when null). Message ids are UUIDv7: text order is time order.
  fun read(context: Context, channelId: String, lastReadMessageId: String?) = keep(context, channelId) { message ->
    lastReadMessageId != null && message.getString("id") > lastReadMessageId
  }

  fun remove(context: Context, channelId: String, messageIds: Set<String>) = keep(context, channelId) { message ->
    message.getString("id") !in messageIds
  }

  @Synchronized
  fun edit(context: Context, channelId: String, messageId: String, text: String) {
    val conversation = load(context, channelId) ?: return
    val messages = conversation.getJSONArray("messages")
    val message = (0 until messages.length()).map(messages::getJSONObject).find { it.getString("id") == messageId } ?: return
    message.put("text", text)
    save(context, channelId, conversation)
    show(context, channelId, conversation, alert = false)
  }

  // A reply or read mark from the notification failed: the line says so and the actions stay.
  @Synchronized
  fun failed(context: Context, channelId: String, line: String) {
    val conversation = load(context, channelId) ?: return
    conversation.put("failed", line)
    save(context, channelId, conversation)
    show(context, channelId, conversation, alert = false)
  }

  @Synchronized
  fun clear(context: Context, channelId: String) {
    prefs(context).edit().remove(channelId).apply()
    NotificationManagerCompat.from(context).cancel(channelId, NOTIFICATION_ID)
    summary(context)
  }

  // The user swiped it away: nothing to cancel, only to forget.
  @Synchronized
  fun forget(context: Context, channelId: String) {
    prefs(context).edit().remove(channelId).apply()
    summary(context)
  }

  // Signed out: no conversation of that account stays on the lock screen.
  @Synchronized
  fun clearAll(context: Context) {
    val manager = NotificationManagerCompat.from(context)
    prefs(context).all.keys.forEach { manager.cancel(it, NOTIFICATION_ID) }
    prefs(context).edit().clear().apply()
    manager.cancel(SUMMARY_TAG, SUMMARY_ID)
  }

  @Synchronized
  fun get(context: Context, channelId: String): JSONObject? = load(context, channelId)

  fun lastMessageId(conversation: JSONObject): String? {
    val messages = conversation.optJSONArray("messages") ?: return null
    return if (messages.length() == 0) null else messages.getJSONObject(messages.length() - 1).getString("id")
  }

  @Synchronized
  private fun keep(context: Context, channelId: String, predicate: (JSONObject) -> Boolean) {
    val conversation = load(context, channelId) ?: return
    val messages = conversation.getJSONArray("messages")
    val kept = (0 until messages.length()).map(messages::getJSONObject).filter(predicate)
    if (kept.size == messages.length()) return
    if (kept.isEmpty()) return clear(context, channelId)
    conversation.put("messages", JSONArray(kept))
    save(context, channelId, conversation)
    show(context, channelId, conversation, alert = false)
  }

  private fun ids(messages: JSONArray) = (0 until messages.length()).map { messages.getJSONObject(it).getString("id") }.toSet()

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun load(context: Context, channelId: String) = prefs(context).getString(channelId, null)?.let(::JSONObject)

  private fun save(context: Context, channelId: String, conversation: JSONObject) {
    prefs(context).edit().putString(channelId, conversation.toString()).apply()
  }

  @SuppressLint("MissingPermission")
  private fun show(context: Context, channelId: String, conversation: JSONObject, alert: Boolean) {
    if (!Channels.canNotify(context)) return
    val strings = Channels.localized(context, conversation.getString("lang"))
    val title = conversation.getString("title")
    val url = conversation.getString("url")
    val messages = conversation.getJSONArray("messages")

    val style = NotificationCompat.MessagingStyle(Person.Builder().setKey("me").setName(strings.getString(R.string.push_you)).build())
    if (title.isNotEmpty()) style.setConversationTitle(title).setGroupConversation(true)
    val people = HashMap<String, Person>()
    var sender: Person? = null
    var lastAt = 0L
    for (i in 0 until messages.length()) {
      val message = messages.getJSONObject(i)
      val author = message.getString("author")
      val person = people.getOrPut(author) {
        Person.Builder()
          .setKey(author)
          .setName(message.getString("name"))
          .setIcon(IconCompat.createWithBitmap(Avatars.load(context, message.getString("avatar"), message.getString("username"))))
          .build()
      }
      sender = person
      lastAt = message.getLong("at")
      style.addMessage(message.getString("text"), lastAt, person)
    }
    conversation.optString("failed").takeIf { it.isNotEmpty() }?.let { style.addMessage(it, System.currentTimeMillis(), null as Person?) }

    // A long-lived shortcut puts the notification in Android 11+'s conversation section.
    val shortcut = ShortcutInfoCompat.Builder(context, channelId)
      .setLongLived(true)
      .setShortLabel(title.ifEmpty { sender?.name ?: "Sisoda" })
      .setIntent(Channels.launchIntent(context, url).setAction(Intent.ACTION_VIEW))
      .apply { sender?.icon?.let(::setIcon) }
      .apply { if (title.isEmpty() && sender != null) setPerson(sender) }
      .build()
    try {
      ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)
    } catch (err: Exception) {
      // Only costs the conversation section; the notification still goes out.
      Log.w(TAG, "Publishing the conversation shortcut failed", err)
    }

    val channel = when (conversation.getString("kind")) {
      "dm" -> Channels.DMS
      "mention" -> Channels.MENTIONS
      else -> Channels.SERVER
    }
    val reply = NotificationCompat.Action.Builder(
      null as IconCompat?,
      strings.getString(R.string.push_reply),
      ActionReceiver.pending(context, ActionReceiver.ACTION_REPLY, channelId, mutable = true),
    )
      .addRemoteInput(RemoteInput.Builder(ActionReceiver.KEY_TEXT).setLabel(strings.getString(R.string.push_reply_hint)).build())
      .setAllowGeneratedReplies(true)
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
      .setShowsUserInterface(false)
      .build()
    val markRead = NotificationCompat.Action.Builder(
      null as IconCompat?,
      strings.getString(R.string.push_mark_read),
      ActionReceiver.pending(context, ActionReceiver.ACTION_MARK_READ, channelId),
    )
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
      .setShowsUserInterface(false)
      .build()
    val notification = NotificationCompat.Builder(context, channel)
      .setSmallIcon(Channels.smallIcon(context))
      .setColor(Channels.ACCENT)
      .setStyle(style)
      .setShortcutId(channelId)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setGroup(GROUP)
      .setAutoCancel(true)
      .setSilent(!alert)
      .setWhen(lastAt)
      .setShowWhen(true)
      .setNumber(messages.length())
      .setContentIntent(Channels.openApp(context, channelId, url))
      .setDeleteIntent(ActionReceiver.pending(context, ActionReceiver.ACTION_DISMISSED, channelId))
      .addAction(reply)
      .addAction(markRead)
      .build()
    NotificationManagerCompat.from(context).notify(channelId, NOTIFICATION_ID, notification)
    summary(context)
  }

  // Android bundles a group under its summary; it lists the newest line of every conversation.
  @SuppressLint("MissingPermission")
  private fun summary(context: Context) {
    val manager = NotificationManagerCompat.from(context)
    val conversations = prefs(context).all.values.filterIsInstance<String>().map(::JSONObject)
      .filter { it.getJSONArray("messages").length() > 0 }
      .sortedBy { newest(it).getLong("at") }
    if (conversations.isEmpty() || !Channels.canNotify(context)) {
      manager.cancel(SUMMARY_TAG, SUMMARY_ID)
      return
    }
    val latest = conversations.last()
    val strings = Channels.localized(context, latest.getString("lang"))
    val inbox = NotificationCompat.InboxStyle()
    for (conversation in conversations.asReversed()) {
      val message = newest(conversation)
      val where = conversation.getString("title").ifEmpty { message.getString("name") }
      inbox.addLine("$where: ${message.getString("text")}")
    }
    val summary = NotificationCompat.Builder(context, Channels.DMS)
      .setSmallIcon(Channels.smallIcon(context))
      .setColor(Channels.ACCENT)
      .setContentTitle(strings.getString(R.string.push_summary))
      .setStyle(inbox)
      .setGroup(GROUP)
      .setGroupSummary(true)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setSilent(true)
      .setAutoCancel(true)
      .setContentIntent(Channels.openApp(context, SUMMARY_TAG, latest.getString("url")))
      .build()
    manager.notify(SUMMARY_TAG, SUMMARY_ID, summary)
  }

  private fun newest(conversation: JSONObject): JSONObject {
    val messages = conversation.getJSONArray("messages")
    return messages.getJSONObject(messages.length() - 1)
  }
}
