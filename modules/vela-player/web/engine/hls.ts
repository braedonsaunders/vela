export interface Segment {
  sequence: number;
  url: string;
  start: number;
  duration: number;
  init: string;
  gap: boolean;
  /** An EXT-X-DISCONTINUITY precedes it: its media timestamps need not follow the previous segment's. */
  discontinuity: boolean;
}

export interface HlsCaption {
  codec: 'cea-608' | 'cea-708';
  service: number;
  name: string;
  language?: string;
}

/** The caption renditions referenced by the selected video variant. */
export function hlsCaptions(text: string, base: string, selected?: string): HlsCaption[] {
  const lines = text.split(/\r?\n/).map(line => line.trim());
  if (lines[0] !== '#EXTM3U') return [];
  const variant = lines.findIndex((line, index) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return false;
    if (!selected) return true;
    const uri = lines.slice(index + 1).find(reference => reference && !reference.startsWith('#'));
    try { return !!uri && new URL(uri, base).href === new URL(selected, base).href; }
    catch { return false; }
  });
  if (variant < 0) return [];
  const group = hlsAttributes(lines[variant]).get('CLOSED-CAPTIONS');
  if (!group || group === 'NONE') return [];
  return lines.flatMap(line => {
    if (!line.startsWith('#EXT-X-MEDIA:')) return [];
    const attrs = hlsAttributes(line);
    if (attrs.get('TYPE') !== 'CLOSED-CAPTIONS' || attrs.get('GROUP-ID') !== group) return [];
    const id = /^(CC|SERVICE)(\d+)$/.exec(attrs.get('INSTREAM-ID') ?? '');
    if (!id) return [];
    const service = Number(id[2]);
    const codec = id[1] === 'CC' ? 'cea-608' : 'cea-708';
    if (service < 1 || service > (codec === 'cea-608' ? 4 : 63)) return [];
    return [{ codec, service, name: attrs.get('NAME') ?? id[0], language: attrs.get('LANGUAGE') }];
  });
}
export interface Playlist {
  segments: Segment[];
  ended: boolean;
  targetDuration: number;
  lowLatency?: {
    partTarget: number;
    holdBack: number;
    parts: LivePart[];
  };
}

export interface LivePart extends Segment {
  index: number;
  independent: boolean;
}

