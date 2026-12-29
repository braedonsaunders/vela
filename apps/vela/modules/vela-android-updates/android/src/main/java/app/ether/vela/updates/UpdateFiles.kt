package app.ether.vela.updates

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import android.util.AtomicFile
import android.util.Base64
import net.i2p.crypto.eddsa.EdDSAEngine
import net.i2p.crypto.eddsa.EdDSAPublicKey
import net.i2p.crypto.eddsa.spec.EdDSANamedCurveTable
import net.i2p.crypto.eddsa.spec.EdDSAPublicKeySpec
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

internal const val UPDATE_BASE = "https://github.com/braedonsaunders/vela/releases/download/"
internal const val UPDATE_KEY_METADATA = "app.ether.vela.UPDATE_PUBLIC_KEYS"
internal const val INSTALL_PERMISSION = "android.permission.REQUEST_INSTALL_PACKAGES"

internal class UpdateRefused(val reason: String) : IOException(reason)
internal class UpdatePaused : IOException()

internal class UpdateFiles(private val context: Context) {
  private val directory = File(context.cacheDir, "vela-updates")
  private val channel = AtomicFile(File(context.cacheDir, "vela-update-channel"))
  private var fetchedChannel: Pair<ByteArray, ByteArray>? = null
  @Volatile var progress = 0
    private set
  @Volatile private var connection: HttpsURLConnection? = null
  @Volatile private var active = true
  @Volatile private var generation = 0
  var candidate: File? = null
    private set

  fun foreground(value: Boolean) {
    active = value
    if (!value) {
      generation++
      connection?.let { request -> Thread { runCatching { request.disconnect() } }.start() }
    }
  }

  fun requireForeground(token: Int = generation) {
    if (!active || generation != token) throw UpdatePaused()
  }

  fun cleanupInstalled(versionCode: Long) {
    directory.listFiles()?.forEach { file ->
      val code = file.name.substringBefore('-').toLongOrNull()
      if (code == null || code <= versionCode) file.delete()
    }
  }

  fun discard() {
    candidate = null
    directory.listFiles()?.forEach { it.delete() }
  }

  fun manifest(keys: List<String>, cached: Boolean): Map<String, Any>? {
    val token = generation
    requireForeground(token)
    val url = UPDATE_BASE + "vela-stable/android.json"
    val (bytes, signatureBytes) = if (cached) {
      try {
        val saved = JSONObject(channel.readFully().toString(Charsets.UTF_8))
        Base64.decode(saved.getString("document"), Base64.DEFAULT) to
          Base64.decode(saved.getString("signature"), Base64.DEFAULT)
      } catch (_: Exception) { return null }
    } else smallFile(url, 16_384, token) to smallFile("$url.sig", 256, token)
    requireForeground(token)
    val signature = try {
      Base64.decode(signatureBytes.toString(Charsets.US_ASCII).trim(), Base64.DEFAULT)
    } catch (_: IllegalArgumentException) { ByteArray(0) }
    val curve = EdDSANamedCurveTable.getByName("Ed25519")
    val valid = signature.size == 64 && keys.any { encoded ->
      val key = EdDSAPublicKey(EdDSAPublicKeySpec(Base64.decode(encoded, Base64.DEFAULT), curve))
      runCatching {
        EdDSAEngine(MessageDigest.getInstance("SHA-512")).run {
          initVerify(key)
          update(bytes)
          verify(signature)
        }
      }.getOrDefault(false)
    }
    if (!cached) fetchedChannel = if (valid) bytes to signatureBytes else null
    return mapOf("text" to bytes.toString(Charsets.UTF_8), "signatureValid" to valid)
  }

  fun rememberManifest() {
    val (bytes, signature) = fetchedChannel ?: return
    fetchedChannel = null
    // A cache write failure must not prevent using the freshly verified document.
    runCatching {
      val output = channel.startWrite()
      try {
        val saved = JSONObject().put("document", Base64.encodeToString(bytes, Base64.NO_WRAP))
          .put("signature", Base64.encodeToString(signature, Base64.NO_WRAP))
        output.write(saved.toString().toByteArray(Charsets.UTF_8))
        channel.finishWrite(output)
      } catch (failure: Exception) {
        channel.failWrite(output)
        throw failure
      }
    }
  }

  private fun smallFile(url: String, limit: Int, token: Int): ByteArray =
    request(url, 0, token) { response ->
      if (response.responseCode != 200) throw IOException()
      response.inputStream.use { input ->
        val bytes = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (true) {
          requireForeground(token)
          val read = input.read(buffer)
          if (read < 0) break
          if (bytes.size() + read > limit) throw UpdateRefused("manifest")
          bytes.write(buffer, 0, read)
        }
        bytes.toByteArray()
      }
    }

  private fun apkFile(versionCode: Int, sha256: String): File {
    if (versionCode <= 0 || !sha256.matches(Regex("[a-f0-9]{64}"))) throw UpdateRefused("manifest")
    return File(directory, "$versionCode-$sha256.apk")
  }

  fun cachedApk(versionCode: Int, bytes: Long, sha256: String): Any? {
    val token = generation
    candidate = null
    val file = apkFile(versionCode, sha256)
    val length = file.length()
    if (length > bytes) throw UpdateRefused("size")
    if (length < bytes || !file.isFile) return null
    return try { readApk(file, token) }
    catch (failure: IOException) {
      if (!active || generation != token || failure is UpdatePaused) "paused" else throw failure
    }
  }

