import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  capturesTvRemote,
  guidedTvFocus,
  hasAutonomousFocus,
  isTvFocus,
  offersTvKeyboardPreference,
  menuPressReachesBackHandler,
  receivesRemoteSearch,
  remoteEventSource,
  reportFocusMove,
  reportsFocusMoves,
  reportsPressFocus,
  setTvHostFacts,
  subscribeFocusMoves,
  supportsImperativeNativeProps,
  systemTvFocus,
  tvFocus,
  usesOwnTvKeyboard,
  usesStaticDocumentMotion,
  tvFocusOutline,
} from '../src/tv-focus';

const SKIN_SRC = join(import.meta.dir, '..', 'src');

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

describe('host-supplied TV focus and keyboard facts', () => {
  afterEach(() => {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
  });

  test('a TV can move focus on its own, also when its interface is a web page; a browser cannot', () => {
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false });
    expect(hasAutonomousFocus()).toBe(false);
    setTvHostFacts({ tvFocus: 'none', tvFormFactor: true, tvKeyboard: false });
    expect(hasAutonomousFocus()).toBe(true);
    setTvHostFacts({ tvFocus: 'system', tvKeyboard: true });
    expect(hasAutonomousFocus()).toBe(true);
  });

  test('a TV marks the focused control with an outline outside it, which needs no shadow', () => {
    expect(tvFocusOutline(true, '#fff')).toBeNull();
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true });
    expect(tvFocusOutline(true, '#fff')).toEqual({ outlineColor: '#fff', outlineWidth: 2, outlineStyle: 'solid', outlineOffset: 3 });
    expect(tvFocusOutline(false, '#fff')).toBeNull();
  });

  test('defaults to non-TV with no built-in TV keyboard', () => {
    expect(tvFocus()).toBe('none');
    expect(guidedTvFocus()).toBe(false);
    expect(systemTvFocus()).toBe(false);
    expect(isTvFocus()).toBe(false);
    expect(usesOwnTvKeyboard()).toBe(false);
  });

  test('reports guided TV mode (Android TV, Vega OS)', () => {
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true });
    expect(tvFocus()).toBe('guided');
    expect(guidedTvFocus()).toBe(true);
    expect(systemTvFocus()).toBe(false);
    expect(isTvFocus()).toBe(true);
    expect(usesOwnTvKeyboard()).toBe(true);
  });

  test('distinguishes captured direction edges from guided focus', () => {
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true });
    expect(capturesTvRemote()).toBe(false);
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true, capturedRemote: true });
    expect(capturesTvRemote()).toBe(true);
  });

  test('forwards completed focus moves only from a host declaring the capability', () => {
    const move = { direction: 'down', from: 'player-toggle', to: 'player-info-entry' } as const;
    const received: unknown[] = [];
    const unsubscribe = subscribeFocusMoves(value => received.push(value));
    try {
      setTvHostFacts({ tvFocus: 'guided', tvKeyboard: false });
      expect(reportsFocusMoves()).toBe(false);
      reportFocusMove(move);
      expect(received).toEqual([]);
      setTvHostFacts({ tvFocus: 'guided', tvKeyboard: false, focusMoves: true });
      expect(reportsFocusMoves()).toBe(true);
      reportFocusMove(move);
      expect(received).toEqual([move]);
    } finally {
      unsubscribe();
    }
  });

  test('declares per-press focus, completed focus moves and Menu delivery independently', () => {
    const host = { tvFocus: 'system', tvKeyboard: false } as const;
    setTvHostFacts({ ...host, focusMoves: true });
    expect(reportsPressFocus()).toBe(false);
    expect(menuPressReachesBackHandler()).toBe(false);

    setTvHostFacts({ ...host, pressFocus: true });
    expect(reportsPressFocus()).toBe(true);
    expect(reportsFocusMoves()).toBe(false);
    expect(menuPressReachesBackHandler()).toBe(false);

    setTvHostFacts({ ...host, menuPressReachesBackHandler: true });
    expect(menuPressReachesBackHandler()).toBe(true);
    expect(reportsPressFocus()).toBe(false);
    expect(reportsFocusMoves()).toBe(false);
  });

  test('lets guided hosts opt out of imperative updates without changing the TV focus mode', () => {
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true });
    expect(supportsImperativeNativeProps()).toBe(true);
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true, imperativeNativeProps: false });
    expect(guidedTvFocus()).toBe(true);
    expect(supportsImperativeNativeProps()).toBe(false);
  });

  test('Android hardware navigation uses the remote emitter without enabling TV features', () => {
    expect(remoteEventSource()).toBe('none');
    setTvHostFacts({ tvFocus: 'none', tvKeyboard: false, androidHardwareNavigation: true });
    expect(remoteEventSource()).toBe('android');
    expect(isTvFocus()).toBe(false);
    expect(capturesTvRemote()).toBe(false);
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true, capturedRemote: true });
    expect(remoteEventSource()).toBe('android');
    expect(capturesTvRemote()).toBe(true);
    setTvHostFacts({ tvFocus: 'system', tvKeyboard: false });
    expect(remoteEventSource()).toBe('system');
  });

  test('opts into static document motion by host capability', () => {
    expect(usesStaticDocumentMotion()).toBe(false);
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true, staticDocumentMotion: true });
    expect(usesStaticDocumentMotion()).toBe(true);
  });

  test('keyboard choice and remote Search are independent host capabilities', () => {
    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: false, tvKeyboardPreference: true, remoteSearch: true });
    expect(usesOwnTvKeyboard()).toBe(false);
    expect(offersTvKeyboardPreference()).toBe(true);
    expect(receivesRemoteSearch()).toBe(true);

    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true, tvKeyboardPreference: true, remoteSearch: true });
    expect(usesOwnTvKeyboard()).toBe(true);
    expect(receivesRemoteSearch()).toBe(true);

    setTvHostFacts({ tvFocus: 'guided', tvKeyboard: true });
    expect(usesOwnTvKeyboard()).toBe(true);
    expect(offersTvKeyboardPreference()).toBe(false);
    expect(receivesRemoteSearch()).toBe(false);
  });

  test('reports system TV mode (tvOS)', () => {
    setTvHostFacts({ tvFocus: 'system', tvKeyboard: false });
    expect(tvFocus()).toBe('system');
    expect(guidedTvFocus()).toBe(false);
    expect(systemTvFocus()).toBe(true);
    expect(isTvFocus()).toBe(true);
    expect(usesOwnTvKeyboard()).toBe(false);
  });
});

