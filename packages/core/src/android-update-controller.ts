import {
  selectAndroidUpdate, showUpdateNotice, updateCheckDue, verifyUpdateBytes, verifyUpdatePackage, UpdateError,
  type AndroidInstall, type AndroidUpdate, type UpdateFailure,
} from './android-update';

type SignedManifest = { text: string; signatureValid: boolean };
type Transfer = { bytes: number; sha256: string } | 'paused';
type InstallResult = 'deferred' | 'blocked' | 'cancelled' | 'failed' | 'missing' | 'space' | 'success';
const automaticRetryDelay = 60 * 60 * 1000;
/** Opening About asks at once, but not again each time it is opened. */
export const aboutCheckInterval = 10 * 60 * 1000;
export const androidInstallReturnTimeout = 4_000;
const scheduleTimeout = (run: () => void, delay: number) => {
  const timer = setTimeout(run, delay);
  return () => clearTimeout(timer);
};
const refusedFile = new Set<UpdateFailure>(['size', 'hash', 'package', 'certificate', 'version']);
export interface AndroidUpdateHost {
  updateBase?: string;
  /** Null means the release channel has no published manifest. */
  manifest(): Promise<SignedManifest | null>;
  rememberManifest?(): Promise<void>;
  cachedManifest?(): Promise<SignedManifest | null>;
  cachedApk?(update: AndroidUpdate): Promise<Transfer | null>;
  download(update: AndroidUpdate): Promise<Transfer>;
  progress(): number;
  inspect(legacy: boolean): Promise<AndroidInstall | null>;
  discard(): Promise<void>;
  canInstall(): boolean;
  openInstallSettings(): void;
  setIdle?(idle: boolean): void;
  install(attempt: number, automatic: boolean): Promise<InstallResult>;
  abandonInstall?(attempt: number): Promise<'installing' | 'ended'>;
}
export type AndroidUpdateState =
  | { phase: 'idle' | 'checking' | 'current' }
  | { phase: 'available' | 'paused' | 'verifying' | 'permission' | 'installing'; update: AndroidUpdate }
  | { phase: 'ready'; update: AndroidUpdate; reason?: UpdateFailure }
  | { phase: 'downloading'; update: AndroidUpdate; percent: number }
  | { phase: 'failed'; reason: UpdateFailure; retry: 'check' | 'download' | 'install'; update?: AndroidUpdate };

export class AndroidUpdater {
  private state: AndroidUpdateState = { phase: 'idle' };
  private active = false;
  private foregroundGeneration = 0;
  private busy = false;
  private resumePermission = false;
  private restored = false;
  private aboutOpen = false;
  private aboutCheck = false;
  private aboutChecked = 0;
  private cachedProbe = '';
  private retryAfter = 0;
  private lastIdle?: boolean;
  private nextInstall = 0;
  private installing?: {
    id: number; away: boolean; probing: boolean; cancelTimer?: () => void; resolve(): void;
  };
  private listeners = new Set<() => void>();

  constructor(readonly installed: AndroidInstall, private host: AndroidUpdateHost,
    private preferences: { get(key: string): string | null | undefined; set(key: string, value: string): void },
    private now = Date.now,
    private isIdle = () => true,
    private schedule = scheduleTimeout) {}

  activityChanged = () => {
    const idle = this.isIdle();
    if (idle === this.lastIdle) return;
    this.lastIdle = idle;
    this.host.setIdle?.(idle);
  };

