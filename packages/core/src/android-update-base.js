const androidUpdateOrigin = 'https://github.com/braedonsaunders/vela/releases/download/';
const androidUpdateBaseMetadata = 'app.ether.vela.UPDATE_BASE_URL';

// A canonical HTTPS directory, with plain path segments and a trailing slash.
function parseAndroidUpdateBase(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Expected a canonical HTTPS Android update base directory'); }
  const hostname = url.hostname;
  const label = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
  const validHost = new RegExp(`^${label}(?:\\.${label})*\\.?$`).test(hostname) || hostname.startsWith('[');
  if (!validHost || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || url.port === '0' || !value.endsWith('/') || url.href !== value || !/^\/(?:[A-Za-z0-9._~-]+\/)*$/.test(url.pathname)) {
    throw new Error('Expected a canonical HTTPS Android update base directory');
  }
  return url.href;
}

function androidUpdateBaseForBuild(env) {
  if (env.VELA_ANDROID_UPDATE_BASE === undefined) return androidUpdateOrigin;
  if (env.VELA_ANDROID_LAB_UPDATES !== '1') throw new Error('VELA_ANDROID_UPDATE_BASE requires VELA_ANDROID_LAB_UPDATES=1');
  return parseAndroidUpdateBase(env.VELA_ANDROID_UPDATE_BASE);
}

module.exports = { androidUpdateOrigin, androidUpdateBaseMetadata, parseAndroidUpdateBase, androidUpdateBaseForBuild };
