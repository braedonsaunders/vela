package app.ether.vela.player

import android.os.SystemClock
import android.util.Log
import org.json.JSONObject

internal object PlayStartLog {
  private val actionPattern = Regex("play-[0-9]{1,20}-[0-9]{1,20}")

  fun id(value: String?): String? = value?.takeIf(actionPattern::matches)

  fun mark(actionId: String, event: String, atMs: Long = SystemClock.elapsedRealtime(), vararg facts: Pair<String, Any?>) {
    val json = JSONObject().put("id", actionId).put("event", event).put("tMs", atMs)
    for ((key, value) in facts) if (value != null) json.put(key, value)
    Log.i("vela-start", "[vela-start] $json")
  }
}
