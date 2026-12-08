package app.sisoda.push

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.Typeface
import android.util.Log
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale

// Round avatars for notifications, cached on disk by URL. Without a picture (or when it can't be
// fetched) the initial on the same tint as in the app.
object Avatars {
  private const val SIZE = 192
  private val tints = listOf("#4f6b8a", "#3d7570", "#5c7a4c", "#94643a", "#87506a", "#675a8a").map(Color::parseColor)

  fun load(context: Context, url: String, username: String): Bitmap = picture(context, url)?.let(::round) ?: initial(username)

  private fun picture(context: Context, url: String): Bitmap? {
    if (url.isEmpty()) return null
    val dir = File(context.cacheDir, "push-avatars").apply { mkdirs() }
    val file = File(dir, sha1(url))
    if (!file.exists()) {
      try {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = 4_000
        connection.readTimeout = 4_000
        try {
          if (connection.responseCode != 200) {
            Log.w(TAG, "Avatar $url answered ${connection.responseCode}")
            return null
          }
          val temp = File(dir, "${file.name}.part")
          connection.inputStream.use { input -> temp.outputStream().use { input.copyTo(it) } }
          temp.renameTo(file)
        } finally {
          connection.disconnect()
        }
      } catch (err: Exception) {
        Log.w(TAG, "Downloading avatar $url failed", err)
        return null
      }
    }
    return BitmapFactory.decodeFile(file.path) ?: run {
      Log.w(TAG, "Avatar $url is not an image")
      file.delete()
      null
    }
  }

  private fun round(source: Bitmap): Bitmap {
    val side = minOf(source.width, source.height)
    val square = Bitmap.createBitmap(source, (source.width - side) / 2, (source.height - side) / 2, side, side)
    val scaled = Bitmap.createScaledBitmap(square, SIZE, SIZE, true)
    val output = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = BitmapShader(scaled, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
    Canvas(output).drawCircle(SIZE / 2f, SIZE / 2f, SIZE / 2f, paint)
    return output
  }

  private fun initial(username: String): Bitmap {
    val output = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(output)
    canvas.drawCircle(SIZE / 2f, SIZE / 2f, SIZE / 2f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = tintOf(username) })
    val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      textSize = SIZE * 0.42f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      textAlign = Paint.Align.CENTER
    }
    val letter = username.take(1).uppercase(Locale.forLanguageTag("tr"))
    canvas.drawText(letter, SIZE / 2f, SIZE / 2f - (text.descent() + text.ascent()) / 2, text)
    return output
  }

  // FNV-1a over code points, as tintOf in src/theme.ts, so the color matches the app's.
  private fun tintOf(name: String): Int {
    var hash = 0x811c9dc5.toInt()
    name.codePoints().forEach { hash = (hash xor it) * 0x01000193 }
    return tints[((hash.toLong() and 0xffffffffL) % tints.size).toInt()]
  }

  private fun sha1(value: String) = MessageDigest.getInstance("SHA-1").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

  private const val TAG = "SisodaPush"
}
