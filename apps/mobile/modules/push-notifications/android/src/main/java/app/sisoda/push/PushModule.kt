package app.sisoda.push

import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PushModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext) { "React context is gone" }

  override fun definition() = ModuleDefinition {
    Name("SisodaPush")
    Events("onOpen")

    // A notification tapped (or a call answered) while the app was already running.
    OnNewIntent { intent -> takeOpen(intent)?.let { sendEvent("onOpen", it) } }

    // ...or the one that started the app.
    Function("takeInitialOpen") { appContext.currentActivity?.intent?.let(::takeOpen) }

    Function("ensureChannels") { language: String ->
      Channels.ensure(context, language).map { (id, name) -> mapOf("id" to id, "name" to name) }
    }

    Function("dismissConversation") { channelId: String, lastReadMessageId: String? ->
      Conversations.read(context, channelId, lastReadMessageId)
    }

    Function("clearConversations") { Conversations.clearAll(context) }

    Function("removeMessage") { channelId: String, messageId: String ->
      Conversations.remove(context, channelId, setOf(messageId))
    }

    // The app took over the ring (its own call screen) or saw it end; reason as in CallEndReason.
    Function("endCall") { channelId: String, reason: String? ->
      if (reason == null) Calls.take(context, channelId) else Calls.end(context, channelId, "", reason)
      Unit
    }

    // Android 14+ lets people turn the call screen over the lock screen off.
    Function("canUseFullScreenIntent") {
      Build.VERSION.SDK_INT < 34 || context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
    }

    Function("openFullScreenIntentSettings") {
      context.startActivity(
        Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    }
  }

  // Read once: an activity recreated later keeps its intent, which must not open the chat again.
  private fun takeOpen(intent: Intent): Map<String, String?>? {
    val url = intent.getStringExtra(Channels.EXTRA_URL) ?: return null
    val acceptCall = intent.getStringExtra(Channels.EXTRA_ACCEPT_CALL)
    intent.removeExtra(Channels.EXTRA_URL)
    intent.removeExtra(Channels.EXTRA_ACCEPT_CALL)
    return mapOf("url" to url, "acceptCall" to acceptCall)
  }
}
