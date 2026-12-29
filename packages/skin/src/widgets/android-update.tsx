import { msg, type AndroidUpdateState } from '@vela/core';
import { View } from 'react-native';
import { Pill, Words } from './common/controls';
import { useLook } from './common/look';

export type UpdateControls = { version: string; state: AndroidUpdateState; check(): void; act(): void };

function updateCopy(state: AndroidUpdateState) {
  switch (state.phase) {
    case 'idle': return {};
    case 'checking': return { status: msg('updates.checking') };
    case 'current': return { status: msg('updates.current') };
    case 'available': return { status: msg('updates.available', { version: state.update.version }), action: msg('updates.update') };
    case 'downloading': return { status: msg('updates.downloading', { percent: state.percent }) };
    case 'paused': return { status: msg('updates.paused'), action: msg('updates.resume') };
    case 'verifying': return { status: msg('updates.verifying') };
    case 'ready': return {
      status: msg('updates.ready'),
      reason: state.reason && msg(`updates.failure.${state.reason}`),
      action: msg('updates.install'),
    };
    case 'permission': return { status: msg('updates.permission'), action: msg('updates.openSettings') };
    case 'installing': return { status: msg('updates.installing') };
    case 'failed': return { status: msg(`updates.failure.${state.reason}`), action: msg('ui.tryAgain') };
  }
}

export function AndroidUpdateRow({ update }: { update: UpdateControls }) {
  const { status, action, reason } = updateCopy(update.state);
  const { px } = useLook();
  const busy = update.state.phase === 'checking' || update.state.phase === 'downloading' || update.state.phase === 'verifying' || update.state.phase === 'installing';
  return <View testID="android-update-row" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: px(10) }}>
    <Words rows={{ color: '$ui.inkSecondary' }}>{msg('diagnostics.version', { version: update.version })}</Words>
    {status && <View style={{ flexShrink: 1 }} accessibilityLiveRegion={update.state.phase === 'downloading' ? 'none' : 'polite'}>
      <Words rows={{ color: '$ui.inkSecondary' }}>{status}</Words>
      {reason && <Words rows={{ color: '$ui.inkSecondary' }}>{reason}</Words>}
    </View>}
    <Pill documentUnits height={40} label={msg('updates.check')} disabled={busy}
      testID="check-for-updates" focusId="check-for-updates" onPress={update.check} />
    {action && <Pill documentUnits height={40} label={action} onPress={update.act}
      focusId="android-update-action" testID="android-update-action" />}
  </View>;
}

export function AndroidUpdateNotice({ version, update, dismiss }: { version: string; update(): void; dismiss(): void }) {
  const { box, px } = useLook();
  return <View testID="android-update-notice" style={[
    { alignSelf: 'center', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: px(8), margin: px(8) },
    box({ padding: '8px 12px', 'background-color': '$ui.control', 'border-radius': '16px', border: '1px solid $ui.glassEdge' }),
  ]}>
    <Words rows={{ color: '$ui.inkSecondary' }}>{msg('updates.available', { version })}</Words>
    <Pill documentUnits height={36} label={msg('updates.update')} focusId="home-update-open" onPress={update} />
    <Pill documentUnits height={36} label={msg('updates.dismiss')} focusId="home-update-dismiss" onPress={dismiss} />
  </View>;
}
