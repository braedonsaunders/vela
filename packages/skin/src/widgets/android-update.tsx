import { msg, type AndroidUpdateState } from '@vela/core';
import { useState } from 'react';
import { View } from 'react-native';
import { updateAction, updateStatus, type UpdateAction } from './android-update-copy';
import { Pill, Words } from './common/controls';
import { useLook } from './common/look';

export type UpdateControls = { version: string; state: AndroidUpdateState; check(): void; act(): void };

export function AndroidUpdateRow({ update: { version, state, check, act }, preferFocus = false }: { update: UpdateControls; preferFocus?: boolean }) {
  const { px } = useLook();
  const [shown, setShown] = useState<UpdateAction>();
  const { action, working } = updateAction(state, shown);
  if (action !== shown) setShown(action);
  const status = updateStatus(state);
  const reason = state.phase === 'ready' && state.reason ? msg(`updates.failure.${state.reason}`) : undefined;
  const checking = state.phase === 'checking';
  return <View testID="android-update-row" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: px(10) }}>
    <Words rows={{ color: '$ui.inkSecondary' }}>{msg('diagnostics.version', { version })}</Words>
    {status && <View style={{ flexShrink: 1 }} accessibilityLiveRegion={state.phase === 'downloading' ? 'none' : 'polite'}>
      <Words rows={{ color: '$ui.inkSecondary' }}>{status}</Words>
      {reason && <Words rows={{ color: '$ui.inkSecondary' }}>{reason}</Words>}
    </View>}
    <Pill documentUnits height={40} label={msg('updates.check')} busy={checking} disabled={working && !checking}
      testID="check-for-updates" focusId="check-for-updates" onPress={check} />
    {action && <Pill documentUnits height={40} label={msg(action)} busy={working && !checking} onPress={act}
      preferFocus={preferFocus}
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
