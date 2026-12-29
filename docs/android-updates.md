# Android updates outside Google Play

Sideloaded Vela APKs can check for updates in **Settings → About**. Vela checks
once a day while open, or when you select **Check for updates**. On Home it can
announce each new version once, when playback and offline downloads are idle.
Select **Update** and then accept Android's installation prompt. If Android asks
you to allow this source, open system settings from Vela, grant permission and
return. Android 7.1 uses the general security page.

Vela verifies the Ed25519 signature on GitHub's stable Android manifest and
checks its expiry and version code before downloading. The installed version
code selects the APK: codes from 1,000,000 use the TV build. The update URL must
name the versioned APK in the Vela repository. Vela checks free space, resumes a
partial download by byte range, and verifies size, SHA-256, package name,
version and the current APK signing certificate before asking Android's
PackageInstaller to install. The next launch removes the installed APK from
Vela's cache.

- [Latest Android TV APK](https://github.com/braedonsaunders/vela/releases/download/vela-stable/Vela-androidtv.apk)
- [Latest Android phone and tablet APK](https://github.com/braedonsaunders/vela/releases/download/vela-stable/Vela-android.apk)

For a release, configure `VELA_ANDROID_UPDATE_PUBLIC_KEYS` with the raw,
base64-encoded public pin for the production Ed25519 signing identity. During
rotation, ship both pins before switching the signature. Build with
`tools/android-release.sh` for TV and `tools/android-release.sh --phone` for
phone. The verifier supports Android 7.1 through EdDSA-Java 0.3.0
(CC0 1.0, 63,292-byte JAR). The release host needs SDK `apkanalyzer` plus `bundletool` (or
`BUNDLETOOL_JAR`). The artifact check requires the APK permission and rejects
it in every AAB module. Play installs hide the updater and Play bundles omit
the install permission.

Pass both universal APKs to `tools/release/sign.ts VERSION --android-dir=DIR`
with the normal web release inputs. The tool derives the Android version
codes and minimum SDK from the APKs, checks their public pins and signs `android.json` with the same
identity as the web descriptor. `publish.ts` verifies the signed Android
files and uploads the aliases and Android channel after the versioned APKs.
The existing web channel keeps its own descriptor.