  setAboutOpen(open: boolean) {
    this.aboutOpen = open;
    const last = Math.max(this.aboutChecked, this.lastCheck || Number(this.read('android-update.checked')) || 0);
    this.aboutCheck = open && Math.abs(this.now() - last) >= aboutCheckInterval;
    if (this.aboutCheck) void this.check(false);
    if (open) this.probeCachedApk();
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(state: AndroidUpdateState) {
    this.state = state;
    this.listeners.forEach(listener => listener());
  }
  private read(key: string) {
    try { return this.preferences.get(key) ?? ''; } catch { return ''; }
  }
  private write(key: string, value: string) {
    try { this.preferences.set(key, value); } catch { /* Keep the in-process state usable. */ }
  }
  private lastCheck = 0;
  private dismissed = '';

  /** Home offers a version until the viewer dismisses it, however often the page is left. */
  noticeDue(version: string) {
    return showUpdateNotice(version, this.dismissed || this.read('android-update.dismissed'));
  }

  dismissNotice(version: string) {
    if (!this.noticeDue(version)) return;
    this.dismissed = [this.dismissed || this.read('android-update.dismissed'), version].filter(Boolean).join(',');
    this.write('android-update.dismissed', this.dismissed);
  }

  foreground(active: boolean) {
    if (active && !this.active) this.foregroundGeneration++;
    this.active = active;
    this.watchInstallReturn(active);
    if (!active || this.busy) return;
    const state = this.state;
    if (state.phase === 'permission' && this.resumePermission) {
      this.resumePermission = false;
      this.write('android-update.pending-permission', '');
      if (this.host.canInstall()) {
        if (this.isIdle()) void this.install(state.update, true);
        else this.set({ phase: 'ready', update: state.update });
      }
      return;
    }
    if (state.phase === 'paused') { void this.download(state.update); return; }
    if (state.phase === 'ready' || state.phase === 'permission') return;
    if (!this.restored && state.phase === 'idle' && this.host.cachedManifest) {
      this.restored = true;
      void this.restore();
    } else {
      this.probeCachedApk();
      void this.check(false);
    }
  }

  private checkDue() {
    return updateCheckDue(this.lastCheck || Number(this.read('android-update.checked')), this.now())
      && this.now() >= (this.retryAfter || Number(this.read('android-update.retry-after')) || 0);
  }

  private async restore() {
    this.busy = true;
    try {
      const cached = await this.host.cachedManifest?.();
      if (!this.active) { this.restored = false; return; }
      if (cached) {
        const update = selectAndroidUpdate(cached.text, cached.signatureValid, this.installed, this.now(), this.host.updateBase);
        this.set(update ? { phase: 'available', update } : { phase: 'current' });
      }
    } catch {
      // The normal check runs when due if cached metadata cannot be used.
    } finally { this.busy = false; }
    this.probeCachedApk();
    await this.check(false);
  }

  async check(manual = true) {
    if (!this.active || this.busy) return;
    const before = this.state;
    if (!manual && (before.phase === 'permission' || before.phase === 'ready' || before.phase === 'paused'
      || !(this.aboutCheck || this.checkDue()))) return;
    // About shows that it asks. Without an answer it goes back to what it showed, with no error.
    const about = !manual && this.aboutCheck;
    if (about) this.aboutChecked = this.now();
    this.aboutCheck = false;
    this.busy = true;
    if (manual || about) this.set({ phase: 'checking' });
    try {
      const manifest = await this.host.manifest();
      const update = manifest
        ? selectAndroidUpdate(manifest.text, manifest.signatureValid, this.installed, this.now(), this.host.updateBase)
        : null;
      if (manifest && this.host.rememberManifest) await this.host.rememberManifest().catch(() => {});
      this.lastCheck = this.now();
      this.retryAfter = 0;
      this.write('android-update.checked', String(this.lastCheck));
      this.write('android-update.retry-after', '');
      const sameApk = update && 'update' in before && before.update?.sha256 === update.sha256 &&
        before.update.versionCode === update.versionCode;
      if (update && sameApk && (before.phase === 'ready' || before.phase === 'permission')) {
        this.set({ ...before, update });
      } else this.set(update ? { phase: 'available', update } : { phase: 'current' });
    } catch (error) {
      if (manual) {
        if (before.phase === 'ready' || before.phase === 'permission') this.cachedProbe = '';
        const reason = error instanceof UpdateError ? error.reason : 'manifest';
        this.set({ phase: 'failed', reason, retry: 'check' });
      } else if (about) {
        this.set(before);
      } else {
        this.retryAfter = this.now() + automaticRetryDelay;
        this.write('android-update.retry-after', String(this.retryAfter));
      }
    } finally { this.busy = false; }
    this.probeCachedApk();
  }

  private probeCachedApk() {
    const { state } = this;
    if (this.aboutOpen && this.active && !this.busy && this.host.cachedApk
      && state.phase === 'available' && state.update.sha256 !== this.cachedProbe) {
      void this.prepare(state.update, false);
    }
  }

  progress = () => {
    if (this.state.phase !== 'downloading') return;
    const percent = Math.max(0, Math.min(100, this.host.progress()));
    if (percent !== this.state.percent) this.set({ ...this.state, percent });
  };

  act = () => {
    if (!this.active || this.busy) return;
    const state = this.state;
    switch (state.phase) {
      case 'available':
      case 'paused': return void this.download(state.update);
      case 'ready': return void this.install(state.update);
      case 'permission':
        if (this.host.canInstall()) return void this.install(state.update);
        try {
          this.resumePermission = true;
          this.write('android-update.pending-permission', state.update.sha256);
          this.host.openInstallSettings();
        } catch {
          this.resumePermission = false;
          this.write('android-update.pending-permission', '');
          this.set({ phase: 'failed', reason: 'settings', retry: 'install', update: state.update });
        }
        return;
      case 'failed':
        if (state.update && state.retry === 'download') return void this.download(state.update);
        if (state.update && state.retry === 'install') return void this.install(state.update);
        return void this.check();
      default: return void this.check();
    }
  };

  private assertFresh(update: AndroidUpdate) {
    if (Date.parse(update.expiresAt) <= this.now()) throw new UpdateError('expired');
  }

  private download(update: AndroidUpdate) {
    return this.prepare(update, true);
  }

  private async prepare(update: AndroidUpdate, requested: boolean) {
    this.busy = true;
    const foregroundGeneration = this.foregroundGeneration;
    let ready = false;
    let paused = false;
    let automatic = requested;
    try {
      this.assertFresh(update);
      let transfer: Transfer | null = null;
      if (this.host.cachedApk && this.cachedProbe !== update.sha256) {
        this.set({ phase: 'verifying', update });
        transfer = await this.host.cachedApk(update);
        if (transfer !== 'paused') this.cachedProbe = update.sha256;
      }
      if (requested && !transfer) {
        this.set({ phase: 'downloading', update, percent: 0 });
        transfer = await this.host.download(update);
      }
      if (transfer === 'paused') {
        paused = requested;
        this.set({ phase: requested ? 'paused' : 'available', update });
      } else if (!transfer) {
        this.set({ phase: 'available', update });
      } else {
        verifyUpdateBytes(update, transfer);
        let candidate = await this.host.inspect(false);
        if (this.installed.sdk >= 28 && candidate && !candidate.certificates.length) {
          candidate = await this.host.inspect(true) ?? candidate;
        }
        verifyUpdatePackage(update, this.installed, candidate);
        automatic ||= this.read('android-update.pending-permission') === update.sha256;
        ready = true;
        this.set({ phase: 'ready', update });
      }
      if (transfer !== 'paused') this.write('android-update.pending-permission', '');
    } catch (error) {
      const reason = error instanceof UpdateError ? error.reason : 'network';
      if (refusedFile.has(reason)) await this.host.discard().catch(() => {});
      this.write('android-update.pending-permission', '');
      this.set({ phase: 'failed', reason, retry: reason === 'expired' ? 'check' : 'download', update });
    } finally { this.busy = false; }
    if (ready && automatic && this.active && this.isIdle()) await this.install(update, true);
    if (this.active && this.foregroundGeneration !== foregroundGeneration) {
      if (paused) void this.download(update);
      else this.probeCachedApk();
    }
  }

  private watchInstallReturn(active: boolean) {
    const attempt = this.installing;
    if (!attempt) return;
    if (!active) {
      attempt.away = true;
      attempt.cancelTimer?.();
      attempt.cancelTimer = undefined;
    } else if (attempt.away && !attempt.probing && !attempt.cancelTimer) {
      attempt.cancelTimer = this.schedule(() => {
        attempt.cancelTimer = undefined;
        if (this.installing !== attempt || !this.active) return;
        attempt.probing = true;
        void this.probeInstallReturn(attempt);
      }, androidInstallReturnTimeout);
    }
  }

  private async probeInstallReturn(attempt: NonNullable<AndroidUpdater['installing']>) {
    let status: 'installing' | 'ended' = 'installing';
    try {
      status = await (this.host.abandonInstall?.(attempt.id) ?? 'ended');
    } catch {
      // If Android cannot report the session state, keep waiting for its callback.
    }
    if (this.installing !== attempt) return;
    attempt.probing = false;
    if (status === 'ended') attempt.resolve();
    else if (this.active) this.watchInstallReturn(true);
  }

  private async install(update: AndroidUpdate, automatic = false) {
    if (!this.active || this.busy || (automatic && !this.isIdle())) return;
    this.busy = true;
    try {
      this.assertFresh(update);
      if (!this.host.canInstall()) { this.set({ phase: 'permission', update }); return; }
      this.set({ phase: 'installing', update });
      let resolve!: () => void;
      const ended = new Promise<'deferred'>(done => { resolve = () => done('deferred'); });
      const attempt = this.installing = { id: ++this.nextInstall, away: false, probing: false, resolve };
      this.activityChanged();
      const result = await Promise.race([this.host.install(attempt.id, automatic), ended]);
      if (result === 'deferred') this.set({ phase: 'ready', update });
      else if (result === 'blocked') this.set({ phase: 'permission', update });
      else if (result === 'missing') {
        this.cachedProbe = '';
        this.set({ phase: 'failed', reason: 'storage', retry: 'download', update });
      } else if (result !== 'success') this.set({ phase: 'ready', update, reason: result === 'failed' ? 'install' : result });
      // On success Android replaces this process, and the next launch clears the cached APK.
    } catch (error) {
      const reason = error instanceof UpdateError ? error.reason : 'install';
      if (reason === 'expired') this.set({ phase: 'failed', reason, retry: 'check', update });
      else this.set({ phase: 'ready', update, reason });
    } finally {
      this.installing?.cancelTimer?.();
      this.installing = undefined;
      this.busy = false;
    }
  }
}
