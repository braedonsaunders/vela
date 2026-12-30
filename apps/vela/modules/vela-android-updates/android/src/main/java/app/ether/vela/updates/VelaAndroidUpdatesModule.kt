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
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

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
  private lateinit var updateBase: AndroidUpdateBase
  private val files by lazy { UpdateFiles(context.applicationContext, updateBase) }
  private var keys = emptyList<String>()
  private var enabled = false
  private data class InstallAttempt(val request: Int, val sessionId: Int, val finish: (String) -> Unit)

  @Volatile private var installing: InstallAttempt? = null
  @Volatile private var idle = false

  override fun definition() = ModuleDefinition {
    Name("VelaAndroidUpdates")

    Function("capability") {
      val installed = manager.getPackageInfo(packageName, PackageManager.GET_PERMISSIONS or signingFlags)
      val installer = if (Build.VERSION.SDK_INT >= 30) manager.getInstallSourceInfo(packageName).installingPackageName
        else manager.getInstallerPackageName(packageName)
      val metadata = manager.getApplicationInfo(packageName, PackageManager.GET_META_DATA).metaData
      keys = metadata?.getString(UPDATE_KEY_METADATA)?.takeIf { it.startsWith("ed25519:") }?.removePrefix("ed25519:")?.split(',').orEmpty()
      val base = AndroidUpdateBase.parse(metadata?.getString(UPDATE_BASE_METADATA))
      enabled = base != null && installer != "com.android.vending" && keys.isNotEmpty() &&
        installed.requestedPermissions.orEmpty().contains(INSTALL_PERMISSION)
      if (enabled && base != null) {
        updateBase = base
        files.cleanupInstalled(installed.code())
        installed.identity() + ("updateBase" to base.href)
      } else null
    }

    OnActivityEntersForeground { if (enabled) files.foreground(true) }
    OnActivityEntersBackground { if (enabled) files.foreground(false) }
    OnDestroy {
      if (enabled) files.foreground(false)
      installing?.finish?.invoke("deferred")
    }

    AsyncFunction("manifest") { cached: Boolean, promise: Promise -> perform(promise) { files.manifest(keys, cached) } }
    AsyncFunction("rememberManifest") { files.rememberManifest() }
    AsyncFunction("cachedApk") { versionCode: Int, bytes: Double, sha256: String, promise: Promise ->
      perform(promise) { files.cachedApk(versionCode, bytes.toLong(), sha256) }
    }
    AsyncFunction("download") { versionCode: Int, url: String, bytes: Double, sha256: String, promise: Promise ->
      perform(promise) { files.download(versionCode, url, bytes.toLong(), sha256) }
    }
    Function("progress") { files.progress }
    AsyncFunction("inspect") { legacy: Boolean, promise: Promise ->
      perform(promise) {
        val flags = if (legacy) PackageManager.GET_SIGNATURES else signingFlags
        files.candidate?.let { manager.getPackageArchiveInfo(it.path, flags)?.identity(legacy) }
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
    Function("setIdle") { value: Boolean -> idle = value }
    AsyncFunction("install") { request: Int, automatic: Boolean, promise: Promise ->
      install(request, automatic, promise)
    }
    AsyncFunction("abandonInstall") { request: Int ->
      val attempt = installing?.takeIf { it.request == request }
      if (attempt == null) "ended"
      else {
        val installer = manager.packageInstaller
        // Android may ignore abandonment once installation is underway. Keep the callback until
        // the platform confirms the session is gone, so a slow install cannot invite a second one.
        runCatching { installer.abandonSession(attempt.sessionId) }
        if (installer.getSessionInfo(attempt.sessionId) != null) "installing"
        else {
          attempt.finish("deferred")
          "ended"
        }
      }
    }.runOnQueue(Queues.MAIN)
  }

  private fun perform(promise: Promise, action: () -> Any?) {
    try {
      check(enabled)
      promise.resolve(action())
    } catch (failure: UpdateRefused) {
      promise.reject(failure.reason, null, null)
    } catch (_: UpdatePaused) {
      promise.reject("paused", null, null)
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

  private fun install(request: Int, automatic: Boolean, promise: Promise) {
    val installer = manager.packageInstaller
    var created: Int? = null
    var finishAttempt: ((String) -> Unit)? = null
    try {
      check(enabled && installing == null)
      files.requireForeground()
      if (automatic && !idle) { promise.resolve("deferred"); return }
      if (!canInstall()) { promise.resolve("blocked"); return }
      val archive = files.candidate
      if (archive == null || !archive.isFile) { promise.resolve("missing"); return }
      val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
        setAppPackageName(packageName)
        setSize(archive.length())
        if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
      }
      val id = installer.createSession(params)
      created = id
      val intent = Intent(context, UpdateInstallReceiver::class.java)
      val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      val callback = PendingIntent.getBroadcast(context, id, intent, flags)
      val finished = AtomicBoolean()
      fun finish(result: String) {
        if (!finished.compareAndSet(false, true)) return
        UpdateInstallReceiver.callbacks.remove(id)
        callback.cancel()
        if (result != "success") runCatching { installer.abandonSession(id) }
        installing = null
        promise.resolve(result)
      }
      finishAttempt = ::finish
      installing = InstallAttempt(request, id, ::finish)
      UpdateInstallReceiver.callbacks[id] = callback@{ status ->
        if (finished.get()) return@callback
        when (status.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
          PackageInstaller.STATUS_PENDING_USER_ACTION -> {
            val confirmation = status.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            val activity = appContext.currentActivity
            if (confirmation == null || activity == null) finish("failed")
            else try {
              files.requireForeground()
              if (automatic && !idle) finish("deferred")
              else activity.startActivity(confirmation)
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
              if (finished.get()) throw UpdatePaused()
              val read = input.read(buffer)
              if (read < 0) break
              output.write(buffer, 0, read)
            }
            session.fsync(output)
          }
        }
        files.requireForeground()
        if (finished.get() || (automatic && !idle)) throw UpdatePaused()
        session.commit(callback.intentSender)
      }
    } catch (failure: Exception) {
      val result = when {
        failure is UpdatePaused -> "deferred"
        !canInstall() -> "blocked"
        else -> "failed"
      }
      if (finishAttempt != null) finishAttempt(result)
      else {
        created?.let { runCatching { installer.abandonSession(it) } }
        promise.resolve(result)
      }
    }
  }
}
