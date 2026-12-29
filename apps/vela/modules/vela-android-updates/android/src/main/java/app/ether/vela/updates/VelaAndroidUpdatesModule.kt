package app.ether.vela.updates

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

class UpdateInstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    callbacks[intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)]?.invoke(intent)
  }

  companion object {
    internal val callbacks = ConcurrentHashMap<Int, (Intent) -> Unit>()
  }
}

@Suppress("DEPRECATION")
class VelaAndroidUpdatesModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext)
  private val manager get() = context.packageManager
  private val packageName get() = context.packageName
  private val files by lazy { UpdateFiles(context.applicationContext) }
  private var keys = emptyList<String>()
  private var enabled = false
  @Volatile private var sessionId: Int? = null

  override fun definition() = ModuleDefinition {
    Name("VelaAndroidUpdates")

    Function("capability") {
      val installed = manager.getPackageInfo(packageName, PackageManager.GET_PERMISSIONS or signingFlags)
      val installer = if (Build.VERSION.SDK_INT >= 30) manager.getInstallSourceInfo(packageName).installingPackageName
        else manager.getInstallerPackageName(packageName)
      val metadata = manager.getApplicationInfo(packageName, PackageManager.GET_META_DATA).metaData
      keys = metadata?.getString(UPDATE_KEY_METADATA)?.takeIf { it.startsWith("ed25519:") }?.removePrefix("ed25519:")?.split(',').orEmpty()
      enabled = installer != "com.android.vending" && keys.isNotEmpty() &&
        installed.requestedPermissions.orEmpty().contains(INSTALL_PERMISSION)
      if (enabled) {
        files.cleanupInstalled(installed.code())
        installed.identity()
      } else null
    }

    OnActivityEntersForeground { if (enabled) files.foreground(true) }
    OnActivityEntersBackground { if (enabled) files.foreground(false) }
    OnDestroy {
      if (enabled) files.foreground(false)
      sessionId?.let { id ->
        UpdateInstallReceiver.callbacks.remove(id)
        runCatching { manager.packageInstaller.abandonSession(id) }
      }
    }

    AsyncFunction("manifest") { cached: Boolean, promise: Promise -> perform(promise) { files.manifest(keys, cached) } }
    AsyncFunction("download") { versionCode: Int, url: String, bytes: Double, sha256: String, promise: Promise ->
      perform(promise) { files.download(versionCode, url, bytes.toLong(), sha256) }
    }
    Function("progress") { files.progress }
    AsyncFunction("inspect") { promise: Promise ->
      perform(promise) {
        files.candidate?.let { manager.getPackageArchiveInfo(it.path, signingFlags)?.identity() }
      }
    }
    AsyncFunction("discard") { promise: Promise -> perform(promise) { files.discard(); null } }
    Function("canInstall") { enabled && canInstall() }
    Function("openInstallSettings") {
      check(enabled)
      val activity = requireNotNull(appContext.currentActivity)
      val security = Intent(Settings.ACTION_SECURITY_SETTINGS)
      val sources = if (Build.VERSION.SDK_INT >= 26)
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName"))
      else security
      val choices = listOf(sources, security, Intent(Settings.ACTION_SETTINGS)).distinctBy { it.action }
      check(choices.any { intent ->
        try { activity.startActivity(intent); true }
        catch (_: android.content.ActivityNotFoundException) { false }
      })
    }
    AsyncFunction("install") { promise: Promise -> install(promise) }
  }

  private fun perform(promise: Promise, action: () -> Any?) {
    try {
      check(enabled)
      promise.resolve(action())
    } catch (failure: UpdateRefused) {
      promise.reject(failure.reason, null, null)
    } catch (_: IOException) {
      promise.reject("network", null, null)
    } catch (failure: Exception) {
      promise.reject("storage", null, null)
    }
  }

  private fun canInstall() = runCatching {
    if (Build.VERSION.SDK_INT >= 26) manager.canRequestPackageInstalls()
    else Settings.Global.getInt(context.contentResolver, "install_non_market_apps", 0) == 1
  }.getOrDefault(false)

  private fun install(promise: Promise) {
    val installer = manager.packageInstaller
    var created: Int? = null
    try {
      check(enabled && sessionId == null)
      files.requireForeground()
      if (!canInstall()) { promise.resolve("blocked"); return }
      val archive = requireNotNull(files.candidate)
      val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
        setAppPackageName(packageName)
        setSize(archive.length())
        if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
      }
      val id = installer.createSession(params)
      created = id
      sessionId = id
      val intent = Intent(context, UpdateInstallReceiver::class.java)
      val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      val callback = PendingIntent.getBroadcast(context, id, intent, flags)
      fun finish(result: String) {
        UpdateInstallReceiver.callbacks.remove(id)
        callback.cancel()
        sessionId = null
        if (result != "success") runCatching { installer.abandonSession(id) }
        promise.resolve(result)
      }
      UpdateInstallReceiver.callbacks[id] = { status ->
        when (status.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
          PackageInstaller.STATUS_PENDING_USER_ACTION -> {
            val confirmation = status.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            val activity = appContext.currentActivity
            if (confirmation == null || activity == null) finish("failed")
            else try {
              files.requireForeground()
              activity.startActivity(confirmation)
            } catch (_: UpdatePaused) {
              finish("deferred")
            } catch (_: Exception) {
              finish("failed")
            }
          }
          PackageInstaller.STATUS_SUCCESS -> finish("success")
          PackageInstaller.STATUS_FAILURE_ABORTED -> finish("cancelled")
          PackageInstaller.STATUS_FAILURE_STORAGE -> finish("space")
          PackageInstaller.STATUS_FAILURE_BLOCKED -> finish(if (canInstall()) "failed" else "blocked")
          else -> finish("failed")
        }
      }
      installer.openSession(id).use { session ->
        session.openWrite("base.apk", 0, archive.length()).use { output ->
          archive.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              files.requireForeground()
              val read = input.read(buffer)
              if (read < 0) break
              output.write(buffer, 0, read)
            }
            session.fsync(output)
          }
        }
        files.requireForeground()
        session.commit(callback.intentSender)
      }
    } catch (failure: Exception) {
      created?.let { id ->
        UpdateInstallReceiver.callbacks.remove(id)
        runCatching { installer.abandonSession(id) }
        PendingIntent.getBroadcast(context, id, Intent(context, UpdateInstallReceiver::class.java),
          PendingIntent.FLAG_NO_CREATE or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0))?.cancel()
      }
      sessionId = null
      promise.resolve(when {
        failure is UpdatePaused -> "deferred"
        !canInstall() -> "blocked"
        else -> "failed"
      })
    }
  }
}
