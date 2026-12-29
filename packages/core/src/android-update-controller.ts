import {
  selectAndroidUpdate, showUpdateNotice, updateCheckDue, verifyUpdateBytes, verifyUpdatePackage, UpdateError,
  type AndroidInstall, type AndroidUpdate, type UpdateFailure,
} from './android-update';

type SignedManifest = { text: string; signatureValid: boolean };
type Transfer = { bytes: number; sha256: string } | 'paused';
export interface AndroidUpdateHost {
  manifest(): Promise<SignedManifest>;
  cachedManifest?(): Promise<SignedManifest | null>;
  download(update: AndroidUpdate): Promise<Transfer>;
  progress(): number;
  inspect(): Promise<AndroidInstall | null>;
  discard(): Promise<void>;
  canInstall(): boolean;
  openInstallSettings(): void;
  install(): Promise<'deferred' | 'blocked' | 'cancelled' | 'failed' | 'space' | 'success'>;
}
export type AndroidUpdateState =
  | { phase: 'idle' | 'checking' | 'current' }
  | { phase: 'available' | 'paused' | 'ready' | 'permission' | 'installing'; update: AndroidUpdate }
  | { phase: 'downloading'; update: AndroidUpdate; percent: number }
  | { phase: 'failed'; reason: UpdateFailure; retry: 'check' | 'download' | 'install'; update?: AndroidUpdate };

export class AndroidUpdater {
  private state: AndroidUpdateState = { phase: 'idle' };
  private active = false;
  private foregroundGeneration = 0;
  private busy = false;
  private resumePermission = false;
  private restored = false;
  private listeners = new Set<() => void>();

  constructor(readonly installed: AndroidInstall, private host: AndroidUpdateHost,
    private preferences: { get(key: string): string | null | undefined; set(key: string, value: string): void },
    private now = Date.now) {}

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
  private seen = '';

  markNotice(version: string, homeIdle: boolean) {
    const seen = this.seen || this.read('android-update.seen');
    if (!showUpdateNotice(version, seen, homeIdle)) return false;
    this.seen = [seen, version].filter(Boolean).join(',');
    this.write('android-update.seen', this.seen);
    return true;
  }

  foreground(active: boolean) {
    if (active && !this.active) this.foregroundGeneration++;
    this.active = active;
    if (!active || this.busy) return;
    const state = this.state;
    if (state.phase === 'permission' && this.resumePermission) {
      this.resumePermission = false;
      this.write('android-update.pending-permission', '');
      if (this.host.canInstall()) void this.install(state.update);
      return;
    }
    if (state.phase === 'paused') { void this.download(state.update); return; }
    if (state.phase === 'ready' || state.phase === 'permission') return;
    if (!this.restored && state.phase === 'idle' && this.host.cachedManifest
      && (!this.checkDue() || this.read('android-update.pending-permission'))) {
      this.restored = true;
      void this.restore();
    } else void this.check(false);
  }

  private checkDue() {
    return updateCheckDue(this.lastCheck || Number(this.read('android-update.checked')), this.now());
  }

  private async restore() {
    this.busy = true;
    let resume: AndroidUpdate | undefined;
    try {
      const cached = await this.host.cachedManifest?.();
      if (!this.active) { this.restored = false; return; }
      const pending = this.read('android-update.pending-permission');
      this.write('android-update.pending-permission', '');
      if (cached) {
        const update = selectAndroidUpdate(cached.text, cached.signatureValid, this.installed, this.now());
        this.set(update ? { phase: 'available', update } : { phase: 'current' });
        if (update && pending === update.sha256) resume = update;
      }
    } catch {
      // Expired or unreadable cached metadata is never used. The normal check runs when due.
    } finally { this.busy = false; }
    if (resume) await this.download(resume);
    else void this.check(false);
  }

  async check(manual = true) {
    if (!this.active || this.busy) return;
    if (!manual && (this.state.phase === 'permission' || this.state.phase === 'ready' || this.state.phase === 'paused'
      || !this.checkDue())) return;
    this.busy = true;
    this.lastCheck = this.now();
    this.write('android-update.checked', String(this.lastCheck));
    this.set({ phase: 'checking' });
    try {
      const { text, signatureValid } = await this.host.manifest();
      const update = selectAndroidUpdate(text, signatureValid, this.installed, this.now());
      if (!update) await this.host.discard();
      this.set(update ? { phase: 'available', update } : { phase: 'current' });
    } catch (error) {
      const reason = error instanceof UpdateError ? error.reason : 'network';
      if (reason !== 'network') await this.host.discard().catch(() => {});
      this.set({ phase: 'failed', reason, retry: 'check' });
    } finally { this.busy = false; }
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

  private async download(update: AndroidUpdate) {
    this.busy = true;
    const foregroundGeneration = this.foregroundGeneration;
    this.set({ phase: 'downloading', update, percent: 0 });
    let ready = false;
    let paused = false;
    try {
      this.assertFresh(update);
      const transfer = await this.host.download(update);
      if (transfer === 'paused') {
        paused = true;
        this.set({ phase: 'paused', update });
      } else {
        verifyUpdateBytes(update, transfer);
        verifyUpdatePackage(update, this.installed, await this.host.inspect());
        ready = true;
        this.set({ phase: 'ready', update });
      }
    } catch (error) {
      const reason = error instanceof UpdateError ? error.reason : 'network';
      if (reason !== 'network') await this.host.discard().catch(() => {});
      this.set({ phase: 'failed', reason, retry: reason === 'expired' ? 'check' : 'download', update });
    } finally { this.busy = false; }
    if (ready && this.active) await this.install(update);
    if (paused && this.active && this.foregroundGeneration !== foregroundGeneration) void this.download(update);
  }

  private async install(update: AndroidUpdate) {
    if (!this.active || this.busy) return;
    this.busy = true;
    try {
      this.assertFresh(update);
      if (!this.host.canInstall()) { this.set({ phase: 'permission', update }); return; }
      this.set({ phase: 'installing', update });
      const result = await this.host.install();
      if (result === 'blocked') this.set({ phase: 'permission', update });
      else if (result === 'deferred') this.set({ phase: 'ready', update });
      else if (result !== 'success') throw new UpdateError(result === 'failed' ? 'install' : result);
      // On success Android replaces this process, and the next launch clears the cached APK.
    } catch (error) {
      const reason = error instanceof UpdateError ? error.reason : 'install';
      const retry = reason === 'expired' ? 'check' : 'download';
      await this.host.discard().catch(() => {});
      this.set({ phase: 'failed', reason, retry, update });
    } finally { this.busy = false; }
  }
}
