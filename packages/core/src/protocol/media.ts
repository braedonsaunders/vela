import type { PlaybackPath, PlaybackPlan } from '../wire';

/** Media references already resolved, by origin and reference. A following server sends the session's plan
 * again about once a second with the same references, and the URL parser is JavaScript in React Native. */
const resolved = new Map<string, string>();
function remembered(origin: string, kind: string, value: string, resolve: () => string): string {
  const key = `${kind}\u0000${origin}\u0000${value}`;
  const known = resolved.get(key);
  if (known !== undefined) return known;
  const href = resolve();
  if (resolved.size >= 256) resolved.delete(resolved.keys().next().value!);
  resolved.set(key, href);
  return href;
}

// Only known route literals are safe to log. A malformed reference could put
// a session ID or a grant in either of the first two path positions.
const publicSegments = new Set(['sessions', 'media', 'vela', 'v0', 'video', ':', 'library', 'parts',
  'Videos', 'Items', 'Audio', 'Subtitles', 'emby', 'jellyfin', 'transcode']);

function parseMediaURL(value: string, field: string, scope: { origin: string; pathPrefix: string },
  accept: (parsed: URL) => boolean, resolveRelative = false): URL {
  let parsed: URL | undefined;
  try {
    parsed = new URL(value, resolveRelative ? `${scope.origin.replace(/\/$/, '')}/` : undefined);
  } catch { /* URL parser errors can include the original reference. */ }
  if (parsed && accept(parsed)) return parsed;

  const reference = typeof value === 'string' ? value.trim() : '';
  const kind = /^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(reference) ? 'absolute' : 'relative';
  const route = (path: string) => '/' + path.split('/').slice(1, 3).map(segment =>
    !segment || publicSegments.has(segment) ? segment : '[redacted]').join('/');
  // Parse only the authority, excluding user info and anything after it. Some
  // native URL implementations inspect the full URL when reading host or port.
  const host = (href: string) => {
    const candidate = href.match(/^https?:\/\/([^/\\?#]*)/i)?.[1].split('@').pop() ?? '';
    return /^(?:[a-z\d.-]+|\[[a-f\d:.]+\])(?::\d+)?$/i.test(candidate) ? candidate : '(unavailable)';
  };
  if (!parsed && reference && kind === 'relative') {
    try { parsed = new URL(reference, `${scope.origin.replace(/\/$/, '')}/`); }
    catch { /* Keep unavailable fields redacted. */ }
  }
  const scheme = (href: string) => href.match(/^https?(?=:)/i)?.[0].toLowerCase() ?? '(unavailable)';
  const message = `${resolveRelative ? 'Media URL outside bound session broker' : 'Media URL outside the selected server'}: ${field} ${kind} scheme=${parsed ? scheme(parsed.href) : '(unavailable)'} host=${parsed ? host(parsed.href) : '(unavailable)'} path=${parsed ? route(parsed.pathname) : '(unavailable)'}; bound scheme=${scheme(scope.origin)} host=${host(scope.origin)} path=${route(scope.pathPrefix)}`;
  console.warn(`[vela] ${message}`);
  throw new Error(message);
}

// An unavailable offer can still explain why playback cannot switch to it.
// Ether publishes that offer without a URL; validate any URL it does supply.
function hasPathURL(path: PlaybackPath): path is PlaybackPath & { url: string } {
  return path.readiness !== 'on-demand' && (path.readiness !== 'unavailable' || path.url !== undefined);
}

/** Resolve broker-issued media references without changing their grant tokens. */
export function mediaPlan(plan: PlaybackPlan, origin: string): PlaybackPlan {
  const scope = { origin, pathPrefix: '/sessions/media/' };
  const url = (value: string, field: string) => remembered(origin, 'media', value, () =>
    parseMediaURL(value, field, scope, parsed =>
      parsed.origin === origin && parsed.pathname.startsWith(scope.pathPrefix) && !parsed.username && !parsed.password, true).href);
  // A sidecar's delivery URL (a subtitle downloaded mid-session too) is made absolute against the server
  // as the track URL is, so a native player can fetch it; one elsewhere is left exactly as it came.
  const delivery = (value: string, field: string) => remembered(origin, 'delivery', value, () => {
    const parsed = parseMediaURL(value, field, scope, () => true, true);
    return parsed.origin === origin && !parsed.username && !parsed.password ? parsed.href : value;
  });
  const track = (value: PlaybackPlan['audioTracks'][number], field: string) => {
    const resolved = value.url ? { ...value, url: url(value.url, `${field}.url`) } : value;
    return resolved.delivery?.kind === 'external' ? { ...resolved, delivery: { ...resolved.delivery, url: delivery(resolved.delivery.url, `${field}.delivery.url`) } } : resolved;
  };
  return { ...plan, paths: plan.paths.map((path, index) => {
    const field = `paths[${index}]`;
    const normalized = {
      ...(path.audioRenditions ? { audioRenditions: path.audioRenditions.map((audio, index) => ({ ...audio, url: url(audio.url, `${field}.audioRenditions[${index}].url`) })) } : {}),
      qualities: path.qualities.map((quality, index) => ({ ...quality, url: url(quality.url, `${field}.qualities[${index}].url`) })),
    };
    return hasPathURL(path) ? { ...path, ...normalized, url: url(path.url, `${field}.url`) } : { ...path, ...normalized };
  }),
    audioTracks: plan.audioTracks.map((value, index) => track(value, `audioTracks[${index}]`)),
    subtitleTracks: plan.subtitleTracks.map((value, index) => track(value, `subtitleTracks[${index}]`)) };
}

/** A native adapter's plan: every media URL stays inside the server's media scope and
 * carries no credential, which the player host attaches only from its private authorization. */
export function scopedPlan(plan: PlaybackPlan, scope: { origin: string; pathPrefix: string }): PlaybackPlan {
  const prefix = scope.pathPrefix.endsWith('/') ? scope.pathPrefix : `${scope.pathPrefix}/`;
  const check = (value: string, field: string) => parseMediaURL(value, field, scope, parsed =>
    parsed.origin === scope.origin && !parsed.username && !parsed.password && !parsed.hash && (parsed.pathname + '/').startsWith(prefix) &&
    ![...parsed.searchParams.keys()].some(key => /^(api_key|apikey|access_token|x-plex-token|x-emby-token|authorization)$/i.test(key)));

  plan.paths.forEach((path, index) => {
    const field = `paths[${index}]`;
    if (hasPathURL(path)) check(path.url, `${field}.url`);
    path.qualities.forEach((quality, index) => check(quality.url, `${field}.qualities[${index}].url`));
    path.audioRenditions?.forEach((audio, index) => check(audio.url, `${field}.audioRenditions[${index}].url`));
  });
  for (const field of ['audioTracks', 'subtitleTracks'] as const) {
    plan[field].forEach((track, index) => {
      if (track.url) check(track.url, `${field}[${index}].url`);
      if (track.delivery?.kind === 'external') check(track.delivery.url, `${field}[${index}].delivery.url`);
    });
  }
  return plan;
}
