// Injected only in the local guide diagnostic APK. It records timing and
// request class, without addresses, payloads or authorization data.
module.exports = `
    com.facebook.react.modules.network.OkHttpClientProvider.setOkHttpClientFactory {
      com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder(applicationContext).eventListenerFactory { call ->
        val request = call.request()
        val path = request.url.encodedPath
        val kind = when {
          request.method == "POST" && path == "/vela/v0/playback" -> "playback"
          path.startsWith("/vela/v0/live/") -> "guide"
          else -> null
        }
        if (kind == null) okhttp3.EventListener.NONE else object : okhttp3.EventListener() {
          private val id = System.identityHashCode(call)
          private var started = 0L
          private fun mark(stage: String) {
            val elapsed = android.os.SystemClock.elapsedRealtime() - started
            android.util.Log.i("VelaPlaybackHttp", "$kind $id $stage $elapsed")
          }
          override fun callStart(call: okhttp3.Call) {
            started = android.os.SystemClock.elapsedRealtime()
            mark("enqueue")
          }
          override fun connectionAcquired(call: okhttp3.Call, connection: okhttp3.Connection) = mark("connection")
          override fun requestHeadersStart(call: okhttp3.Call) = mark("request_headers")
          override fun requestBodyEnd(call: okhttp3.Call, byteCount: Long) = mark("request_sent")
          override fun responseHeadersEnd(call: okhttp3.Call, response: okhttp3.Response) = mark("response_headers")
          override fun responseBodyEnd(call: okhttp3.Call, byteCount: Long) = mark("response_body")
        }
      }.build()
    }
`;
