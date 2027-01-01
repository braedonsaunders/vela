import type { Device, PlexAccountSignIn, PlexHomeProfile, PlexHomeSignInRequest, Tokens } from '../../wire';
import { VelaError } from '../errors';
import { fetchBounded, readJsonBody } from '../../protocol/timeout';

/** Exchange only after a chosen Plex identity has been proven and Ether advertises support.
 * The account token is sent once in a JSON body, never stored as a Vela session or URL. */
export async function exchangePlexAccount(origin: string, plexToken: string, device: Device, idempotencyKey: string): Promise<Tokens> {
  return plexRequest(origin, '/auth/plex', { plexToken, device, idempotencyKey }, false) as Promise<Tokens>;
}

/** Ask a capable Ether to return either the only eligible viewer or an opaque profile challenge. */
export async function beginPlexHomeSignIn(origin: string, plexToken: string, device: Device, idempotencyKey: string): Promise<PlexAccountSignIn> {
  return plexRequest(origin, '/auth/plex', { plexToken, selectProfile: true, device, idempotencyKey }, true);
}

/** Complete a bounded profile challenge without sending the Plex account token a second time. */
export async function selectPlexHomeProfile(origin: string, request: PlexHomeSignInRequest): Promise<Tokens> {
  return plexRequest(origin, '/auth/plex/profile', request, false) as Promise<Tokens>;
}

/** Validate and resolve the common profile-selection response used by sign-in and switching. */
export function plexHomeSelection(origin: string, value: PlexAccountSignIn, minProfiles = 2): import('../../wire').PlexHomeSelection {
  if (!validSelection(value, minProfiles)) throw new Error('Ether returned an invalid Plex Home profile selection.');
  return { ...value, profiles: value.profiles.map(profile => {
    const { avatarUrl, ...rest } = profile;
    const avatar = profileAvatar(origin, avatarUrl);
    return avatar ? { ...rest, avatarUrl: avatar } : rest;
  }) };
}

export function plexTokens(value: PlexAccountSignIn): Tokens {
  const tokens = value as Tokens;
  if (!tokens || typeof tokens.accessToken !== 'string' || !tokens.accessToken || typeof tokens.refreshToken !== 'string' || !tokens.refreshToken ||
      typeof tokens.expiresAt !== 'string' || !Number.isFinite(Date.parse(tokens.expiresAt)) || !tokens.viewer || typeof tokens.viewer.id !== 'string' || !tokens.viewer.id ||
      typeof tokens.viewer.name !== 'string' || typeof tokens.viewer.policyRevision !== 'string') {
    throw new Error('Ether returned an invalid sign-in response.');
  }
  return tokens;
}

async function plexRequest(origin: string, path: string, body: object, allowSelection: boolean): Promise<PlexAccountSignIn> {
  // same-origin, not omit: an auth proxy or tunnel in front of a same-origin Ether (Cloudflare Access,
  // oauth2-proxy, a share link) admits requests by its own cookie and answers 401 without it. Ether
  // sets no cookie of its own and a cross-origin server still receives none.
  const { response, value } = await fetchBounded(`${origin}/vela/v0${path}`, {
    method: 'POST', credentials: 'same-origin', redirect: 'error',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, async (response, onCancel) => ({ response, value: await readJsonBody(response, onCancel).catch(error => {
    if (response.ok) throw error;
    return null;
  }) }), 15000);
  if (!response.ok) {
    // Do not echo upstream bodies: neither a Plex credential nor an internal diagnostic is UI text.
    const profile = path.endsWith('/profile');
    const problem = value as { error?: { code?: string } } | null;
    const code = problem?.error?.code;
    const detail = code === 'selection_expired' || code === 'selection_consumed' ? {
      code, message: 'This Plex profile selection is no longer available.',
    } : ({
      401: profile ? { code: 'invalid_pin', message: 'That Plex Home PIN was not accepted.' }
        : { code: 'plex_account_refused', message: 'This Plex account could not sign in to Ether. Link Plex again.' },
      403: profile ? { code: 'profile_ineligible', message: 'This Plex Home profile is not available on this server.' }
        : { code: 'plex_account_ineligible', message: "This Plex account doesn't have access to this server. Sign in with the Plex account that owns it, or ask its owner to share it with you." },
      429: { code: 'rate_limited', message: 'Too many sign-in attempts. Wait before trying again.' },
      503: { code: 'plex_unavailable', message: 'Plex is temporarily unavailable. Wait before trying again.' },
    } as Record<number, { code: string; message: string }>)[response.status]
      ?? { code: 'plex_sign_in_failed', message: 'Ether could not complete Plex sign-in. Please try again.' };
    throw new VelaError({ ...detail, class: 'request', retry: { allowed: response.status === 429 || response.status >= 500 } },
      response.status, response.headers.get('retry-after'));
  }
  const answer = value as PlexAccountSignIn;
  if (allowSelection && validSelection(answer)) {
    return plexHomeSelection(origin, answer);
  }
  return plexTokens(answer);
}

/** A sign-in challenge needs a real choice (two or more profiles); a switch may list only the viewer's own. */
function validSelection(value: PlexAccountSignIn, minProfiles = 2): value is import('../../wire').PlexHomeSelection {
  const candidate = value as { selectionToken?: unknown; expiresAt?: unknown; profiles?: unknown };
  if (typeof candidate.selectionToken !== 'string' || !candidate.selectionToken || candidate.selectionToken.length > 512
    || typeof candidate.expiresAt !== 'string' || !Number.isFinite(Date.parse(candidate.expiresAt)) || !Array.isArray(candidate.profiles)
    || candidate.profiles.length < minProfiles || candidate.profiles.length > 32) return false;
  return candidate.profiles.every((profile: PlexHomeProfile) => profile && typeof profile.id === 'string' && !!profile.id
    && typeof profile.name === 'string' && !!profile.name.trim() && profile.name.length <= 80 && typeof profile.protected === 'boolean'
    && (profile.restricted === undefined || typeof profile.restricted === 'boolean'));
}

/**
 * A Plex Home avatar as Ether serves it: a sealed, short-lived image path on the same server
 * (/vela/v0/images/plexavatar-…), usually relative. It resolves against the server's origin; any
 * other URL is dropped (the profile shows initials) rather than invalidating the whole selection.
 */
export function profileAvatar(origin: string, value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 2048) return undefined;
  try {
    const server = new URL(origin);
    const url = new URL(value, `${server.origin}/`);
    return url.origin === server.origin && url.pathname.startsWith('/vela/v0/images/') && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}
