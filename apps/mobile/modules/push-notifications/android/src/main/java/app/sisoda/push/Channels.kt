package app.sisoda.push

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationManagerCompat
import java.util.Locale

// Android notification channels (tuned by the user in the system settings) and what every
// notification of this module shares: language, icon, color, opening the app.
object Channels {
  const val DMS = "dm"
  const val MENTIONS = "mentions"
  const val SERVER = "server"
  const val CALLS = "calls_v2"
  const val MISSED = "missed_calls"
  // expo-notifications' default channel (app.config.ts): reminders and the other pushes it shows.
  const val OTHER = "messages_v2"

  const val EXTRA_URL = "app.sisoda.push.URL"
  const val EXTRA_ACCEPT_CALL = "app.sisoda.push.ACCEPT_CALL"
  const val ACCENT = 0xFFD99A5B.toInt()

  // Pushes carry the app's language, which may differ from the phone's.
  fun localized(context: Context, language: String): Context {
    val config = Configuration(context.resources.configuration)
    config.setLocale(Locale.forLanguageTag(if (language == "en") "en" else "tr"))
    return context.createConfigurationContext(config)
  }

  // Creating an existing channel again only renames it; sound and importance stay as the user set them.
  fun ensure(context: Context, language: String): List<Pair<String, String>> {
    val strings = localized(context, language)
    val manager = NotificationManagerCompat.from(context)
    val messageSound = rawSound(context, "message")
    val notificationAudio = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val ringAudio = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val channels = listOf(
      message(DMS, strings.getString(R.string.push_channel_dms), messageSound, notificationAudio),
      message(MENTIONS, strings.getString(R.string.push_channel_mentions), messageSound, notificationAudio),
      message(SERVER, strings.getString(R.string.push_channel_server), messageSound, notificationAudio),
      NotificationChannelCompat.Builder(CALLS, NotificationManagerCompat.IMPORTANCE_HIGH)
        .setName(strings.getString(R.string.push_channel_calls))
        .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), ringAudio)
        .setVibrationEnabled(true)
        .setVibrationPattern(longArrayOf(0, 800, 1200))
        .build(),
      NotificationChannelCompat.Builder(MISSED, NotificationManagerCompat.IMPORTANCE_DEFAULT)
        .setName(strings.getString(R.string.push_channel_missed))
        .build(),
      message(OTHER, strings.getString(R.string.push_channel_other), messageSound, notificationAudio),
    )
    manager.createNotificationChannelsCompat(channels)
    // Replaced by CALLS (a channel's sound can't change) and by the kinds above.
    manager.deleteNotificationChannel("calls")
    manager.deleteNotificationChannel("messages")
    return channels.map { it.id to it.name.toString() }
  }

  private fun message(id: String, name: String, sound: Uri?, audio: AudioAttributes) =
    NotificationChannelCompat.Builder(id, NotificationManagerCompat.IMPORTANCE_HIGH)
      .setName(name)
      .setSound(sound, audio)
      .setLightsEnabled(true)
      .setLightColor(ACCENT)
      .build()

  // Sisoda's message sound, bundled by the expo-notifications config plugin.
  private fun rawSound(context: Context, name: String): Uri? {
    val id = context.resources.getIdentifier(name, "raw", context.packageName)
    return if (id == 0) null else Uri.parse("android.resource://${context.packageName}/$id")
  }

  // Covers the Android 13+ permission and notifications turned off for the app on older versions.
  fun canNotify(context: Context) = NotificationManagerCompat.from(context).areNotificationsEnabled()

  // The monochrome icon the expo-notifications config plugin generates for the app.
  fun smallIcon(context: Context): Int =
    context.resources.getIdentifier("notification_icon", "drawable", context.packageName).takeIf { it != 0 }
      ?: context.applicationInfo.icon

  fun launchIntent(context: Context, url: String, acceptCall: String? = null): Intent {
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?: error("${context.packageName} has no launcher activity")
    return intent
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_URL, url)
      .apply { if (acceptCall != null) putExtra(EXTRA_ACCEPT_CALL, acceptCall) }
  }

  // One PendingIntent per conversation or call, told apart by the request code.
  fun openApp(context: Context, key: String, url: String): PendingIntent =
    PendingIntent.getActivity(
      context,
      key.hashCode(),
      launchIntent(context, url),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
}
