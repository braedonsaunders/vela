import { msg, versionUnavailableReason, type VersionItem } from '@vela/core';

export function versionBadge(version: VersionItem): string {
  return version.remembered ? 'Your choice' : version.pinned ? 'Pinned by owner' : version.recommended ? 'Recommended' : '';
}

const ranges: Record<string, string> = { sdr: 'SDR', hdr10: 'HDR10', 'hdr10+': 'HDR10+', hlg: 'HLG', dv: 'Dolby Vision' };
const codecs: Record<string, string> = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', aac: 'AAC', ac3: 'Dolby Digital', eac3: 'Dolby Digital+', truehd: 'TrueHD', dts: 'DTS' };

const versionSize = /^(\d+(?:[.,]\d+)?)\s*(bytes?|[kmgt]i?b)$/i;

/** Some server labels contain the same size in more than one fact. Keep its first occurrence. */
export function versionLabel(version: VersionItem): string {
  const alternative = /^Same-quality version (\d+)$/i.exec(version.label);
  if (alternative) {
    const picture = [version.resolution, ranges[version.dynamicRange ?? ''], version.source].filter(Boolean).join(' ');
    const audio = [codec(version.audio?.codec), version.audio?.channels].filter(Boolean).join(' ');
    const facts = [picture || codec(version.videoCodec), audio].filter(Boolean).join(' · ');
    return facts && (version.source || audio || version.dynamicRange)
      ? facts : msg('player.version.alternative', { facts: facts ? `${facts} · ` : '', number: alternative[1]! });
  }
  const sizes = new Set<string>();
  return version.label.split(' · ').filter(fact => {
    const size = fact.match(versionSize);
    if (!size) return true;
    const key = `${Number(size[1]!.replace(',', '.'))} ${size[2]!.toLowerCase()}`;
    if (sizes.has(key)) return false;
    sizes.add(key);
    return true;
  }).join(' · ');
}

/** A short version label for the title's action row. */
export function versionSummary(version: VersionItem): string {
  const range = version.dynamicRange === 'dv' ? 'DV' : ranges[version.dynamicRange ?? ''];
  const quality = [version.resolution, range].filter(Boolean).join(' ');
  return quality || version.label.split(' · ')[0]!.trim();
}

function codec(value: string | undefined): string {
  if (!value) return '';
  const key = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return codecs[key] ?? value.toUpperCase();
}

// Sizes count in 1024³ bytes with one decimal, as the server's own version labels do ("1080p Remux ·
// DD 5.1 · 7.3 GB"), so a version's chip never contradicts its title.
export function sizeChip(bytes: number | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  const gb = bytes / 1024 ** 3;
  return `${gb.toFixed(gb >= 100 ? 0 : 1)} GB`;
}

export function versionChips(version: VersionItem): string[] {
  const audio = version.audio;
  return [
    version.resolution ?? '', ranges[version.dynamicRange ?? ''] ?? '', codec(version.videoCodec),
    audio?.atmos ? 'Dolby Atmos' : '', codec(audio?.codec), audio?.channels ?? '',
    version.source ?? '', version.edition ?? '', ...(version.languages ?? []), sizeChip(version.sizeBytes),
  ].filter((value, index, all): value is string => !!value && all.indexOf(value) === index);
}

/** Details absent from the server label, plus the source's full release name when available. */
export function versionSheetFacts(version: VersionItem): { name: string; facts: string; release: string } {
  const name = versionLabel(version);
  const words = new Set(name.toLowerCase().split(/[^a-z0-9-]+/));
  const source = version.disc?.format === 'dvd' ? 'DVD' : version.disc?.format === 'bluray' ? 'Blu-ray' : version.source;
  const size = name.split(' · ').some(part => versionSize.test(part)) ? '' : sizeChip(version.sizeBytes);
  const facts = [source, version.resolution].filter(value => value && !words.has(value.toLowerCase()));
  const release = version.releaseName?.trim() ?? '';
  return {
    name,
    facts: [...facts, size].filter(Boolean).join(' · '),
    release: release && !name.toLowerCase().includes(release.toLowerCase()) ? release : '',
  };
}

/** Apply the title sheet's choice to this title's actions without changing explicit source requests. */
export function titleVersionArg(titleId: string, version: VersionItem | undefined, action: string, arg: string): string {
  if (!version) return arg;
  const [id, source, audio, start, explicit] = arg.split('|');
  if (id !== titleId || source) return arg;
  if (action === 'openDiscMenu') return version.disc && version.disc.menus !== 'none' ? `${id}|${version.id}` : arg;
  if (action !== 'play' || explicit) return arg;
  // Auto is a server choice, so Play leaves the version unspecified for this row.
  if (isAutomaticVersion(version)) return arg;
  return `${id}||${audio ?? ''}|${start ?? ''}|${version.id}`;
}

