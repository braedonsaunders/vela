import { checkAndroidArtifact } from './android-artifacts';
import { createHash, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import app from '../../apps/vela/app.json';
import { playVersionCode } from '../../apps/vela/plugins/play-version.js';

const oauthUrl = 'https://oauth2.googleapis.com/token';
const playOrigin = 'https://androidpublisher.googleapis.com';
const applications = '/androidpublisher/v3/applications';
const githubReleases = 'https://api.github.com/repos/braedonsaunders/vela/releases/tags';

export function jwtClaims(email: string, now: number) {
  return {
    iss: email,
    scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: oauthUrl,
    iat: now,
    exp: now + 3600,
  };
}

function assertion(email: string, key: string) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(jwtClaims(email, Math.floor(Date.now() / 1000)))}`;
  return `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`;
}

export function trackRelease(track: string, versionCodes: readonly number[], releaseNotes: string) {
  const notes = Array.from(releaseNotes.trim());
  if (!notes.length) throw new Error('GitHub release notes are empty');
  const text = notes.length > 500 ? notes.slice(0, 499).join('').trimEnd() + '…' : notes.join('');
  return {
    track,
    releases: [{
      status: 'completed',
      versionCodes: versionCodes.map(String),
      releaseNotes: [{ language: 'en-US', text }],
    }],
  };
}

export function releaseTracks(
  requested: readonly string[] | undefined,
  trackIds: readonly string[],
  tvTrack: string | undefined = undefined,
) {
  const tracks = new Set(requested ?? ['internal', 'alpha']);
  if (tvTrack !== undefined) {
    tracks.add(tvTrack.startsWith('tv:') ? tvTrack : `tv:${tvTrack}`);
  }
  for (const track of tracks) {
    if (!/^(tv:)?[a-z0-9][a-z0-9_-]*$/.test(track) || ['production', 'tv:production'].includes(track)) {
      throw new Error('Use an existing testing track');
    }
    if (!trackIds.includes(track)) throw new Error(`No matching testing track in Play Console (${track})`);
  }

  if (![...tracks].some(track => track.startsWith('tv:')) && trackIds.some(track => track.startsWith('tv:'))) {
    for (const track of [...tracks]) {
      const dedicated = `tv:${track}`;
      if (!trackIds.includes(dedicated)) {
        throw new Error(`No matching testing track in Play Console (${dedicated}); pass --tv-track with an existing TV testing track`);
      }
      tracks.add(dedicated);
    }
  }

  const dedicated = [...tracks].some(track => track.startsWith('tv:'));
  return [...tracks].map(track => ({
    track,
    artifacts: track.startsWith('tv:') ? ['tv'] as const
      : dedicated ? ['phone'] as const : ['phone', 'tv'] as const,
  }));
}

export function bundleRequest(edit: string, bundle: Blob) {
  return {
    path: `/upload${edit}/bundles?uploadType=media`,
    init: { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bundle },
  };
}

export async function withPlayEdit<T>(
  { mode }: { mode: 'read' | 'validate' | 'commit' },
  work: (edit: string, play: <R = unknown>(path: string, init: RequestInit) => Promise<R>) => Promise<T>,
): Promise<T> {
  const keyPath = process.env.VELA_PLAY_SERVICE_ACCOUNT;
  if (!keyPath) throw new Error('Set VELA_PLAY_SERVICE_ACCOUNT to the service account JSON path');
  const credentials = await Bun.file(keyPath).json() as { type: string; client_email: string; private_key: string };
  if (credentials.type !== 'service_account' || !credentials.client_email || !credentials.private_key) {
    throw new Error('Expected a Google service account JSON key');
  }
  const oauth = await fetch(oauthUrl, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: assertion(credentials.client_email, credentials.private_key),
    }),
  });
  if (!oauth.ok) throw new Error(`Google OAuth exchange: HTTP ${oauth.status}`);
  const { access_token } = await oauth.json() as { access_token: string };

  async function play<T = unknown>(path: string, init: RequestInit): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${access_token}`);
    const response = await fetch(playOrigin + path, {
      ...init, headers, signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null) as { error?: { message?: string } } | null;
      throw new Error(`${init.method} ${path}: HTTP ${response.status} ${failure?.error?.message ?? ''}`);
    }
    return (init.method === 'DELETE' || response.status === 204 ? undefined : await response.json()) as T;
  }

  const edits = `${applications}/${app.expo.android.package}/edits`;
  const { id } = await play<{ id: string }>(edits, { method: 'POST' });
  const edit = `${edits}/${encodeURIComponent(id)}`;
  let committed = false;
  try {
    const result = await work(edit, play);
    if (mode !== 'read') await play(`${edit}:validate`, { method: 'POST' });
    if (mode === 'commit') {
      await play(`${edit}:commit`, { method: 'POST' });
      committed = true;
    }
    return result;
  } finally {
    if (!committed) {
      await play(edit, { method: 'DELETE' }).catch(error => {
        console.error(`Could not discard Play edit ${id}: ${error.message}`);
        process.exitCode = 1;
      });
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      phone: { type: 'string' },
      tv: { type: 'string' },
      track: { type: 'string', multiple: true },
      'tv-track': { type: 'string' },
      'dry-run': { type: 'boolean' },
      'list-tracks': { type: 'boolean' },
    },
  });
  await withPlayEdit({
    mode: values['list-tracks'] ? 'read' : values['dry-run'] ? 'validate' : 'commit',
  }, async (edit, play) => {
    const { tracks: available = [] } = await play<{ tracks?: { track: string }[] }>(
      `${edit}/tracks`, { method: 'GET' },
    );
    const trackIds = available.map(({ track }) => track).sort();
    console.log(`Play tracks: ${trackIds.join(', ') || '(none)'}`);
    if (values['list-tracks']) return;

    const targets = releaseTracks(values.track, trackIds, values['tv-track']);
    const artifacts = new Set(targets.flatMap(target => [...target.artifacts]));
    const bundlePaths = { phone: values.phone, tv: values.tv };
    const codes = {
      phone: playVersionCode(app.expo.android.versionCode, false),
      tv: playVersionCode(app.expo.android.versionCode, true),
    };
    const bundles = [...artifacts].map(artifact => {
      const path = bundlePaths[artifact];
      if (!path) throw new Error(`Pass --${artifact} with the AAB path`);
      const bundle = Bun.file(path);
      if (!bundle.size) throw new Error(`Pass a non-empty AAB for --${artifact}`);
      return { path, bundle, code: codes[artifact] };
    });
    if (bundles.length === 2 && bundlePaths.phone === bundlePaths.tv) {
      throw new Error('Pass distinct AABs for --phone and --tv');
    }

    for (const { path } of bundles) {
      if (!path.endsWith('.aab')) throw new Error('Google Play requires an AAB');
      await checkAndroidArtifact(path);
    }

    const tag = `v${app.expo.version}`;
    const release = await fetch(`${githubReleases}/${encodeURIComponent(tag)}`, {
      headers: process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {},
    });
    if (!release.ok) throw new Error(`GitHub release ${tag}: HTTP ${release.status}`);
    const { body } = await release.json() as { body: string | null };
    const updates = targets.map(({ track, artifacts }) => trackRelease(
      track, artifacts.map(artifact => codes[artifact]), body ?? '',
    ));

    const { bundles: existing = [] } = await play<{ bundles?: { versionCode: number; sha256: string }[] }>(
      `${edit}/bundles`, { method: 'GET' },
    );
    for (const { path: bundlePath, bundle, code } of bundles) {
      const prior = existing.find(item => item.versionCode === code);
      if (prior) {
        const digest = createHash('sha256');
        for await (const chunk of createReadStream(bundlePath)) digest.update(chunk);
        if (digest.digest('hex') !== prior.sha256?.toLowerCase()) {
          throw new Error(`Play already has different bytes for versionCode ${code}`);
        }
        continue;
      }
      const { path, init } = bundleRequest(edit, bundle);
      const { versionCode } = await play<{ versionCode: number }>(path, init);
      if (versionCode !== code) {
        throw new Error(`${bundlePath} has versionCode ${versionCode}, expected ${code}`);
      }
    }
    for (const update of updates) {
      await play(`${edit}/tracks/${encodeURIComponent(update.track)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(update),
      });
    }
    return { tag, tracks: targets.map(({ track }) => track) };
  }).then(result => {
    if (result) {
      const { tag, tracks } = result;
      console.log(`${values['dry-run'] ? 'Validated without committing' : 'Committed'} ${tag} on ${tracks.join(' and ')}`);
    }
  });
}

if (import.meta.main) {
  await main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
