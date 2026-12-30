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

## Proving an update in the lab

Use a fresh lab checkout and a lab-owned HTTPS directory trusted by the test
devices. Set `VELA_ANDROID_UPDATE_BASE` to its full URL with a trailing slash and
`VELA_LAB_DOCROOT` to the corresponding SSH destination, for example
`lab-host:/srv/www/vela-update-test/`. The server must support byte ranges.
Load the existing lab APK signing configuration (`VELA_ANDROID_*` signing
variables) and make the `lab-test-v1` Ed25519 identity available to the signing
tool. Use the same APK signing certificate for both versions.

Build an older **0.3.30** lab APK (TV code **1003030**, phone code **3030**)
and a newer **0.3.31** lab APK (TV **1003031**, phone **3031**) from the same
source. From the repository root, with Bun, the Android SDK and the native
build inputs already available:

```bash
set -e
export VELA_ANDROID_LAB_UPDATES=1 VELA_ANDROID_DISTRIBUTION=apk VELA_PLAY_BUNDLE=0
export VELA_ANDROID_UPDATE_BASE="${VELA_ANDROID_UPDATE_BASE:?Set the lab HTTPS directory URL}"
VELA_ANDROID_UPDATE_PUBLIC_KEYS=$(bun tools/release/signing.ts public lab-test-v1)
export VELA_ANDROID_UPDATE_PUBLIC_KEYS
unset EXPO_PUBLIC_VELA_SERVER EXPO_PUBLIC_VELA_USER EXPO_PUBLIC_VELA_PASSWORD EXPO_PUBLIC_VELA_MOCK
export VELA_ANDROID_ABI=armeabi-v7a,arm64-v8a,x86_64 EXPO_NO_DOTENV=1
source tools/android-env.sh
lab_work=$(mktemp -d "$HOME/.scratch/tmp/vela-android-lab.XXXXXX")
apk="$GRADLE_USER_HOME/../gradle-build/android/Vela/app/outputs/apk/release/app-release.apk"
export VELA_NATIVE_LOCK="$HOME/.bb/thread-storage/vela-orch/native.lock"

build_lab_apk() {
  perl -MFcntl=:flock -e 'open(my $f,">>",shift) or die $!; flock($f,LOCK_EX) or die $!; system @ARGV; exit($? ? 1 : 0)' \
    "$VELA_NATIVE_LOCK" tools/android-tv.sh --prebuild --no-install "$@"
}

for release in 0.3.30:3030 0.3.31:3031; do
  version=${release%:*}
  node - "$version" "${release#*:}" <<'NODE'
const fs = require('node:fs');
const path = 'apps/vela/app.json';
const [version, code] = process.argv.slice(2);
const app = JSON.parse(fs.readFileSync(path, 'utf8'));
app.expo.version = version;
app.expo.android.versionCode = Number(code);
fs.writeFileSync(path, JSON.stringify(app, null, 2) + '\n');
NODE
  mkdir -p "$lab_work/$version"
  build_lab_apk
  cp "$apk" "$lab_work/$version/Vela-$version-androidtv.apk"
  build_lab_apk --phone
  cp "$apk" "$lab_work/$version/Vela-$version-android.apk"
done

bun tools/release/sign.ts 0.3.31 --test-key \
  --android-dir="$lab_work/0.3.31" --base-url="$VELA_ANDROID_UPDATE_BASE" \
  --output-dir="$lab_work/www"
scp -r "$lab_work/www/vela-stable" "$lab_work/www/v0.3.31" "${VELA_LAB_DOCROOT:?Set the lab SSH destination}"
```

This serves `vela-stable/android.json`, its `.sig`, and both APKs under
`v0.3.31/` relative to the configured base. On a clean lab device, install the
matching **0.3.30** APK through the device lab. Open **Settings → About → Check
for updates** and install **0.3.31** through Vela. Confirm Android's approval prompt and check
the running version after relaunch. The lab signer needs only the two newer
APKs and the test signing identity. The public release tools reject lab APKs.