  fun download(versionCode: Int, url: String, bytes: Long, sha256: String): Any {
    val token = generation
    progress = 0
    candidate = null
    if (!url.matches(Regex("""https://github\.com/braedonsaunders/vela/releases/download/v\d+\.\d+\.\d+/Vela-\d+\.\d+\.\d+-android(tv)?\.apk""")) ||
      bytes <= 0 || bytes > 2_147_483_647L) {
      throw UpdateRefused("manifest")
    }
    if (!directory.isDirectory && !directory.mkdirs()) throw UpdateRefused("storage")
    val file = apkFile(versionCode, sha256)
    directory.listFiles()?.filter { it != file }?.forEach { it.delete() }
    try {
      for (attempt in 0..2) {
        requireForeground(token)
        val offset = file.length()
        if (offset > bytes) throw UpdateRefused("size")
        // Reserve room for PackageInstaller's staged copy as well as the remaining download.
        if (directory.usableSpace < bytes + (bytes - offset) + 8 * 1024 * 1024) throw UpdateRefused("space")
        progress = (offset * 100 / bytes).toInt()
        if (offset == bytes) break
        try {
          transfer(file, url, offset, bytes, token)
          break
        } catch (failure: IOException) {
          if (failure is UpdateRefused || failure is UpdatePaused || attempt == 2) throw failure
        }
      }
      return readApk(file, token)
    } catch (failure: IOException) {
      if (failure is UpdateRefused) {
        if (failure.reason == "size") file.delete()
        throw failure
      }
      if (!active || generation != token || failure is UpdatePaused) return "paused"
      throw failure // A lost connection leaves the partial file for Range.
    }
  }

  private fun readApk(file: File, token: Int): Map<String, Any> {
    requireForeground(token)
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().buffered().use { input ->
      val buffer = ByteArray(64 * 1024)
      while (true) {
        requireForeground(token)
        val read = input.read(buffer)
        if (read < 0) break
        digest.update(buffer, 0, read)
      }
    }
    candidate = file
    return mapOf("bytes" to file.length(), "sha256" to digest.digest().hex())
  }

  private fun transfer(file: File, url: String, offset: Long, bytes: Long, token: Int) {
    request(url, offset, token) { response ->
      val start = when (response.responseCode) {
        200 -> 0L // A server ignoring Range must replace the partial file.
        206 -> {
          val expected = "bytes $offset-${bytes - 1}/$bytes"
          if (response.getHeaderField("Content-Range") != expected) throw UpdateRefused("size")
          offset
        }
        416 -> throw UpdateRefused("size")
        else -> throw IOException()
      }
      val length = response.getHeaderField("Content-Length")
      if (length != null && length.toLongOrNull() != bytes - start) throw UpdateRefused("size")
      if (start == 0L && directory.usableSpace + file.length() < bytes * 2 + 8 * 1024 * 1024) {
        throw UpdateRefused("space")
      }
      var written = start
      response.inputStream.use { input ->
        file.outputStreamFor(start != 0L).use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            requireForeground(token)
            val count = input.read(buffer)
            if (count < 0) break
            requireForeground(token)
            written += count
            if (written > bytes) throw UpdateRefused("size")
            try { output.write(buffer, 0, count) } catch (_: IOException) { throw UpdateRefused("storage") }
            progress = (written * 100 / bytes).toInt()
          }
        }
      }
      if (written != bytes) throw IOException()
    }
  }

  private fun <T> request(initial: String, offset: Long, token: Int, block: (HttpsURLConnection) -> T): T {
    var url = URL(initial)
    repeat(5) { hop ->
      requireForeground(token)
      if (url.protocol != "https" || url.userInfo != null || url.port !in listOf(-1, 443) ||
        (hop > 0 && url.host !in releaseHosts)) throw UpdateRefused("url")
      val response = url.openConnection() as HttpsURLConnection
      response.instanceFollowRedirects = false
      response.connectTimeout = 10_000
      response.readTimeout = 10_000
      response.setRequestProperty("Accept-Encoding", "identity")
      if (offset > 0) response.setRequestProperty("Range", "bytes=$offset-")
      connection = response
      try {
        requireForeground(token)
        if (response.responseCode !in listOf(301, 302, 303, 307, 308)) return block(response)
        url = URL(url, response.getHeaderField("Location") ?: throw IOException())
      } finally {
        connection = null
        response.disconnect()
      }
    }
    throw UpdateRefused("url")
  }

  private fun File.outputStreamFor(append: Boolean) =
    try { java.io.FileOutputStream(this, append) } catch (_: IOException) { throw UpdateRefused("storage") }

  companion object {
    private val releaseHosts = setOf("github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com")
  }
}

private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

@Suppress("DEPRECATION")
internal val signingFlags: Int
  get() = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

@Suppress("DEPRECATION")
internal fun PackageInfo.code(): Long = if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()

@Suppress("DEPRECATION")
internal fun PackageInfo.identity(legacy: Boolean = false): Map<String, Any> {
  val signatures = if (Build.VERSION.SDK_INT >= 28 && !legacy) signingInfo?.apkContentsSigners else this.signatures
  return mapOf(
    "version" to (versionName ?: ""),
    "versionCode" to code(),
    "sdk" to Build.VERSION.SDK_INT,
    "packageName" to packageName,
    "certificates" to signatures.orEmpty().map { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).hex() }
  )
}
