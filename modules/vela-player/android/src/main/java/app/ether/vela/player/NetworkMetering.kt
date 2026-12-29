// Whether the device's network is metered (mobile data, a metered Wi-Fi or hotspot), for the
// app's streaming quality cap. A TV on Ethernet or unmetered Wi-Fi reports unmetered.
package app.ether.vela.player

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities

object NetworkMetering {
  @Volatile private var meteredValue = false
  /** What carries the traffic (`cable`, `wifi`, `cellular`, `other`), for problem reports. Known once [metered] was asked. */
  @Volatile var connection: String? = null
    private set
  private var registered = false
  /** Hears every change, once the app listens. */
  @Volatile var changed: ((Boolean, Boolean) -> Unit)? = null

  @Synchronized
  fun metered(context: Context?): Boolean {
    val connectivity = context?.getSystemService(ConnectivityManager::class.java) ?: return false
    if (!registered) {
      registered = true
      val active = connectivity.getNetworkCapabilities(connectivity.activeNetwork)
      meteredValue = metered(active)
      connection = kind(active)
      try {
        connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
          override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            update(capabilities)
          }
          override fun onLost(network: Network) {
            update(null)
          }
        })
      } catch (_: SecurityException) {
        // Without the network-state permission: the path as it stood, never updated.
      }
    }
    return meteredValue
  }

  private fun update(capabilities: NetworkCapabilities?) {
    val wasConnected = connection != null
    val connected = capabilities != null
    val next = metered(capabilities)
    connection = kind(capabilities)
    if (next == meteredValue && connected == wasConnected) return
    meteredValue = next
    changed?.invoke(next, connected)
  }

  private fun kind(capabilities: NetworkCapabilities?): String? = when {
    capabilities == null -> null
    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "cable"
    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
    else -> "other"
  }

  private fun metered(capabilities: NetworkCapabilities?): Boolean =
    capabilities != null && !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
}
