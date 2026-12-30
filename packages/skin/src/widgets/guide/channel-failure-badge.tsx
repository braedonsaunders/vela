import { Text } from 'react-native';
import { guideChannelFailure, type GuideChannelFailure } from './channel-failure';
import type { GuideChannel } from '@vela/core';
import type { GuideLook } from './look';

export function ChannelFailureBadge({ look, failing }: { look: GuideLook; failing: GuideChannel['failing'] }) {
  const status = guideChannelFailure(failing, look.ui);
  if (!status) return null;
  return <Text accessibilityLabel={status.label} style={[look.font(700), {
    alignSelf: 'flex-start', maxWidth: '100%', backgroundColor: status.fill, color: status.ink,
    fontSize: 11, borderRadius: 5, paddingHorizontal: 4, includeFontPadding: false,
  }]}>{status.sign} {status.label}</Text>;
}

export function ChannelFailureSign({ status }: { status: GuideChannelFailure }) {
  const { size, inset, fill, ink, sign } = status;
  return <Text accessible={false} aria-hidden pointerEvents="none" allowFontScaling={false} style={{
    position: 'absolute', top: inset - 1, start: inset - 1, width: size, height: size,
    backgroundColor: fill, color: ink, borderColor: ink, borderWidth: 1, borderRadius: size / 2,
    textAlign: 'center', fontWeight: '800', fontSize: 9, lineHeight: size - 2, includeFontPadding: false,
  }}>{sign}</Text>;
}
