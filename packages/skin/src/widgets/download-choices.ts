import { msg, type DownloadOptions } from '@vela/core';
import { resolutionClass } from './player/bar-facts';
import { rate } from './player/performance';

type DownloadQuality = DownloadOptions['options'][number];

function label(option: DownloadQuality): string {
  if (option.mode === 'original') return msg('data.original');
  return [
    resolutionClass({ width: option.width ?? 0, height: option.height ?? 0 }) || 'Converted',
    option.dynamicRange && option.dynamicRange !== 'sdr' ? 'HDR' : '',
    rate(option.videoBitrate),
  ].filter(Boolean).join(' · ');
}

/** The download qualities as the viewer picks them. The server offers each size once per codec this
 * device plays, with the most widely played one first. Nobody chooses a codec, so that one stands for the size. */
export function downloadChoices(options: DownloadQuality[]): { option: DownloadQuality; label: string }[] {
  const shown = new Map<string, { option: DownloadQuality; label: string }>();
  for (const option of options) {
    const text = label(option);
    if (!shown.has(text)) shown.set(text, { option, label: text });
  }
  return [...shown.values()];
}