/** An Ether anchor is scoped to the media playlist in the same response. */
export function playlistWindowStart(list: Playlist, headers: Headers): number | undefined {
  const sequence = headers.get('X-Ether-Live-Media-Sequence');
  const start = headers.get('X-Ether-Live-Window-Start');
  if (!sequence?.trim() || !start?.trim() || Number(sequence) !== list.segments[0]?.sequence)
    return undefined;
  const seconds = Number(start);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

export function partPlaylistURL(url: string, sequence: number, index: number): string {
  const request = new URL(url);
  request.searchParams.set('_HLS_msn', String(sequence));
  request.searchParams.set('_HLS_part', String(index));
  return request.href;
}

/**
 * Put a refreshed live playlist on the previous one's timeline. Completed segments are the anchors,
 * even if their part tags have aged off; a list that starts exactly after the previous one (a second
 * encoder took the channel over) goes on where that ended.
 */
export function alignLivePlaylist(previous: Playlist, current: Playlist): boolean {
  const anchor = current.segments.find(segment => previous.segments.some(old => old.sequence === segment.sequence));
  if (!anchor) {
    const last = previous.segments.at(-1);
    const first = current.segments[0];
    if (!last || !first || first.sequence !== last.sequence + 1) return false;
    shiftPlaylist(current, last.start + last.duration - first.start);
    return true;
  }
  const offset = previous.segments.find(segment => segment.sequence === anchor.sequence)!.start - anchor.start;
  shiftPlaylist(current, offset);
  return true;
}

export function shiftPlaylist(list: Playlist, offset: number): void {
  for (const segment of list.segments) segment.start += offset;
  for (const part of list.lowLatency?.parts ?? []) part.start += offset;
}

export function nextPartCursor(list: Playlist, previous: LivePart): { sequence: number; index: number } {
  const parts = list.lowLatency?.parts ?? [];
  const index = previous.index + 1;
  const sequence = previous.sequence;
  if (parts.some(part => part.sequence === sequence && part.index === index) ||
    !list.segments.some(segment => segment.sequence === sequence)) return { sequence, index };
  return { sequence: sequence + 1, index: 0 };
}
export function playlistChanged(previous: Playlist, current: Playlist): boolean {
  if (previous.ended !== current.ended || previous.targetDuration !== current.targetDuration) return true;
  if (previous.segments.length !== current.segments.length) return true;
  return previous.segments.some((segment, index) => {
    const next = current.segments[index];
    return (
      !next ||
      segment.sequence !== next.sequence ||
      segment.url !== next.url ||
      segment.init !== next.init ||
      segment.duration !== next.duration ||
      segment.gap !== next.gap ||
      segment.discontinuity !== next.discontinuity
    );
  });
}

type ResolveReference = (reference: string, base: string) => URL;
const resolveReference: ResolveReference = (reference, base) => new URL(reference, base);

/** Pick a master's default variant without sending media requests outside its origin. */
export function defaultHlsVariant(text: string, base: string, resolve = resolveReference): string | undefined {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Invalid HLS manifest');
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const first = lines.findIndex((line) => line.startsWith('#EXT-X-STREAM-INF:'));
  if (first < 0) return;
  const uri = lines.slice(first + 1).find((line) => line && (!line.startsWith('#') || line.startsWith('#EXT')));
  if (!uri || uri.startsWith('#')) throw new Error('HLS default variant is missing');
  const variant = resolve(uri, base);
  if (variant.origin !== new URL(base).origin || variant.username || variant.password)
    throw new Error('HLS variant outside broker origin');
  return variant.href;
}

/** Read the variant references in server order. Each reference is scoped before it can be fetched. */
export function hlsVariants(text: string, base: string): string[] {
  return hlsVariantReferences(text, base).map(variant => variant.url);
}

export interface HlsVariantReference { url: string; speed?: number }

export function hlsVariantReferences(text: string, base: string): HlsVariantReference[] {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Invalid HLS manifest');
  const origin = new URL(base).origin;
  return Array.from(text.matchAll(/^\s*#EXT-X-STREAM-INF:([^\r\n]*)(?:\r?\n[ \t]*)+([^\r\n]*)/gm), match => {
    const uri = match[2].trim();
    if (!uri || uri.startsWith('#')) throw new Error('HLS variant is missing');
    const url = new URL(uri, base);
    if (url.origin !== origin || url.username || url.password) throw new Error('HLS variant outside broker origin');
    const speed = Number(/(?:^|,)X-ETHER-SPEED=([0-9.]+)(?:,|$)/.exec(match[1])?.[1]);
    return { url: url.href, ...(Number.isFinite(speed) && speed > 0 ? { speed } : {}) };
  });
}

export function parsePlaylist(text: string, base: string, resolve = resolveReference): Playlist {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Invalid HLS playlist');
  // EXT-X-DISCONTINUITY-SEQUENCE only numbers discontinuities; a METHOD=NONE key is clear media.
  if (/^\s*#EXT-X-(?:KEY:(?!METHOD=NONE\b)|BYTERANGE|STREAM-INF)/m.test(text))
    throw new Error('Requires a clear fMP4 media playlist (not master/TS/encrypted/byte-range HLS)');
  let sequence = 0,
    start = 0,
    duration = 0,
    init = '',
    targetDuration = 6;
  const segments: Segment[] = [];
  const parts: LivePart[] = [];
  let partTarget = 0, holdBack = 0, blocking = false, partsSupported = true;
  let partIndex = 0, partOffset = 0;
  let gap = false,
    discontinuity = false;
  for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sequence = Number(line.split(':')[1]);
    else if (line.startsWith('#EXT-X-TARGETDURATION:')) targetDuration = Number(line.split(':')[1]);
    else if (line.startsWith('#EXT-X-SERVER-CONTROL:')) {
      const attributes = hlsAttributes(line);
      blocking = attributes.get('CAN-BLOCK-RELOAD') === 'YES';
      holdBack = Number(attributes.get('PART-HOLD-BACK'));
    } else if (line.startsWith('#EXT-X-PART-INF:')) {
      partTarget = Number(hlsAttributes(line).get('PART-TARGET'));
    } else if (line.startsWith('#EXT-X-PART:')) {
      const attributes = hlsAttributes(line);
      const uri = attributes.get('URI');
      const partDuration = Number(attributes.get('DURATION'));
      if (!uri || !init || attributes.has('BYTERANGE') || !Number.isFinite(partDuration) || partDuration <= 0) {
        partsSupported = false;
        continue;
      }
      parts.push({
        sequence, index: partIndex, url: new URL(uri, base).href, start: start + partOffset,
        duration: partDuration, init, independent: attributes.get('INDEPENDENT') === 'YES',
        gap: attributes.get('GAP') === 'YES', discontinuity: discontinuity && partIndex === 0,
      });
      partIndex++;
      partOffset += partDuration;
    }
    else if (line === '#EXT-X-GAP') gap = true;
    else if (line === '#EXT-X-DISCONTINUITY') discontinuity = true;
    else if (line.startsWith('#EXT-X-MAP:')) {
      if (/BYTERANGE=/.test(line)) throw new Error('Byte-range initialization is unsupported');
      const uri = /URI="([^"]+)"/.exec(line)?.[1];
      if (!uri) throw new Error('Missing initialization URI');
      init = resolve(uri, base).href;
    } else if (line.startsWith('#EXTINF:')) duration = Number(line.slice(8).split(',')[0]);
    else if (line && !line.startsWith('#')) {
      if (!init || !Number.isFinite(duration) || duration <= 0) throw new Error('Invalid fMP4 segment');
      segments.push({ sequence: sequence++, url: resolve(line, base).href, start, duration, init, gap, discontinuity });
      start += duration;
      duration = 0;
      gap = false;
      discontinuity = false;
      partIndex = 0;
      partOffset = 0;
    }
  }
  if (
    !Number.isFinite(sequence) ||
    !Number.isFinite(targetDuration) ||
    targetDuration <= 0 ||
    !segments.length
  )
    throw new Error('Empty/invalid playlist');
  const ended = text.includes('#EXT-X-ENDLIST');
  const lowLatency = !ended && blocking && partsSupported && parts.length > 0 &&
    Number.isFinite(partTarget) && partTarget > 0 && Number.isFinite(holdBack) && holdBack >= 2 * partTarget
    ? { partTarget, holdBack, parts } : undefined;
  return { segments, ended, targetDuration, ...(lowLatency ? { lowLatency } : {}) };
}