describe('packages/skin static guard against per-platform TV focus/keyboard branches', () => {
  // Non-focus files that legitimately combine Platform.isTV with Platform.OS for pixel scaling,
  // Android TV's native remote key module, or background playback policy.
  const ALLOWED_TV_OS_FILES = new Set([
    'blocks/look.ts',
    'css.ts',
    'screen/host.tsx',
    'widgets/player/session.ts',
  ]);

  // TV focus and keyboard modules that must read host facts (tv-focus.ts), never Platform.OS.
  const FACT_ONLY_FILES = [
    'tv-reveal.ts',
    'menu-key.ts',
    'blocks/sections.tsx',
    'blocks/listen/search.tsx',
    'blocks/listen/parts.tsx',
    'blocks/listen/rail.tsx',
    'widgets/auth/layout.ts',
    'widgets/common/tv-keyboard-model.ts',
    'widgets/guide/guide-content.tsx',
    'widgets/player/remote.ts',
    'widgets/library/filters.tsx',
    'widgets/media/now-playing-focus.ts',
    'widgets/search/use-search-focus.ts',
    'widgets/search/system-search.ts',
  ];

  test('never names Vega or Kepler platforms inside shared skin source', () => {
    const offenders: string[] = [];
    for (const file of walkTs(SKIN_SRC)) {
      const rel = relative(SKIN_SRC, file).replace(/\\/g, '/');
      if (rel === 'tv-focus.ts') continue;
      const src = readFileSync(file, 'utf8');
      if (/\bPlatform\.OS\b[^;\n]*['"](kepler|vega)['"]/i.test(src) || /['"](kepler|vega)['"][^;\n]*\bPlatform\.OS\b/i.test(src)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('has no TV-mode Platform.OS branches outside the non-focus allowlist', () => {
    const offenders: string[] = [];
    // Matches lines combining positive Platform.isTV (not !Platform.isTV) with a non-web Platform.OS comparison.
    const positiveTv = /(?<!!)Platform\.isTV\b/;
    const nonWebOs = /Platform\.OS\s*[!=]==?\s*['"](?!web['"])[^'"]+['"]/;

    for (const file of walkTs(SKIN_SRC)) {
      const rel = relative(SKIN_SRC, file).replace(/\\/g, '/');
      if (ALLOWED_TV_OS_FILES.has(rel)) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (positiveTv.test(line) && nonWebOs.test(line)) {
          offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  test('focus and keyboard modules do not branch on non-web Platform.OS', () => {
    const offenders: string[] = [];
    const nonWebOs = /Platform\.OS\s*[!=]==?\s*['"](?!web['"])[^'"]+['"]/;
    for (const rel of FACT_ONLY_FILES) {
      const lines = readFileSync(join(SKIN_SRC, rel), 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (nonWebOs.test(line)) {
          offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
