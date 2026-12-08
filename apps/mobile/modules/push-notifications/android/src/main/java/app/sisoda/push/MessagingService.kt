package app.sisoda.push

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

// FCM data messages from apps/api/src/push.ts, also while the app is not running. Conversations,
// calls and their updates are drawn here; anything else (reminders, invites, updates) and new
// tokens stay with expo-notifications.
class MessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    val language = data["lang"]
    val tag = data["tag"]
    // An API older than this app sends no `lang`; expo-notifications shows those pushes as before.
    if (language == null || tag == null) return super.onMessageReceived(remoteMessage)
    when (data["type"]) {
      "message" -> if (data.containsKey("messageId")) {
        Channels.ensure(this, language)
        Conversations.received(this, data)
      } else {
        super.onMessageReceived(remoteMessage)
      }
      "call" -> {
        Channels.ensure(this, language)
        Calls.ring(this, data)
      }
      "call_end" -> Calls.end(this, data.getValue("channel"), data.getValue("callId"), data.getValue("reason"))
      "read" -> Conversations.read(this, tag, data.getValue("lastReadMessageId"))
      "remove" -> Conversations.remove(this, tag, data.getValue("messageIds").split(',').toSet())
      "edit" -> Conversations.edit(this, tag, data.getValue("messageId"), data.getValue("text"))
      else -> super.onMessageReceived(remoteMessage)
    }
  }
}
