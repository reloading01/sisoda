package app.sisoda.push

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.RemoteInput
import org.json.JSONObject
import kotlin.concurrent.thread

// Notification buttons: reply, mark as read, decline a call; and forgetting a swiped-away conversation.
// They work with the app closed, so the API calls happen here, off the main thread.
class ActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val channelId = intent.getStringExtra(EXTRA_CHANNEL) ?: return
    val app = context.applicationContext
    when (intent.action) {
      ACTION_DISMISSED -> Conversations.forget(app, channelId)
      ACTION_REPLY -> {
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_TEXT)?.toString()?.trim()
        if (text.isNullOrEmpty()) return
        inBackground { reply(app, channelId, text) }
      }
      ACTION_MARK_READ -> inBackground { markRead(app, channelId) }
      ACTION_DECLINE -> {
        val call = Calls.take(app, channelId) ?: return
        inBackground {
          val status = Api.send(app, call.getString("origin"), call.getString("lang"), "POST", "/api/dms/$channelId/call/decline", null)
          if (status !in 200..299) Log.w(TAG, "Declining the call in $channelId failed ($status); it rings out instead")
        }
      }
    }
  }

  private fun inBackground(work: () -> Unit) {
    val pending = goAsync()
    thread {
      try {
        work()
      } finally {
        pending.finish()
      }
    }
  }

  private fun reply(context: Context, channelId: String, text: String) {
    val conversation = Conversations.get(context, channelId) ?: return
    val language = conversation.getString("lang")
    val status = Api.send(context, conversation.getString("origin"), language, "POST", "/api/channels/$channelId/messages", JSONObject().put("content", text))
    // Sending marks the conversation read, as in the app.
    if (status in 200..299) Conversations.clear(context, channelId)
    else Conversations.failed(context, channelId, Channels.localized(context, language).getString(R.string.push_send_failed, text))
  }

  private fun markRead(context: Context, channelId: String) {
    val conversation = Conversations.get(context, channelId) ?: return
    val messageId = Conversations.lastMessageId(conversation) ?: return
    val language = conversation.getString("lang")
    val status = Api.send(context, conversation.getString("origin"), language, "POST", "/api/channels/$channelId/read", JSONObject().put("messageId", messageId))
    if (status in 200..299) Conversations.read(context, channelId, messageId)
    else Conversations.failed(context, channelId, Channels.localized(context, language).getString(R.string.push_read_failed))
  }

  companion object {
    private const val TAG = "SisodaPush"
    const val ACTION_REPLY = "app.sisoda.push.REPLY"
    const val ACTION_MARK_READ = "app.sisoda.push.MARK_READ"
    const val ACTION_DISMISSED = "app.sisoda.push.DISMISSED"
    const val ACTION_DECLINE = "app.sisoda.push.DECLINE"
    const val EXTRA_CHANNEL = "channel"
    const val KEY_TEXT = "text"

    // A reply's PendingIntent must be mutable so the system can add the typed text.
    fun pending(context: Context, action: String, channelId: String, mutable: Boolean = false): PendingIntent =
      PendingIntent.getBroadcast(
        context,
        "$action:$channelId".hashCode(),
        Intent(context, ActionReceiver::class.java).setAction(action).putExtra(EXTRA_CHANNEL, channelId),
        PendingIntent.FLAG_UPDATE_CURRENT or (if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE),
      )
  }
}
