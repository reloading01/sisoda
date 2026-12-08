package app.sisoda.push

import android.content.Context
import android.os.Build
import android.util.Log
import android.webkit.CookieManager
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

// Requests made from a notification while the app may not be running. The session is the API's
// httpOnly cookies, which React Native's HTTP stack keeps in the WebView CookieManager for the
// API's origin; reading and writing them there keeps this and the app on one session.
object Api {
  private const val TAG = "SisodaPush"
  private val refreshLock = Any()

  // Resolves to the final HTTP status, 0 when the API could not be reached.
  fun send(context: Context, origin: String, language: String, method: String, path: String, body: JSONObject?): Int {
    var status = request(context, origin, language, method, path, body)
    if (status == 401) {
      // The refresh token rotates and a replayed one ends the session, so refreshes never overlap.
      val refreshed = synchronized(refreshLock) { request(context, origin, language, "POST", "/api/auth/refresh", null) }
      if (refreshed in 200..299) status = request(context, origin, language, method, path, body)
    }
    if (status !in 200..299) Log.w(TAG, "$method $path answered $status")
    return status
  }

  private fun request(context: Context, origin: String, language: String, method: String, path: String, body: JSONObject?): Int {
    val url = "$origin$path"
    val cookies = CookieManager.getInstance()
    return try {
      val connection = URL(url).openConnection() as HttpURLConnection
      try {
        connection.requestMethod = method
        // A background broadcast gets a minute; a request, a refresh and a retry must fit in it.
        connection.connectTimeout = 8_000
        connection.readTimeout = 10_000
        connection.instanceFollowRedirects = false
        connection.setRequestProperty("user-agent", userAgent(context))
        connection.setRequestProperty("accept-language", language)
        cookies.getCookie(url)?.let { connection.setRequestProperty("cookie", it) }
        if (body != null) {
          connection.doOutput = true
          connection.setRequestProperty("content-type", "application/json")
          connection.outputStream.use { it.write(body.toString().toByteArray()) }
        }
        val status = connection.responseCode
        connection.headerFields.filterKeys { it.equals("set-cookie", ignoreCase = true) }.values.flatten().forEach { cookies.setCookie(url, it) }
        cookies.flush()
        (if (status >= 400) connection.errorStream else connection.inputStream)?.close()
        status
      } finally {
        connection.disconnect()
      }
    } catch (err: Exception) {
      Log.w(TAG, "$method $path failed", err)
      0
    }
  }

  // The same format as the app's (src/api.ts); the API names sessions after it.
  private fun userAgent(context: Context): String {
    val version = context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "0"
    return "SisodaAndroid/$version (Android ${Build.VERSION.RELEASE}; ${Build.MODEL})"
  }
}
