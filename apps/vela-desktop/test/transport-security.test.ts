import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { configureTransportSecurity, effectiveTransportSecurity } = require('../after-pack.js');

test('a packaged desktop app can use HTTP for a user-configured server', () => {
  const inherited = {
    NSAllowsArbitraryLoads: true,
    NSAllowsLocalNetworking: true,
    NSAllowsArbitraryLoadsForMedia: false,
    NSAllowsArbitraryLoadsInWebContent: false,
    NSExceptionDomains: { localhost: { NSExceptionAllowsInsecureHTTPLoads: true } },
  };
  expect(effectiveTransportSecurity(inherited)).toEqual({
    NSAllowsArbitraryLoads: true,
    NSExceptionDomains: inherited.NSExceptionDomains,
  });
  expect(inherited.NSAllowsLocalNetworking).toBe(true);
});

test('preserves granular exceptions when the app has no arbitrary-load policy', () => {
  const inherited = { NSAllowsLocalNetworking: true, NSAllowsArbitraryLoads: false };
  expect(effectiveTransportSecurity(inherited)).toEqual(inherited);
});

test.skipIf(process.platform !== 'darwin')('writes an effective ATS policy to the bundled plist before signing', () => {
  const directory = mkdtempSync(join(tmpdir(), 'vela-transport-security-'));
  try {
    const plist = join(directory, 'Info.plist');
    writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>app.ether.vela.desktop</string>
  <key>NSAppTransportSecurity</key><dict>
    <key>NSAllowsArbitraryLoads</key><true/>
    <key>NSAllowsLocalNetworking</key><true/>
  </dict>
</dict></plist>`);
    configureTransportSecurity(plist);
    const bundled = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }));
    expect(bundled).toEqual({
      CFBundleIdentifier: 'app.ether.vela.desktop',
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
