package app.ether.vela.updates

import java.net.URI
import java.net.URL

internal const val UPDATE_BASE_METADATA = "app.ether.vela.UPDATE_BASE_URL"

internal class AndroidUpdateBase private constructor(val href: String, private val directory: URI) {
  private val production = href == "https://github.com/braedonsaunders/vela/releases/download/"
  private val apkPath = Regex(Regex.escape(href) + """v(\d+\.\d+\.\d+)/Vela-\1-android(tv)?\.apk""")

  fun permitsApk(url: String): Boolean = apkPath.matches(url)

  fun permitsRequest(url: URL): Boolean {
    if (url.protocol != "https" || url.userInfo != null) return false
    val port = if (url.port == -1) 443 else url.port
    if (production) return port == 443 && url.host in githubHosts
    val basePort = if (directory.port == -1) 443 else directory.port
    if (url.host != directory.host || port != basePort) return false
    // A redirect may stay beneath the configured directory. Reject encoded and dot segments
    // before a server has a chance to interpret them as a different path.
    return url.path.startsWith(directory.rawPath) && url.path.split('/').all { segment ->
      segment != "." && segment != ".." && simpleSegment.matches(segment)
    }
  }

  companion object {
    private val githubHosts = setOf("github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com")
    private val simpleSegment = Regex("[A-Za-z0-9._~-]*")
    private val directoryPath = Regex("/(?:[A-Za-z0-9._~-]+/)*")

    fun parse(value: String?): AndroidUpdateBase? {
      if (value == null) return null
      val uri = runCatching { URI(value) }.getOrNull() ?: return null
      if (uri.scheme != "https" || uri.host.isNullOrEmpty() || uri.userInfo != null ||
        uri.rawQuery != null || uri.rawFragment != null || (uri.port != -1 && uri.port !in 1..65_535) ||
        !directoryPath.matches(uri.rawPath) || uri.normalize() != uri) return null
      return AndroidUpdateBase(value, uri)
    }
  }
}
