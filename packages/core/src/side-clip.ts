// The side clip: a muted, looping YouTube video (gameplay, by default) shown beside a title while it
// plays, either small in a corner or sharing the screen in a split. It is the viewer's own choice on
// this device, never the server's. Everything here is pure: the stored settings, the link a viewer
// pastes, and where the clip and the main picture sit. The server downloads the clip once into its
// trailer cache (the same yt-dlp fetch and cache as trailers); the YouTube embed is the fallback.
import { isYoutubeVideoId } from './trailer-embed';

export type SideClipMode = 'off' | 'corner' | 'split';
export type SideClipCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type SideClipSide = 'left' | 'right' | 'top' | 'bottom';
export type SideClipSize = 'small' | 'medium' | 'large';
/** The tallest copy the server keeps, rounding down when YouTube lacks that height; 'auto' lets it pick (up to 1080p). */
export type SideClipQuality = 'auto' | '144' | '240' | '360' | '480' | '720' | '1080' | '1440' | '2160';
/** Minutes of attention span the viewer allows before the clip appears. */
export type SideClipDelay = 0 | 1 | 2 | 5 | 10 | 15 | 20 | 30 | 45 | 60;
export const SIDE_CLIP_DELAYS: readonly SideClipDelay[] = [0, 1, 2, 5, 10, 15, 20, 30, 45, 60];

/** A stored attention span, anything else being "right away". */
export function sideClipDelay(value: unknown): SideClipDelay {
  return typeof value === 'number' && (SIDE_CLIP_DELAYS as readonly number[]).includes(value) ? value as SideClipDelay : 0;
}

export interface SideClipSettings {
  mode: SideClipMode;
  corner: SideClipCorner;
  side: SideClipSide;
  size: SideClipSize;
  quality: SideClipQuality;
  /** Attention span: minutes of the title before the clip appears; 0 shows it right away. */
  delayMinutes: SideClipDelay;
  /** What the viewer pasted: a YouTube link or a bare video id. */
  link: string;
}

/** Subway Surfers gameplay, 16:9, published as free to use. */
export const DEFAULT_SIDE_CLIP_LINK = 'https://www.youtube.com/watch?v=i0M4ARe9v0Y';

export const DEFAULT_SIDE_CLIP: SideClipSettings = { mode: 'off', corner: 'bottom-right', side: 'right', size: 'medium', quality: 'auto', delayMinutes: 0, link: DEFAULT_SIDE_CLIP_LINK };

const MODES: readonly SideClipMode[] = ['off', 'corner', 'split'];
const CORNERS: readonly SideClipCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const SIDES: readonly SideClipSide[] = ['left', 'right', 'top', 'bottom'];
const SIZES: readonly SideClipSize[] = ['small', 'medium', 'large'];
export const SIDE_CLIP_QUALITIES: readonly SideClipQuality[] = ['auto', '2160', '1440', '1080', '720', '480', '360', '240', '144'];
export const SIDE_CLIP_LINK_MAX = 300;

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback;

/** Stored settings (a JSON string or nothing); anything unreadable becomes the default. */
export function sideClipSettings(stored: string | null | undefined): SideClipSettings {
  let raw: Record<string, unknown> = {};
  try { raw = stored ? JSON.parse(stored) ?? {} : {}; } catch { raw = {}; }
  if (typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  const link = typeof raw.link === 'string' ? raw.link.trim().slice(0, SIDE_CLIP_LINK_MAX) : DEFAULT_SIDE_CLIP_LINK;
  return {
    mode: pick(raw.mode, MODES, DEFAULT_SIDE_CLIP.mode),
    corner: pick(raw.corner, CORNERS, DEFAULT_SIDE_CLIP.corner),
    side: pick(raw.side, SIDES, DEFAULT_SIDE_CLIP.side),
    size: pick(raw.size, SIZES, DEFAULT_SIDE_CLIP.size),
    quality: pick(raw.quality, SIDE_CLIP_QUALITIES, DEFAULT_SIDE_CLIP.quality),
    delayMinutes: sideClipDelay(raw.delayMinutes),
    link,
  };
}

/** The YouTube video id in a pasted link (watch, youtu.be, shorts, embed, live or music) or a bare id. */
export function sideClipVideoId(link: string): string | null {
  const text = link.trim();
  if (isYoutubeVideoId(text)) return text;
  let url: URL;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] === 'watch') id = url.searchParams.get('v');
    else if (['shorts', 'embed', 'live', 'v'].includes(parts[0] ?? '')) id = parts[1] ?? null;
  }
  return id && isYoutubeVideoId(id) ? id : null;
}

