/** Deliberate public release operation. Never called by build.ts or sign.ts. */
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { checkImmutableAssets, publishedAssetsPath, readPublishedAssets } from '../../packages/skin/release/immutable-assets';
import { readManifestFiles, recordImmutableAssets } from '../../packages/skin/release/record-immutable-assets';
import { command, keychain, output, sha256, verifySignature } from './signing';
import { androidAssetName } from '../../packages/core/src/android-update';
import { androidChannelName, androidPublicationPlan, checkAndroidApkBases, verifyAndroidChannel } from './android-channel';
import { windowsReleaseAssets } from './windows-assets';
const version = process.argv[2], dryRun = process.argv.includes('--dry-run'), testKey = process.argv.includes('--test-key');
if (!/^\d+\.\d+\.\d+$/.test(version ?? '') || testKey && !dryRun) throw new Error('Usage: publish.ts <version> --dry-run [--test-key] OR --approved=<version>');
if (!dryRun && !process.argv.includes(`--approved=${version}`)) throw new Error('Public publication requires the owner go for this version, then --approved=<version>. Use --dry-run to validate locally.');
const dir = resolve(process.argv.find(a=>a.startsWith('--output-dir='))?.slice(13) ?? join(output, `signed-${version}${testKey ? '-test' : ''}`));
await checkAndroidApkBases(dir, version);
if (await Bun.file(join(dir, 'vela-stable', androidChannelName)).exists()) {
  throw new Error('Android lab channels cannot be published');
}
const descriptorName = `vela-${version}.release.json`, descriptorFile = join(dir,descriptorName);
const bytes = await readFile(descriptorFile), descriptor = JSON.parse(bytes.toString('utf8'));
const publicKey = await keychain('public', testKey ? 'lab-test-v1' : process.argv.includes('--next-key') ? 'production-v2' : 'production-v1');
verifySignature(bytes, await readFile(descriptorFile+'.sig','utf8'), publicKey);
const expectedAndroidFiles = [androidChannelName, androidChannelName + '.sig', androidAssetName(version, 'tv'), androidAssetName(version, 'phone')];
const androidPresent = await Promise.all(expectedAndroidFiles.map(name => Bun.file(join(dir, name)).exists()));
const android = androidPresent.some(Boolean) ? await verifyAndroidChannel(dir, version, publicKey) : undefined;
if (descriptor.schemaVersion !== 1 || descriptor.kind !== 'vela-release' || descriptor.channel !== 'stable' || descriptor.version !== version || descriptor.sourceDirty !== false || Date.parse(descriptor.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(descriptor.publishedAt))) throw new Error('Invalid/expired signed descriptor');
const base = `https://github.com/braedonsaunders/vela/releases/download/v${version}/`;
if (!/^[a-f0-9]{64}$/.test(descriptor.playerAssetsDigest) || 'engines' in descriptor
  || 'universalRuntimeKey' in descriptor) throw new Error('Expected a single-app player-assets descriptor');
const uploads = [descriptorFile, descriptorFile+'.sig', ...await windowsReleaseAssets(dir, version)];
async function verifyAsset(ref: { url: string; bytes: number; sha256: string }) {
  const url = new URL(ref.url), name = decodeURIComponent(url.pathname.split('/').at(-1)!);
  if (!name || name.includes('/') || name.includes('\\') || !dryRun && ref.url !== base+name) throw new Error('Unexpected release asset URL');
  const file = join(dir,name), content = await readFile(file);
  if (content.length !== ref.bytes || sha256(content) !== ref.sha256) throw new Error(`Signed asset mismatch: ${name}`);
  uploads.push(file);
  return content;
}
await verifyAsset(descriptor.archive);
const manifest = await verifyAsset(descriptor.manifest);
const files = readManifestFiles(manifest.toString('utf8'));
const record = resolve(import.meta.dir, '../..', publishedAssetsPath);
checkImmutableAssets(files, await readPublishedAssets(record));
if (await readFile(join(dir,'channel.json'),'utf8') !== bytes.toString('utf8') || await readFile(join(dir,'channel.json.sig'),'utf8') !== await readFile(descriptorFile+'.sig','utf8')) throw new Error('Stable channel differs from signed release');
const androidPlan = android && androidPublicationPlan(version, android);
if (dryRun) {
  console.log(JSON.stringify({
    dryRun: true, version, filesVerified: uploads.length + (androidPlan?.reduce((count, batch) => count + batch.files.length, 0) ?? 0),
    publicActions: 0, directory: dir, androidPlan,
  }));
  process.exit(0);
}
const repo = 'braedonsaunders/vela', tag = `v${version}`;
const notes = join(dir,'release-notes.txt');
// Where to get each app, so the release page answers "how do I install this" on its own.
const INSTALL = 'iPhone, iPad and Apple TV: the public TestFlight beta, https://testflight.apple.com/join/3stC2TNe.\n'
  + `Windows, macOS, Linux and Android: the Vela-${version}-* and Vela-Setup-${version}-*.exe files attached here.\n`;
