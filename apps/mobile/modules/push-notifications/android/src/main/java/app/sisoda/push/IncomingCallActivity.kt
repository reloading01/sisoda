package app.sisoda.push

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.lang.ref.WeakReference
import kotlin.concurrent.thread

// The ringing screen the call notification opens over the lock screen, drawn natively so it shows
// at once even when the app was not running. Laid out like the app's own (src/components/Voice.tsx).
class IncomingCallActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private var channelId = ""

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    open(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    open(intent)
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    if (current?.get() === this) current = null
    super.onDestroy()
  }

  private fun open(intent: Intent) {
    channelId = intent.getStringExtra(EXTRA_CHANNEL) ?: return finish()
    val call = Calls.current(this, channelId) ?: return finish()
    current = WeakReference(this)
    handler.removeCallbacksAndMessages(null)
    handler.postDelayed({ finish() }, call.getLong("expiresAt") - System.currentTimeMillis())
    val avatar = Avatars.load(this, call.getString("avatar"), call.getString("username"))
    setContentView(layout(call.getString("name"), call.getString("username"), call.getBoolean("video"), avatar, call.getString("lang")))
    // The notification's answer button: shown while the lock screen asks to unlock.
    if (intent.action == ACTION_ACCEPT) accept()
  }

  private fun accept() {
    // Taking the call closes its screen; this one stays open until the app is on its way.
    if (current?.get() === this) current = null
    handler.removeCallbacksAndMessages(null)
    val call = Calls.take(this, channelId) ?: return finish()
    val launch = Channels.launchIntent(this, call.getString("url"), acceptCall = channelId)
    // Unlocking and starting the app can outlast the ring, so the API holds it for us first.
    thread {
      Api.send(applicationContext, call.getString("origin"), call.getString("lang"), "POST", "/api/dms/$channelId/call/answering", null)
      runOnUiThread { launchApp(launch) }
    }
  }

  private fun launchApp(launch: Intent) {
    val keyguard = getSystemService(KeyguardManager::class.java)
    // The app itself does not show over the lock screen, so answering asks to unlock first.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && keyguard.isKeyguardLocked) {
      keyguard.requestDismissKeyguard(
        this,
        object : KeyguardManager.KeyguardDismissCallback() {
          override fun onDismissSucceeded() {
            startActivity(launch)
            finish()
          }

          override fun onDismissCancelled() = finish()

          override fun onDismissError() = finish()
        },
      )
    } else {
      startActivity(launch)
      finish()
    }
  }

  private fun decline() {
    sendBroadcast(Intent(this, ActionReceiver::class.java).setAction(ActionReceiver.ACTION_DECLINE).putExtra(ActionReceiver.EXTRA_CHANNEL, channelId))
    finish()
  }

  private fun layout(name: String, username: String, video: Boolean, avatar: android.graphics.Bitmap, language: String): View {
    val strings = Channels.localized(this, language)
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setBackgroundColor(SUNKEN)
      // Edge to edge: the content keeps clear of the status and navigation bars.
      setOnApplyWindowInsetsListener { view, insets ->
        @Suppress("DEPRECATION")
        view.setPadding(dp(24), insets.systemWindowInsetTop + dp(64), dp(24), insets.systemWindowInsetBottom + dp(64))
        insets
      }
    }
    root.addView(text(strings.getString(if (video) R.string.call_incoming_video else R.string.call_incoming_voice), 16f, MUTED, MEDIUM).apply {
      (layoutParams as LinearLayout.LayoutParams).bottomMargin = dp(32)
    })
    root.addView(ImageView(this).apply {
      setImageBitmap(avatar)
      layoutParams = LinearLayout.LayoutParams(dp(120), dp(120)).apply { bottomMargin = dp(24) }
    })
    root.addView(text(name, 28f, TEXT, BOLD).apply { maxLines = 2; gravity = Gravity.CENTER })
    root.addView(text("@$username", 15f, MUTED, MEDIUM).apply { (layoutParams as LinearLayout.LayoutParams).topMargin = dp(8) })
    root.addView(View(this), LinearLayout.LayoutParams(0, 0, 1f))
    val actions = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
    }
    actions.addView(action(R.drawable.ic_push_hangup, strings.getString(R.string.call_decline), DANGER) { decline() })
    actions.addView(View(this), LinearLayout.LayoutParams(dp(96), 0))
    actions.addView(action(if (video) R.drawable.ic_push_video else R.drawable.ic_push_phone, strings.getString(R.string.call_accept), SUCCESS) { accept() })
    root.addView(actions)
    return root
  }

  private fun action(icon: Int, label: String, color: Int, onPress: () -> Unit): View {
    val column = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
    }
    val button = FrameLayout(this).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(color)
      }
      contentDescription = label
      isClickable = true
      isFocusable = true
      foreground = getDrawable(TypedValue().also { theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, it, true) }.resourceId)
      setOnClickListener { onPress() }
      addView(ImageView(this@IncomingCallActivity).apply {
        setImageResource(icon)
        imageTintList = ColorStateList.valueOf(ACCENT_FG)
      }, FrameLayout.LayoutParams(dp(30), dp(30), Gravity.CENTER))
    }
    column.addView(button, LinearLayout.LayoutParams(dp(72), dp(72)))
    column.addView(text(label, 14f, TEXT, MEDIUM).apply {
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      (layoutParams as LinearLayout.LayoutParams).topMargin = dp(8)
    })
    return column
  }

  private fun text(value: String, size: Float, color: Int, weight: String) = TextView(this).apply {
    text = value
    setTextColor(color)
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    typeface = Typeface.createFromAsset(assets, "fonts/Figtree_$weight.ttf")
    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

  companion object {
    const val ACTION_ACCEPT = "app.sisoda.push.ACCEPT"
    private const val EXTRA_CHANNEL = "channel"
    // The fog theme's dark palette (src/theme.ts); the call screen is always dark, as in the app.
    private val SUNKEN = Color.parseColor("#0e1116")
    private val TEXT = Color.parseColor("#e8ecf1")
    private val MUTED = Color.parseColor("#a5afbb")
    private val DANGER = Color.parseColor("#e0796f")
    private val SUCCESS = Color.parseColor("#7fb89a")
    private val ACCENT_FG = Color.parseColor("#1a1208")
    private const val MEDIUM = "500Medium"
    private const val BOLD = "700Bold"

    private var current: WeakReference<IncomingCallActivity>? = null

    fun intent(context: Context, channelId: String): Intent =
      Intent(context, IncomingCallActivity::class.java)
        .putExtra(EXTRA_CHANNEL, channelId)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)

    // The ring ended elsewhere (answered on another device, cancelled, timed out).
    fun close(channelId: String) {
      val activity = current?.get() ?: return
      activity.runOnUiThread { if (activity.channelId == channelId) activity.finish() }
    }
  }
}
