import { requireOptionalNativeModule } from 'expo-modules-core';
import { AndroidUpdater, UpdateError, type AndroidInstall, type AndroidUpdateHost, type UpdateFailure } from '@vela/core';
import { preferences } from './preferences';

type NativeUpdates = Omit<AndroidUpdateHost, 'download' | 'manifest' | 'cachedManifest' | 'cachedApk' | 'abandonInstall' | 'setIdle' | 'rememberManifest'> & {
  capability(): (AndroidInstall & { updateBase: string }) | null;
  manifest(cached: boolean): Promise<Awaited<ReturnType<AndroidUpdateHost['manifest']>> | null>;
  cachedApk(versionCode: number, bytes: number, sha256: string): ReturnType<NonNullable<AndroidUpdateHost['cachedApk']>>;
  abandonInstall(attempt: number): Promise<'installing' | 'ended'>;
  setIdle(idle: boolean): void;
  rememberManifest(): Promise<void>;
  download(versionCode: number, url: string, bytes: number, sha256: string): ReturnType<AndroidUpdateHost['download']>;
};
const nativeFailures = new Set(['manifest', 'network', 'space', 'size', 'storage', 'url']);

async function nativeResult<T>(request: Promise<T>): Promise<T> {
  try { return await request; }
  catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code && nativeFailures.has(code)) throw new UpdateError(code as UpdateFailure);
    throw error;
  }
}

export function androidUpdater(isIdle: () => boolean) {
  const native = requireOptionalNativeModule<NativeUpdates>('VelaAndroidUpdates');
  if (!native) return undefined;
  let installed: ReturnType<NativeUpdates['capability']>;
  try { installed = native.capability(); }
  catch { return undefined; }
  if (!installed) return undefined;
  return new AndroidUpdater(installed, {
    updateBase: installed.updateBase,
    manifest: async () => {
      const signed = await nativeResult(native.manifest(false));
      if (!signed) throw new UpdateError('manifest');
      return signed;
    },
    rememberManifest: () => native.rememberManifest(),
    cachedManifest: () => nativeResult(native.manifest(true)),
    cachedApk: update => nativeResult(native.cachedApk(update.versionCode, update.bytes, update.sha256)),
    download: update => nativeResult(native.download(update.versionCode, update.url, update.bytes, update.sha256)),
    progress: () => native.progress(),
    inspect: async legacy => {
      try { return await native.inspect(legacy); }
      catch { throw new UpdateError('package'); }
    },
    discard: () => native.discard(),
    canInstall: () => native.canInstall(),
    openInstallSettings: () => native.openInstallSettings(),
    setIdle: value => native.setIdle(value),
    install: (attempt, automatic) => native.install(attempt, automatic),
    abandonInstall: attempt => native.abandonInstall(attempt),
  }, preferences, Date.now, isIdle);
}
