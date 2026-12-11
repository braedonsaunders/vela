package android.system

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

class ErrnoException(cause: IOException) : Exception(cause.message, cause)

object Os {
  // JVM stand-in for Android's POSIX rename syscall. The device uses android.system.Os.
  fun rename(source: String, target: String) {
    try {
      Files.move(File(source).toPath(), File(target).toPath(), StandardCopyOption.ATOMIC_MOVE)
    } catch (error: IOException) {
      throw ErrnoException(error)
    }
  }
}
