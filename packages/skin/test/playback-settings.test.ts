// The Settings screen's groups: the player menus' own choices, read from and written to the same
// player settings, so a change on either side shows on the other.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PlayerSettings, initialPlayerSettings } from '../../core/src/store/player-settings';
import { StateBox } from '../../core/src/store/state';
import type { VelaState } from '../../core/src/store';
import type { Session } from '../../core/src/store/session';
import { playbackSettingsGroups, type SettingRow } from '../src/widgets/playback-settings';

const store = () => {
  const box = new StateBox({ playerSettings: initialPlayerSettings } as VelaState);
  const settings = new PlayerSettings(box, { setStreamingLimit() {} } as unknown as Session);
  return { box, settings, groups: (tv = false) => playbackSettingsGroups(box.get().playerSettings, settings, tv) };
};
const shown = (rows: SettingRow[]) => rows.map(row => `${row.name}: ${row.choices.map(choice => choice.value === row.current ? `[${choice.label}]` : choice.label).join(' ')}${row.enabled ? '' : ' (off)'}`);

describe('Settings groups', () => {
  test('Streaming quality and Episodes offer the player menus\' choices', () => {
    const groups = store().groups();
    expect(groups.map(group => group.title)).toEqual(['Streaming quality', 'Episodes']);
    expect(shown(groups[0]!.rows)).toEqual([
      'On Wi-Fi: [Original] 1080p 720p 480p',
      'On mobile data: Original 1080p [720p] 480p',
    ]);
    expect(shown(groups[1]!.rows)).toEqual([
      'Autoplay next episode: [On] Off',
      'Are you still watching?: [After 3 episodes] After 5 episodes Off',
    ]);
  });

  test('a TV names the networks by metering, as the player does', () => {
    expect(store().groups(true)[0]!.rows.map(row => row.name)).toEqual(['On unmetered networks', 'On metered networks']);
  });

  test('a choice writes the player setting, and the screen reads it back', () => {
    const { box, groups } = store();
    const pick = (group: number, row: number, value: string) => groups()[group]!.rows[row]!.pick(value);
    pick(0, 0, '720p');
    pick(0, 1, '480p');
    pick(1, 1, '5');
    pick(1, 0, 'off');
    expect(box.get().playerSettings).toMatchObject({ streaming: { wifi: '720p', mobile: '480p' }, autoplayNext: false, stillWatchingAfter: 5 });
    // The still-watching prompt follows autoplay: off while autoplay is off, as in the player.
    expect(shown(groups()[1]!.rows)).toEqual([
      'Autoplay next episode: On [Off]',
      'Are you still watching?: After 3 episodes [After 5 episodes] Off (off)',
    ]);
    pick(1, 0, 'on');
    pick(1, 1, '0');
    expect(box.get().playerSettings).toMatchObject({ autoplayNext: true, stillWatchingAfter: 0 });
  });

  test('a change made in the player shows on the screen', () => {
    const { settings, groups } = store();
    settings.setStreaming({ wifi: '1080p' });
    expect(groups()[0]!.rows[0]!.current).toBe('1080p');
  });

  test('the screen is the same on every host, and shares the player menus\' definitions', () => {
    const src = join(import.meta.dir, '../src/widgets');
    for (const file of ['settings.tsx', 'playback-settings.ts']) expect(readFileSync(join(src, file), 'utf8'), file).not.toMatch(/\bPlatform\b/);
    const menus = readFileSync(join(src, 'player/menus.tsx'), 'utf8');
    expect(menus).toContain("from '../playback-settings'");
    expect(menus).not.toContain("'player.autoplayAfter'");
    // A chosen chip is filled in ink, so a TV marks focus with an outline outside it, not a shadow.
    expect(readFileSync(join(src, '../blocks/sound/controls.tsx'), 'utf8')).toContain('tvFocusOutline(state.focus && !disabled');
  });
});
