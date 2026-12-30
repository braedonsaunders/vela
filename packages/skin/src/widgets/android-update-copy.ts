import { msg, type AndroidUpdateState } from '@vela/core';

export type UpdateAction = 'updates.update' | 'updates.resume' | 'updates.install' | 'updates.openSettings' | 'ui.tryAgain';

/** What the button beside the version does. It keeps its place while its own work runs: a TV's
 * focus stands on it, and a button that left would send the focus to another setting. */
export function updateAction(state: AndroidUpdateState, shown?: UpdateAction): { action?: UpdateAction; working: boolean } {
  switch (state.phase) {
    case 'idle':
    case 'current': return { working: false };
    case 'checking': return { action: shown, working: true };
    case 'available': return { action: 'updates.update', working: false };
    case 'downloading':
    case 'verifying': return { action: 'updates.update', working: true };
    case 'paused': return { action: 'updates.resume', working: false };
    case 'ready': return { action: 'updates.install', working: false };
    case 'installing': return { action: 'updates.install', working: true };
    case 'permission': return { action: 'updates.openSettings', working: false };
    // A failed check is repeated with Check for updates, which has the focus.
    case 'failed': return { action: state.update ? 'ui.tryAgain' : undefined, working: false };
  }
}

export function updateStatus(state: AndroidUpdateState) {
  switch (state.phase) {
    case 'idle': return undefined;
    case 'checking': return msg('updates.checking');
    case 'current': return msg('updates.current');
    case 'available': return msg('updates.available', { version: state.update.version });
    case 'downloading': return msg('updates.downloading', { percent: state.percent });
    case 'paused': return msg('updates.paused');
    case 'verifying': return msg('updates.verifying');
    case 'ready': return msg('updates.ready');
    case 'permission': return msg('updates.permission');
    case 'installing': return msg('updates.installing');
    case 'failed': return msg(`updates.failure.${state.reason}`);
  }
}
