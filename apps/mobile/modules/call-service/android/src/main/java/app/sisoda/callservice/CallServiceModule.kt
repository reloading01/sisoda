package app.sisoda.callservice

import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import com.livekit.reactnative.LiveKitReactNative
import com.livekit.reactnative.audio.processing.AudioProcessorInterface
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.nio.ByteBuffer
import java.util.concurrent.Executors

class CallNotice : Record {
  @Field var title: String = ""
  @Field var text: String = ""
  @Field var hangUp: String = ""
  @Field var channelName: String = ""
  @Field var camera: Boolean = false
  @Field var stopShare: String? = null
  @Field var mute: String = ""
  @Field var deafen: String = ""
}

class CallServiceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SisodaCallService")
    Events("onHangUp", "onStopShare", "onToggleMute", "onToggleDeafen", "onDenoiseOverload")

    OnCreate {
      MicGate.onDenoiseOverload = { sendEvent("onDenoiseOverload") }
      CallService.onHangUp = { sendEvent("onHangUp") }
      CallService.onStopShare = { sendEvent("onStopShare") }
      CallService.onToggleMute = { sendEvent("onToggleMute") }
      CallService.onToggleDeafen = { sendEvent("onToggleDeafen") }
    }

    OnDestroy {
      MicGate.onDenoiseOverload = null
      CallService.onHangUp = null
      CallService.onStopShare = null
      CallService.onToggleMute = null
      CallService.onToggleDeafen = null
    }

    // Starting again with new text or camera state updates the shown notification.
    Function("start") { notice: CallNotice ->
      val context = appContext.reactContext ?: return@Function
      val intent = Intent(context, CallService::class.java)
        .putExtra(CallService.EXTRA_TITLE, notice.title)
        .putExtra(CallService.EXTRA_TEXT, notice.text)
        .putExtra(CallService.EXTRA_HANG_UP, notice.hangUp)
        .putExtra(CallService.EXTRA_CHANNEL_NAME, notice.channelName)
        .putExtra(CallService.EXTRA_CAMERA, notice.camera)
        .putExtra(CallService.EXTRA_STOP_SHARE, notice.stopShare)
        .putExtra(CallService.EXTRA_MUTE, notice.mute)
        .putExtra(CallService.EXTRA_DEAFEN, notice.deafen)
      ContextCompat.startForegroundService(context, intent)
    }

    Function("stop") {
      val context = appContext.reactContext ?: return@Function Unit
      context.stopService(Intent(context, CallService::class.java))
      Unit
    }

    Function("setMicGate") { open: Boolean ->
      MicGate.open = open
      if (!open) MicGate.install()
    }

    // Sis Perdesi: DeepFilterNet3 on the sent audio. Only called from a live room.
    Function("setDenoise") { on: Boolean ->
      if (on) MicGate.install()
      MicGate.setDenoise(on)
    }

    // A smartwatch offers itself as a Bluetooth call headset; such a call output should not take over.
    Function("bluetoothIsWearable") {
      val context = appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return@Function false
      val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val adapter = (context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter ?: return@Function false
      val headsets = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).filter { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
      try {
        headsets.isNotEmpty() && headsets.all {
          adapter.getRemoteDevice(it.address).bluetoothClass?.majorDeviceClass == BluetoothClass.Device.Major.WEARABLE
        }
      } catch (e: Exception) {
        Log.w("SisodaCallService", "Reading the Bluetooth device class failed", e)
        false
      }
    }
  }
}

internal object Dfn3 {
  const val FRAME = 480
  const val OK = 0
  const val OVERLOADED = 1

  init {
    System.loadLibrary("sisoda_dfn3")
  }

  external fun create(): Long
  external fun process(state: Long, buffer: ByteBuffer): Int
  external fun free(state: Long)
}

// Runs on WebRTC's capture thread after its own processing, before encoding. The level meter reads the
// recording before this, so it keeps hearing while the gate is shut.
private object MicGate : AudioProcessorInterface {
  @Volatile var open = true
  @Volatile var onDenoiseOverload: (() -> Unit)? = null

  // Loading and freeing the model take long, so they run here and never on the capture thread.
  private val loader = Executors.newSingleThreadExecutor()
  // Guarded by `this`; the capture thread holds it while denoising a frame.
  private var dfn3 = 0L
  @Volatile private var sampleRate = 0

  // Only from a live room, once WebRTC's processing exists.
  fun install() {
    val controller = LiveKitReactNative.audioProcessingController
    if (controller.capturePostProcessor !== MicGate) controller.capturePostProcessor = MicGate
  }

  fun setDenoise(on: Boolean) {
    loader.execute {
      if (on) {
        if (synchronized(this) { dfn3 } != 0L) return@execute
        val created = Dfn3.create()
        if (created == 0L) Log.e(TAG, "Loading DeepFilterNet3 failed") else synchronized(this) { dfn3 = created }
      } else {
        val old = synchronized(this) { dfn3.also { dfn3 = 0L } }
        if (old != 0L) Dfn3.free(old)
      }
    }
  }

  override fun isEnabled() = true
  override fun getName() = "sisoda-mic-gate"
  override fun initializeAudioProcessing(sampleRateHz: Int, numChannels: Int) {
    sampleRate = sampleRateHz
    if (sampleRateHz != 48000) Log.w(TAG, "Capture runs at $sampleRateHz Hz; Sis Perdesi needs 48000 and stays off")
  }
  override fun resetAudioProcessing(newRate: Int) {
    initializeAudioProcessing(newRate, 1)
  }

  override fun processAudio(numBands: Int, numFrames: Int, buffer: ByteBuffer) {
    if (sampleRate == 48000 && numFrames == Dfn3.FRAME) {
      synchronized(this) {
        val status = if (dfn3 != 0L) Dfn3.process(dfn3, buffer) else Dfn3.OK
        if (status != Dfn3.OK) {
          Log.e(TAG, if (status == Dfn3.OVERLOADED) "DeepFilterNet3 is too slow on this device" else "DeepFilterNet3 failed on a frame")
          val old = dfn3
          dfn3 = 0L
          loader.execute {
            Dfn3.free(old)
            if (status == Dfn3.OVERLOADED) onDenoiseOverload?.invoke()
          }
        }
      }
    }
    if (open) return
    val samples = buffer.duplicate()
    samples.clear()
    while (samples.hasRemaining()) samples.put(0)
  }
}

private const val TAG = "SisodaMicGate"
