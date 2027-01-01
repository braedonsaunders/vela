import type { VideoTrack } from '../types';

const bytes = (value: AllowSharedBufferSource | undefined) => !value ? null
  : ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);

/** Whether one decoder and one presentation serve both: their size, colour and codec setup are the same. */
export function sameVideoConfiguration(a: VideoTrack, b: VideoTrack): boolean {
  if (a.codec !== b.codec || a.width !== b.width || a.height !== b.height || a.rotation !== b.rotation ||
    a.fieldOrder !== b.fieldOrder || a.config?.codec !== b.config?.codec ||
    a.color.primaries !== b.color.primaries || a.color.transfer !== b.color.transfer ||
    a.color.matrix !== b.color.matrix || a.color.fullRange !== b.color.fullRange) return false;
  const x = bytes(a.config?.description), y = bytes(b.config?.description);
  return x === y || (!!x && !!y && x.length === y.length && x.every((value, index) => value === y[index]));
}
