package app.ether.vela.player

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.SystemClock
import android.util.Base64
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.Closeable
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** A per-launch LAN listener. Every request is scoped to a short-lived, single-use pairing URL. */
internal class CompanionControllerServer private constructor(
  private val socket: ServerSocket,
  private val assets: Map<String, ByteArray>,
  private val hints: JSONObject,
  private val input: (JSONObject) -> Unit,
) : Closeable {
  private data class Pairing(val token: String, val expires: Long, var player: Socket? = null)
  private val slots = mutableMapOf<Int, Pairing>()
  private val random = SecureRandom()
  private val clients = ConcurrentHashMap.newKeySet<Socket>()
  private val workers = ThreadPoolExecutor(0, 8, 15, TimeUnit.SECONDS, SynchronousQueue())
  private val authority = "${socket.inetAddress.hostAddress}:${socket.localPort}"
  private val origin = "http://$authority"
  private val minimumSlot = hints.getInt("firstSlot")
  private val maximumSlot = hints.getInt("lastSlot")

  init {
    thread(name = "Vela companion controller listener", isDaemon = true) {
      while (!socket.isClosed) {
        val client = try { socket.accept() } catch (_: Exception) { break }
        clients.add(client)
        try {
          workers.execute {
            try { client.use(::respond) } catch (_: Exception) { /* closed or invalid request */ }
            finally { clients.remove(client) }
          }
        } catch (_: Exception) {
          clients.remove(client)
          client.close()
        }
      }
    }
  }

  @Synchronized
  fun reserve(slot: Int): String? {
    if (slot !in minimumSlot..maximumSlot || socket.isClosed) return null
    revoke(slot)
    val token = Base64.encodeToString(ByteArray(18).also(random::nextBytes), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    slots[slot] = Pairing(token, SystemClock.elapsedRealtime() + 120_000)
    return "$origin/companion/$token/"
  }

  @Synchronized
  fun revoke(slot: Int) {
    if (slot !in minimumSlot..maximumSlot) return
    slots.remove(slot)?.player?.let {
      runCatching { it.close() }
      event("left", slot)
    }
  }

  @Synchronized
  override fun close() {
    runCatching { socket.close() }
    slots.keys.toList().forEach(::revoke)
    clients.forEach { runCatching { it.close() } }
    workers.shutdownNow()
  }

  private fun event(type: String, slot: Int) = input(JSONObject().put("type", type).put("slot", slot))

  private fun line(from: InputStream): String {
    val value = StringBuilder()
    while (value.length < 2048) {
      val byte = from.read()
      check(byte >= 0)
      if (byte == 10) return value.toString().removeSuffix("\r")
      value.append(byte.toChar())
    }
    error("Request line too long")
  }

  private fun respond(client: Socket) {
    client.soTimeout = 5000
    val from = BufferedInputStream(client.getInputStream())
    val to = client.getOutputStream()
    val request = line(from).split(' ')
    if (request.size != 3 || request[0] != "GET" || request[2] != "HTTP/1.1") return reply(to, "400 Bad Request")
    val headers = mutableMapOf<String, String>()
    var ended = false
    repeat(32) {
      if (!ended) {
        val row = line(from)
        if (row.isEmpty()) ended = true
        else {
          val name = row.substringBefore(':').lowercase()
          check(name !in headers && ':' in row)
          headers[name] = row.substringAfter(':').trim()
        }
      }
    }
    if (!ended || headers["host"] != authority) return reply(to, "400 Bad Request")
    val path = Regex("^/companion/([A-Za-z0-9_-]{24})(?:/([A-Za-z0-9][A-Za-z0-9_.-]{0,70})?)?$").matchEntire(request[1])
      ?: return reply(to, "404 Not Found")
    val token = path.groupValues[1]
    val entry = synchronized(this) {
      slots.entries.firstOrNull { (_, pair) -> pair.token == token && pair.expires > SystemClock.elapsedRealtime() }
        ?.let { it.key to it.value }
    } ?: return reply(to, "404 Not Found")
    if (!request[1].startsWith("/companion/$token/")) return reply(to, "307 Temporary Redirect", extra = "Location: /companion/$token/\r\n")
    val resource = path.groupValues[2].ifEmpty { "index.html" }
    if (resource != "socket") {
      val bytes = assets[resource] ?: return reply(to, "404 Not Found")
      val type = when (resource.substringAfterLast('.')) {
        "html" -> "text/html; charset=utf-8"
        "js", "mjs" -> "text/javascript; charset=utf-8"
        "css" -> "text/css; charset=utf-8"
        "svg" -> "image/svg+xml"
        else -> "application/json"
      }
      return reply(to, "200 OK", bytes, "Content-Type: $type\r\n")
    }
    val key = headers["sec-websocket-key"] ?: return reply(to, "400 Bad Request")
    val validKey = runCatching { Base64.decode(key, Base64.DEFAULT).size == 16 }.getOrDefault(false)
    if (!validKey || headers["origin"] != origin || headers["sec-websocket-version"] != "13" ||
      !headers["upgrade"].equals("websocket", true) ||
      !headers["connection"].orEmpty().split(',').any { it.trim().equals("Upgrade", true) }) {
      return reply(to, "403 Forbidden")
    }
    val (slot, pairing) = entry
    synchronized(this) {
      if (slots[slot] !== pairing || pairing.player != null || pairing.expires <= SystemClock.elapsedRealtime()) {
        return reply(to, "404 Not Found")
      }
      pairing.player = client
    }
    val accept = MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray())
    try {
      to.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        "Sec-WebSocket-Accept: ${Base64.encodeToString(accept, Base64.NO_WRAP)}\r\n\r\n").toByteArray())
      synchronized(this) {
        if (slots[slot] !== pairing) return
        event("joined", slot)
      }
      val joined = JSONObject().put("type", "joined").put("slot", slot).put("configuration", hints.opt("configuration")).toString().toByteArray()
      frame(to, 1, joined)
      client.soTimeout = 20_000
      receive(slot, pairing, from, to)
    } finally {
      synchronized(this) {
        if (slots[slot] === pairing) {
          slots.remove(slot)
          event("left", slot)
        }
      }
    }
  }

  private fun reply(to: OutputStream, status: String, body: ByteArray = byteArrayOf(), extra: String = "") {
    val header = "HTTP/1.1 $status\r\nConnection: close\r\nContent-Length: ${body.size}\r\n" +
      "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n" +
      "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src ws://$authority; frame-ancestors 'none'\r\n" +
      extra + "\r\n"
    to.write(header.toByteArray())
    to.write(body)
  }

  private fun InputStream.exact(size: Int): ByteArray {
    val bytes = ByteArray(size)
    var read = 0
    while (read < size) {
      val count = read(bytes, read, size - read)
      check(count > 0)
      read += count
    }
    return bytes
  }

  private fun frame(to: OutputStream, op: Int, bytes: ByteArray) {
    to.write(128 or op)
    if (bytes.size < 126) {
      to.write(bytes.size)
    } else {
      to.write(126)
      to.write(bytes.size shr 8)
      to.write(bytes.size and 255)
    }
    to.write(bytes)
  }

  private fun receive(slot: Int, pairing: Pairing, from: InputStream, to: OutputStream) {
    var sequence = 0L
    var rateStart = SystemClock.elapsedRealtime()
    var count = 0
    var ping = false
    while (true) {
      val first = try { from.read() } catch (_: SocketTimeoutException) {
        if (ping) return
        frame(to, 9, byteArrayOf())
        ping = true
        continue
      }
      if (first < 0 || first and 0xf0 != 0x80) return
      val second = from.read()
      if (second < 0 || second and 128 == 0) return
      val code = first and 15
      val size = when (val length = second and 127) {
        126 -> from.exact(2).let { (it[0].toInt() and 255) * 256 + (it[1].toInt() and 255) }
        127 -> return
        else -> length
      }
      if (size > 1024 || (code >= 8 && size > 125)) return
      val mask = from.exact(4)
      val bytes = from.exact(size)
      for (index in bytes.indices) bytes[index] = (bytes[index].toInt() xor mask[index % 4].toInt()).toByte()
      ping = false
      when (code) {
        8 -> return
        9 -> frame(to, 10, bytes)
        10 -> Unit
        1 -> {
          val now = SystemClock.elapsedRealtime()
          if (now - rateStart >= 1000) { rateStart = now; count = 0 }
          if (++count > 300) return
          val message = runCatching { JSONObject(bytes.toString(Charsets.UTF_8)) }.getOrNull() ?: continue
          val next = message.opt("seq") as? Number ?: continue
          val seq = next.toLong()
          if (seq <= sequence || seq > 9007199254740991L || next.toDouble() != seq.toDouble()) continue
          val assigned = validated(message) ?: continue
          sequence = seq
          synchronized(this) {
            if (slots[slot] !== pairing) return
            input(assigned.put("slot", slot).put("seq", seq))
          }
        }
        else -> return
      }
    }
  }

  private fun validated(message: JSONObject): JSONObject? {
    val type = message.optString("type")
    val result = JSONObject().put("type", type)
    if (type == "button") {
      val button = message.optString("button")
      val down = message.opt("down") as? Boolean ?: return null
      if (button.isEmpty() || button.length > 64) return null
      return result.put("button", button).put("down", down)
    }
    if (type == "axis") {
      val axis = message.optString("axis")
      val value = (message.opt("value") as? Number)?.toDouble() ?: return null
      if (axis !in axes || value !in -1.0..1.0) return null
      return result.put("axis", axis).put("value", value)
    }
    return null
  }

  companion object {
    private val filename = Regex("[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\\.(css|js|mjs|json|svg)")
    private val axes = setOf("lx", "ly", "rx", "ry")
    fun open(context: Context, hints: JSONObject, input: (JSONObject) -> Unit): CompanionControllerServer? {
      val manager = context.getSystemService(ConnectivityManager::class.java) ?: return null
      val network = manager.activeNetwork ?: return null
      val capabilities = manager.getNetworkCapabilities(network) ?: return null
      if (!capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
        !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return null
      val address = manager.getLinkProperties(network)?.linkAddresses?.map { it.address }
        ?.filterIsInstance<Inet4Address>()?.firstOrNull { it.isSiteLocalAddress || it.isLinkLocalAddress } ?: return null
      val first = hints.optInt("firstSlot")
      val last = hints.optInt("lastSlot")
      if (first !in 2..16 || last !in first..16) return null
      val supplied = hints.optJSONObject("assets") ?: return null
      val assets = mutableMapOf<String, ByteArray>()
      for (name in supplied.keys()) {
        if (name != "index.html" && !filename.matches(name)) return null
        val text = supplied.opt(name) as? String ?: return null
        val data = text.toByteArray()
        if (data.size > 96 * 1024 || assets.size >= 17) return null
        assets[name] = data
      }
      if ("index.html" !in assets || assets.values.sumOf { it.size } > 384 * 1024) return null
      val socket = ServerSocket()
      return try {
        socket.bind(InetSocketAddress(address, 0), 8)
        CompanionControllerServer(socket, assets, hints, input)
      } catch (_: Exception) {
        socket.close()
        null
      }
    }
  }
}