function hlsAttributes(line: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, key, quoted, plain] of line.slice(line.indexOf(':') + 1).matchAll(/(?:^|,)\s*([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/g)) {
    attributes.set(key, quoted ?? plain.trim());
  }
  return attributes;
}


/** Dolby Vision carried as a compatible enhancement of a HEVC variant. */
export function hlsDolbyVision(line: string) {
  const attributes = hlsAttributes(line);
  if (!attributes.get('CODECS')?.split(',').some(codec => /^(hvc1|hev1)\./i.test(codec.trim()))) return;
  for (const codec of attributes.get('SUPPLEMENTAL-CODECS')?.split(',') ?? []) {
    const match = /^(?:dvh1|dvhe)\.(\d{2})\.(\d{2})(?:\/(\w+))?$/i.exec(codec.trim());
    if (!match || Number(match[1]) === 0) continue;
    const brand = match[3]?.toLowerCase();
    const range = attributes.get('VIDEO-RANGE');
    return {
      dvProfile: Number(match[1]),
      dvLevel: Number(match[2]),
      dvBlSignalCompatibilityId: brand === 'db1p' ? 1 : brand === 'db4h' || brand === 'db4g' ? 4
        : brand === 'db2g' ? 2 : range === 'PQ' ? 1 : range === 'HLG' ? 4 : range === 'SDR' ? 2 : undefined,
    };
  }
}