await writeFile(notes,`Vela ${version}\n\nProtocol ${descriptor.protocol.minInclusive}–${descriptor.protocol.maxInclusive}; Ether >= ${descriptor.minimumEtherVersion}.\nSource ${descriptor.sourceRevision}. Signed Ed25519 descriptor and complete file inventory attached.\n\n${INSTALL}`);
// A release the native uploads already opened gets the web assets added; uploading never clobbers, so an
// asset already there fails rather than rewriting versioned bytes.
const existing = Bun.spawn(['gh','release','view',tag,'--repo',repo,'--json','isDraft,databaseId'],{stdout:'pipe',stderr:'ignore'});
const existingJSON = await new Response(existing.stdout).text();
const creating = (await existing.exited) !== 0;
let draft = true;
if (creating) {
  if (android) uploads.push(...android.versioned.map(asset => asset.path));
  await command(['gh','release','create',tag,'--repo',repo,'--target',descriptor.sourceRevision,'--draft','--title',`Vela ${version}`,'--notes-file',notes,...uploads]);
} else {
  const release = JSON.parse(existingJSON);
  draft = release.isDraft;
  if (android) {
    if (!Number.isSafeInteger(release.databaseId)) throw new Error('Could not identify existing GitHub release');
    const pages = JSON.parse(await command(['gh', 'api', '--paginate', '--slurp', `repos/${repo}/releases/${release.databaseId}/assets`], true));
    const releaseAssets = pages.flat();
    for (const asset of android.versioned) {
      const existingAsset = releaseAssets.find((entry: { name: string }) => entry.name === basename(asset.path));
      if (!existingAsset) uploads.push(asset.path);
      else if (existingAsset.digest !== `sha256:${asset.sha256}`) {
        throw new Error(`Versioned APK on GitHub differs from the signed asset: ${basename(asset.path)}`);
      }
    }
  }
  if (typeof draft !== 'boolean') throw new Error('Could not determine whether the versioned release is public');
  if (await command(['git','rev-parse',`${tag}^{commit}`],true) !== descriptor.sourceRevision) throw new Error('Existing release tag differs from the signed source');
  await command(['gh','release','upload',tag,'--repo',repo,...uploads]);
}
if (draft) await command(['gh','release','edit',tag,'--repo',repo,'--draft=false','--latest=false']);
// The archive is now public even if updating the stable channel fails.
const recorded = await recordImmutableAssets(record, files);
console.log(`Recorded ${recorded} new immutable asset paths in ${publishedAssetsPath}`);
const channel = Bun.spawn(['gh','release','view','vela-stable','--repo',repo],{stdout:'ignore',stderr:'inherit'});
if (await channel.exited) await command(['gh','release','create','vela-stable','--repo',repo,'--target',descriptor.sourceRevision,'--draft','--title','Vela stable channel','--notes','Signed channel pointer; versioned release assets are immutable.']);
for (const { tag, files } of androidPlan?.slice(1) ?? []) {
  await command(['gh','release','upload',tag,'--repo',repo,'--clobber',...files.map(name => join(dir, name))]);
}
// Channel changes last. A reader spanning the two uploads rejects a mismatched signature.
await command(['gh','release','upload','vela-stable','--repo',repo,'--clobber',join(dir,'channel.json'),join(dir,'channel.json.sig')]);
await command(['gh','release','edit','vela-stable','--repo',repo,'--draft=false','--latest=false']);
console.log(JSON.stringify({published:version,channel:'https://github.com/braedonsaunders/vela/releases/download/vela-stable/channel.json'}));