/** The smaller fact set that stays legible inside the player's compact quality menu. */
export function versionMenuChips(version: VersionItem): string[] {
  const range = ranges[version.dynamicRange ?? ''] ?? '';
  return [
    versionBadge(version),
    version.resolution ?? '',
    range,
    version.audio?.atmos ? 'Dolby Atmos' : '',
    sizeChip(version.sizeBytes),
  ].filter((value, index, values): value is string => !!value && values.indexOf(value) === index);
}

export function versionAvailability(version: VersionItem): string {
  if (version.availability === 'unavailable' || version.deliveryEligibility === 'ineligible') {
    return versionUnavailableReason(version.unavailableReason) || version.note || msg('player.version.sourceUnavailable');
  }
  const source = version.sourceAvailability ?? version.availability;
  if (version.deliveryEligibility === 'eligible' && (source === 'cached' || source === 'instant')) return msg('player.version.deliveryReady');
  if (version.deliveryEligibility === 'unknown' && (source === 'cached' || source === 'instant')) {
    return [msg(source === 'cached' ? 'player.version.sourceCached' : 'player.version.sourceAvailable'),
      msg('player.version.deliveryUnverified')].join(' · ');
  }
  if (version.note) return version.note;
  if (version.availability === 'fetch') return msg('player.version.sourcePreparing');
  return msg(version.availability === 'cached' ? 'player.version.sourceCached' : 'player.version.sourceAvailable');
}

export const VERSION_SWITCH_LIMIT_MS = 8_000;

export function preparingRetry(code: string | undefined, retry: { allowed?: boolean; afterSeconds?: number; maxAttempts?: number } | undefined, attempt: number, remainingMs: number): number | null {
  if (code !== 'version_preparing' || retry?.allowed === false || attempt >= Math.min(2, retry?.maxAttempts ?? 2)) return null;
  const seconds = Math.max(1, Math.ceil(retry?.afterSeconds ?? 1));
  return (seconds + 1) * 1000 <= remainingMs ? seconds : null;
}

export function isAutomaticVersion(version: VersionItem): boolean {
  return version.label === 'Auto' || version.label === 'Auto (best available)' || version.label.startsWith('Auto · ');
}

export function versionMenuGroups<T>(versions: VersionItem[] | undefined, converted: T[]) {
  return { versions: versions ?? [], converted };
}

/** The listed version the server says is playing (Auto when it names Auto's id), if any. */
export function selectedVersion(versions: VersionItem[] | undefined, selectedVersionId: string | null | undefined): VersionItem | undefined {
  return selectedVersionId ? versions?.find(version => version.id === selectedVersionId) : undefined;
}

/** Prefer the current row, then the first usable choice (Auto heads the list when offered). */
export function versionSheetEntry(versions: VersionItem[], currentId: string | undefined): string | undefined {
  const current = selectedVersion(versions, currentId);
  if (current && current.availability !== 'unavailable') return current.id;
  return versions.find(version => version.availability !== 'unavailable')?.id;
}

/** The release the player's converted qualities come from, by name: the release the server says
 * is playing where it says (Auto's pick included), else the chosen release; '' for the current
 * version (Auto, which is the first row and picks a release itself, or no named choice). */
export function convertedFrom(versions: VersionItem[] | undefined, selectedVersionId: string | undefined, playingLabel = ''): string {
  if (playingLabel.trim()) return playingLabel.split(' · ')[0]!.trim();
  const selected = selectedVersion(versions, selectedVersionId);
  return selected && selected.id !== versions?.[0]?.id ? selected.label.split(' · ')[0]! : '';
}

/** A version row's status line: "Playing now" on the release the server says is playing (which
 * under Auto is another row than the one chosen), then the row's availability. */
export function versionRowStatus(version: VersionItem, playingVersionId: string | null | undefined): string {
  const availability = versionAvailability(version);
  return version.id === playingVersionId ? msg('player.version.playing') : availability;
}

/** The release playing when no row of the menu is it (Auto resolving to a release it does not
 * list), for a line under the rows: '' when a row is it or the server does not say. */
export function playingElsewhere(versions: VersionItem[] | undefined, playingVersionId: string | null | undefined, playingLabel: string): string {
  if (!playingLabel || playingVersionId === undefined) return '';
  if (playingVersionId !== null && versions?.some(version => version.id === playingVersionId)) return '';
  return msg('player.version.playingRelease', { release: playingLabel });
}
