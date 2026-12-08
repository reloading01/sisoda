package app.sisoda.callservice

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

// Keeps the microphone (and camera) usable while the app is in the background or the screen is off:
// Android cuts capture for background apps without a foreground service of the matching type.
class CallService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_HANG_UP) {
      onHangUp?.invoke()
      return START_NOT_STICKY
    }
    if (intent?.action == ACTION_STOP_SHARE) {
      onStopShare?.invoke()
      return START_NOT_STICKY
    }
    if (intent?.action == ACTION_TOGGLE_MUTE) {
      onToggleMute?.invoke()
      return START_NOT_STICKY
    }
    if (intent?.action == ACTION_TOGGLE_DEAFEN) {
      onToggleDeafen?.invoke()
      return START_NOT_STICKY
    }
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: ""
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""
    val hangUp = intent?.getStringExtra(EXTRA_HANG_UP) ?: ""
    val camera = intent?.getBooleanExtra(EXTRA_CAMERA, false) ?: false
    val stopShare = intent?.getStringExtra(EXTRA_STOP_SHARE)
    val mute = intent?.getStringExtra(EXTRA_MUTE) ?: ""
    val deafen = intent?.getStringExtra(EXTRA_DEAFEN) ?: ""

    val manager = getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL_ID) == null) {
      val name = intent?.getStringExtra(EXTRA_CHANNEL_NAME) ?: "Voice"
      manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, name, NotificationManager.IMPORTANCE_LOW))
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    fun action(requestCode: Int, action: String) = PendingIntent.getService(
      this,
      requestCode,
      Intent(this, CallService::class.java).setAction(action),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_call_service)
      .setContentTitle(title)
      .setContentText(text)
      .setContentIntent(open)
      .setOngoing(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setColor(0xFFD99A5B.toInt())
    // Android shows three actions at most, so stopping a share takes deafen's place.
    if (stopShare != null) builder.addAction(0, stopShare, action(2, ACTION_STOP_SHARE))
    builder.addAction(0, mute, action(3, ACTION_TOGGLE_MUTE))
    if (stopShare == null) builder.addAction(0, deafen, action(4, ACTION_TOGGLE_DEAFEN))
    builder.addAction(0, hangUp, action(1, ACTION_HANG_UP))
    val notification = builder.build()

    var types = 0
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      if (camera) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
    }
    ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, types)
    return START_NOT_STICKY
  }

  // The app was swiped away: the call cannot go on without its JS side.
  override fun onTaskRemoved(rootIntent: Intent?) {
    stopSelf()
  }

  companion object {
    const val CHANNEL_ID = "sisoda-call"
    const val NOTIFICATION_ID = 4107
    const val ACTION_HANG_UP = "app.sisoda.callservice.HANG_UP"
    const val ACTION_STOP_SHARE = "app.sisoda.callservice.STOP_SHARE"
    const val ACTION_TOGGLE_MUTE = "app.sisoda.callservice.TOGGLE_MUTE"
    const val ACTION_TOGGLE_DEAFEN = "app.sisoda.callservice.TOGGLE_DEAFEN"
    const val EXTRA_TITLE = "title"
    const val EXTRA_TEXT = "text"
    const val EXTRA_HANG_UP = "hangUp"
    const val EXTRA_CAMERA = "camera"
    const val EXTRA_CHANNEL_NAME = "channelName"
    const val EXTRA_STOP_SHARE = "stopShare"
    const val EXTRA_MUTE = "mute"
    const val EXTRA_DEAFEN = "deafen"
    var onHangUp: (() -> Unit)? = null
    var onStopShare: (() -> Unit)? = null
    var onToggleMute: (() -> Unit)? = null
    var onToggleDeafen: (() -> Unit)? = null
  }
}
