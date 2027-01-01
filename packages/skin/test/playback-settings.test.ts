// The Settings screen's groups: the player menus' own choices, read from and written to the same
// player settings, so a change on either side shows on the other.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PlayerSettings, initialPlayerSettings } from '../../core/src/store/player-settings';
import { StateBox } from '../../core/src/store/state';
import type { VelaState } from '../../core/src/store';
import type { Session } from '../../core/src/store/session';
import { automaticPictureInPictureRow, playbackSettingsGroups, videoUpscalingRow, type SettingRow } from '../src/widgets/playback-settings';

const store = () => {
  const box = new StateBox({ playerSettings: initialPlayerSettings } as VelaState);
  const settings = new PlayerSettings(box, { setStreamingLimit() {} } as unknown as Session);
  return { box, settings, groups: (tv = false) => playbackSettingsGroups(box.get().playerSettings, settings, tv) };
};
const shown = (rows: SettingRow[]) => rows.map(row => `${row.name}: ${row.choices.map(choice => choice.value === row.current ? `[${choice.label}]` : choice.label).join(' ')}${row.enabled ? '' : ' (off)'}`);

describe('Settings groups', () => {
  test('Settings offers the player menus\' choices', () => {
    const groups = store().groups();
    expect(groups.map(group => group.title)).toEqual(['Streaming quality', 'Episodes', 'Playback', 'Spoilers']);
    expect(shown(groups[0]!.rows)).toEqual([
      'On Wi-Fi: [Original] 4K 1440p 1080p 720p 480p 360p 240p 144p',
      'On mobile data: Original 4K 1440p 1080p [720p] 480p 360p 240p 144p',
    ]);
    expect(shown(groups[1]!.rows)).toEqual([
      'Autoplay next episode: [On] Off',
      'Are you still watching?: [After 3 episodes] After 5 episodes Off',
    ]);
    expect(shown(groups[2]!.rows)).toEqual([
      'Skip intro: [Button] Automatic Off',
      'Skip credits: [Button] Automatic Off',
      'Skip recap: [Button] Automatic Off',
      'Skip preview: [Button] Automatic Off',
      'Back step: 5 s [10 s] 15 s 30 s',
      'Forward step: 5 s [10 s] 15 s 30 s',
      'Up Next countdown: 5 s [10 s] 20 s 30 s',
      'Show cast when paused: Off [On]',
    ]);
    expect(groups[3]!.rows.map(row => row.current)).toEqual(['off', 'off', 'off']);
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
    const { box, settings, groups } = store();
    settings.setStreaming({ wifi: '1080p' });
    settings.setPlaybackChoice('seekForward', 30);
    settings.setPlaybackChoice('skipRecap', 'automatic');
    expect(groups()[2]!.rows.find(row => row.id === 'skipRecap')!.current).toBe('automatic');
    groups()[2]!.rows.find(row => row.id === 'skipPreview')!.pick('off');
    expect(box.get().playerSettings.skipPreview).toBe('off');
    expect(groups()[0]!.rows[0]!.current).toBe('1080p');
    expect(groups()[2]!.rows.find(row => row.id === 'seekForward')!.current).toBe('30');
    groups()[2]!.rows.find(row => row.id === 'seekBack')!.pick('15');
    groups()[3]!.rows.find(row => row.id === 'hideEpisodeNames')!.pick('on');
    expect(box.get().playerSettings).toMatchObject({ seekBack: 15, episodeSpoilers: { hideEpisodeNames: true } });
    settings.setAutoplayNext(false);
    const countdown = groups()[2]!.rows.find(row => row.id === 'upNextSeconds')!;
    expect(countdown.enabled).toBe(false);
    countdown.pick('20');
    expect(box.get().playerSettings.upNextSeconds).toBe(10);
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

test('the player shares the eleven playback rows and their dependencies with Settings', () => {
  const { box, settings, groups } = store();
  const player = () => playbackSettingsGroups(box.get().playerSettings, settings, false, 'player').flatMap(group => group.rows);
  expect(player().map(row => row.id)).toEqual(['streaming-wifi', 'streaming-mobile', 'autoplay', 'still-watching',
    'skipIntro', 'skipCredits', 'skipRecap', 'skipPreview', 'seekBack', 'seekForward', 'upNextSeconds']);
  player().find(row => row.id === 'autoplay')!.pick('off');
  expect(groups()[1]!.rows[0]!.current).toBe('off');
  expect(player().filter(row => !row.enabled).map(row => row.id)).toEqual(['still-watching', 'upNextSeconds']);
  groups()[2]!.rows[0]!.pick('automatic');
  expect(player().find(row => row.id === 'skipIntro')!.current).toBe('automatic');
});

test('Settings shows the battery note and opt-in choice only after the host reports support', () => {
  const { box, settings } = store();
  const playbackRows = (preference: boolean | null | undefined) =>
    playbackSettingsGroups(box.get().playerSettings, settings, false, undefined, videoUpscalingRow(preference, () => {}))
      .find(group => group.id === 'playback')!.rows;
  for (const unavailable of [null, undefined]) {
    expect(playbackRows(unavailable).some(row => row.id === 'aiUpscaling')).toBe(false);
  }
  expect(playbackRows(false).find(row => row.id === 'aiUpscaling')).toMatchObject({
    name: 'AI video upscaling', note: 'May use more battery.', current: 'off',
  });
  expect(playbackRows(true).find(row => row.id === 'aiUpscaling')?.current).toBe('on');
});

test('AI video upscaling writes only a changed choice', () => {
  const picked: boolean[] = [];
  const pick = (enabled: boolean) => picked.push(enabled);
  expect(videoUpscalingRow(null, pick)).toBeUndefined();
  expect(videoUpscalingRow(undefined, pick)).toBeUndefined();
  const row = videoUpscalingRow(false, pick)!;
  expect(row).toMatchObject({ name: 'AI video upscaling', current: 'off', enabled: true });
  row.pick('720p');
  row.pick('off');
  videoUpscalingRow(false, pick, false)!.pick('on');
  row.pick('on');
  videoUpscalingRow(true, pick)!.pick('off');
  expect(picked).toEqual([true, false]);
});

test('automatic PiP is a separate playback setting on hosts that support it', () => {
  const values: boolean[] = [];
  const save = (value: boolean) => values.push(value);
  expect(automaticPictureInPictureRow(null, false, save)).toBeUndefined();
  const on = automaticPictureInPictureRow(true, false, save)!;
  expect(on.name).toBe('Picture in picture when leaving Vela');
  on.pick('unknown');
  on.pick('on');
  on.pick('off');
  automaticPictureInPictureRow(false, true, save)?.pick('on');
  expect(values).toEqual([false]);
  automaticPictureInPictureRow(false, false, save)?.pick('on');
  expect(values).toEqual([false, true]);
});