/** How much of a clip plays: the first three minutes, matching what the server keeps. */
export const SIDE_CLIP_MAX_SECONDS = 180;

/** The muted, control-free YouTube player for the fallback, looping the first SIDE_CLIP_MAX_SECONDS. */
export function sideClipEmbedUrl(videoId: string, parentOrigin: string, embedOrigin = 'https://www.youtube-nocookie.com'): string {
  if (!isYoutubeVideoId(videoId)) throw new Error('Invalid YouTube video id');
  const params = new URLSearchParams({ autoplay: '1', mute: '1', loop: '1', playlist: videoId, end: String(SIDE_CLIP_MAX_SECONDS), controls: '0', disablekb: '1', rel: '0', playsinline: '1', modestbranding: '1', iv_load_policy: '3', origin: parentOrigin });
  return `${embedOrigin}/embed/${videoId}?${params}`;
}

export interface Box { left: number; top: number; width: number; height: number }

/** How much of the screen's width a corner clip takes. */
const CORNER_WIDTH: Record<SideClipSize, number> = { small: 0.22, medium: 0.3, large: 0.4 };

/**
 * Where the main picture and the clip sit on a `width` × `height` screen. A corner clip floats over the
 * full-screen picture, 16:9, inset by `margin`; a split gives each half of the screen, side by side or
 * stacked, where the clip fills its half (cropped, never letterboxed). Neither re-encodes anything:
 * the main picture is only drawn in a smaller box.
 */
export function sideClipLayout(settings: Pick<SideClipSettings, 'mode' | 'corner' | 'side' | 'size'>, width: number, height: number, margin = 16, clipAspect = 16 / 9, reserve: { top: number; bottom: number } = { top: 0, bottom: 0 }): { main: Box; clip: Box } | null {
  if (settings.mode === 'off' || width <= 0 || height <= 0) return null;
  const full: Box = { left: 0, top: 0, width, height };
  if (settings.mode === 'corner') {
    // The box takes the clip's own shape, so a phone-format (tall) clip stands upright and a wide one
    // lies flat, with no bars. A tall clip is sized by height so it stays as noticeable as a wide one.
    const aspect = Number.isFinite(clipAspect) && clipAspect > 0 ? Math.min(Math.max(clipAspect, 0.4), 2.5) : 16 / 9;
    const fraction = CORNER_WIDTH[settings.size];
    let w: number, h: number;
    if (aspect >= 1) { w = Math.round(width * fraction); h = Math.round(w / aspect); }
    else { h = Math.round(height * fraction * 1.6); w = Math.round(h * aspect); }
    // A corner clip keeps clear of the player's own title (top) and controls (bottom) strips.
    const above = margin + Math.max(0, reserve.top), below = margin + Math.max(0, reserve.bottom);
    const most = Math.max(0, height - above - below);
    if (h > most) { h = most; w = Math.round(h * aspect); }
    const wide = Math.max(0, width - margin * 2);
    if (w > wide) { w = wide; h = Math.round(w / aspect); }
    const left = settings.corner.endsWith('left') ? margin : width - w - margin;
    const top = settings.corner.startsWith('top') ? above : height - h - below;
    return { main: full, clip: { left, top, width: w, height: h } };
  }
  const across = settings.side === 'left' || settings.side === 'right';
  const half = across ? Math.floor(width / 2) : Math.floor(height / 2);
  const first: Box = across ? { left: 0, top: 0, width: half, height } : { left: 0, top: 0, width, height: half };
  const second: Box = across ? { left: half, top: 0, width: width - half, height } : { left: 0, top: half, width, height: height - half };
  const clipFirst = settings.side === 'left' || settings.side === 'top';
  return clipFirst ? { clip: first, main: second } : { main: first, clip: second };
}

/** The height the server caps the clip at, 0 for its own choice. */
export function sideClipHeight(quality: SideClipQuality): number {
  return quality === 'auto' ? 0 : Number(quality);
}
