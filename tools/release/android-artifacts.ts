import { basename } from 'node:path';
import { command } from './signing';

const installPermission = 'android.permission.REQUEST_INSTALL_PACKAGES';

function namedElements(xml: string, name: string) {
  return [...xml.matchAll(new RegExp(`<${name}(?=[\\s/>])[^>]*>`, 'g'))].map(match => match[0]);
}

function attribute(tag: string, name: string) {
  return tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`))?.[2];
}

export function assertInstallPermission(xml: string, kind: 'apk' | 'aab') {
  if (!namedElements(xml, 'manifest').length) throw new Error('Could not read Android artifact manifest');
  const present = namedElements(xml, 'uses-permission(?:-sdk-[a-z0-9]+)?')
    .some(tag => attribute(tag, 'android:name') === installPermission);
  if (kind === 'aab' && present) throw new Error('AAB contains REQUEST_INSTALL_PACKAGES');
  if (kind === 'apk' && !present) throw new Error('APK lacks REQUEST_INSTALL_PACKAGES');
}

export async function apkManifest(file: string) {
  return command([process.env.APKANALYZER ?? 'apkanalyzer', 'manifest', 'print', file], true);
}

export function apkReleaseInfo(xml: string, signingPin?: string) {
  assertInstallPermission(xml, 'apk');
  const manifest = namedElements(xml, 'manifest')[0]!;
  const sdk = namedElements(xml, 'uses-sdk')[0] ?? '';
  const versionCode = Number(attribute(manifest, 'android:versionCode'));
  const version = attribute(manifest, 'android:versionName');
  const minSdk = Number(attribute(sdk, 'android:minSdkVersion'));
  const packageName = attribute(manifest, 'package');
  if (!version || !Number.isSafeInteger(versionCode) || versionCode <= 0 || !Number.isSafeInteger(minSdk) || minSdk < 25
    || packageName !== 'app.ether.vela') throw new Error('Invalid Vela APK manifest');
  if (signingPin) {
    const pins = namedElements(xml, 'meta-data').find(tag => attribute(tag, 'android:name') === 'app.ether.vela.UPDATE_PUBLIC_KEYS');
    const value = pins && attribute(pins, 'android:value');
    if (!value?.startsWith('ed25519:') || !value.slice('ed25519:'.length).split(',').includes(signingPin)) {
      throw new Error('APK does not trust the Android release signing identity');
    }
  }
  return { version, versionCode, minSdk };
}

export async function checkAndroidArtifact(file: string) {
  if (file.endsWith('.apk')) return assertInstallPermission(await apkManifest(file), 'apk');
  if (!file.endsWith('.aab')) throw new Error('Expected an .apk or .aab');
  const entries = (await command(['unzip', '-Z1', file], true)).split('\n');
  const modules = entries.flatMap(entry => {
    const match = entry.match(/^([a-zA-Z0-9_.-]+)\/manifest\/AndroidManifest\.xml$/);
    return match ? [match[1]!] : [];
  });
  if (!modules.includes('base')) throw new Error('AAB is missing its base manifest');
  const bundletool = process.env.BUNDLETOOL_JAR ? ['java', '-jar', process.env.BUNDLETOOL_JAR] : ['bundletool'];
  for (const module of modules) {
    const xml = await command([...bundletool, 'dump', 'manifest', `--bundle=${file}`, `--module=${module}`], true);
    assertInstallPermission(xml, 'aab');
  }
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (!files.length) throw new Error('Usage: bun tools/release/android-artifacts.ts <artifact.apk|artifact.aab> ...');
  for (const file of files) {
    await checkAndroidArtifact(file);
    console.log(`Checked Android install permission in ${basename(file)}`);
  }
}
