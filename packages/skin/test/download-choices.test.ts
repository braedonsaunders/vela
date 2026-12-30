import { expect, test } from 'bun:test';
import { downloadChoices } from '../src/widgets/download-choices';

const convert = (qualityId: string, height: number, videoBitrate: number, videoCodec: string, dynamicRange = 'sdr') =>
  ({ qualityId, mode: 'convert' as const, width: Math.round(height * 16 / 9), height, videoBitrate, videoCodec, dynamicRange });

test('a size offered in two codecs is one choice, the first one sent', () => {
  // Ether for a 720p film on a tablet that plays both: every size in H.264, then every size in HEVC.
  const sizes = [[720, 6_000_000], [720, 4_000_000], [480, 1_500_000], [360, 800_000]] as const;
  const options = [{ qualityId: 'original', mode: 'original' as const },
    ...['h264', 'hevc'].flatMap(codec => sizes.map(([height, bitrate]) => convert(`${codec}-${height}-${bitrate}`, height, bitrate, codec)))];
  const choices = downloadChoices(options);
  expect(choices.map(choice => choice.option.qualityId)).toEqual(['original', 'h264-720-6000000', 'h264-720-4000000', 'h264-480-1500000', 'h264-360-800000']);
  expect(new Set(choices.map(choice => choice.label)).size).toBe(5);
});

test('HDR and SDR of one size stay two choices, and a size only one codec has is kept', () => {
  const choices = downloadChoices([convert('sdr', 2160, 20_000_000, 'h264'), convert('hdr', 2160, 20_000_000, 'hevc', 'hdr10'), convert('small', 1080, 8_000_000, 'hevc')]);
  expect(choices.map(choice => choice.option.qualityId)).toEqual(['sdr', 'hdr', 'small']);
  expect(choices[1]!.label).toContain('HDR');
});
