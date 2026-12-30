import { GUIDE_COMPACT_PILL_SIZE, guideChannelFailure } from './channel-failure';
import type { GuideChannel } from '@vela/core';
import type { GuideLook } from './look';
import { GuidePill } from './parts';

export function ChannelFailureBadge({ look, failing, size = GUIDE_COMPACT_PILL_SIZE }: {
  look: GuideLook; failing: GuideChannel['failing']; size?: number;
}) {
  const status = guideChannelFailure(failing, look.channelFailures);
  if (!status) return null;
  return <GuidePill look={look} size={size} fill={status.fill} ink={status.ink} label={status.label}>{status.text}</GuidePill>;
}
