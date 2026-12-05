// The viewer's playback choices, as the player menus and the Settings screen both offer them: the
// streaming cap for each kind of network, autoplay and the still-watching prompt. Both read and write
// the same player settings (core store/player-settings.ts), so a change on one shows on the other.
import { msg, STREAMING_QUALITIES, type PlayerSettingsState, type StreamingQuality, type StreamingSettings } from '@vela/core';

export interface SettingChoice { value: string; label: string }

const STREAMING_LABELS: Record<StreamingQuality, string> = { original: 'player.streaming.original', '1080p': '1080p', '720p': '720p', '480p': '480p' };

export function streamingChoices(): SettingChoice[] {
  return STREAMING_QUALITIES.map(value => ({ value, label: value === 'original' ? msg(STREAMING_LABELS[value]) : STREAMING_LABELS[value] }));
}

/** A TV names the networks by metering: it is rarely on Wi-Fi or mobile data as such. */
export function streamingNetworkName(network: keyof StreamingSettings, tv: boolean): string {
  if (network === 'wifi') return msg(tv ? 'player.streaming.unmetered' : 'player.streaming.wifi');
  return msg(tv ? 'player.streaming.metered' : 'player.streaming.mobile');
}

export function autoplayChoices(): SettingChoice[] {
  return [{ value: 'on', label: msg('player.autoplayOn') }, { value: 'off', label: msg('ui.off') }];
}

export function stillWatchingChoices(): SettingChoice[] {
  return [
    { value: '3', label: msg('player.autoplayAfter', { count: 3 }) },
    { value: '5', label: msg('player.autoplayAfter', { count: 5 }) },
    { value: '0', label: msg('ui.off') },
  ];
}

export function stillWatchingCount(value: string): 0 | 3 | 5 {
  return value === '5' ? 5 : value === '3' ? 3 : 0;
}

export interface PlaybackSettingsActions {
  setStreaming(next: Partial<StreamingSettings>): void;
  setAutoplayNext(on: boolean): void;
  setStillWatchingAfter(count: 0 | 3 | 5): void;
}

export interface SettingRow { id: string; name: string; choices: SettingChoice[]; current: string; enabled: boolean; pick(value: string): void }

export interface SettingsGroup { id: string; title: string; note?: string; rows: SettingRow[] }

type Settings = Pick<PlayerSettingsState, 'streaming' | 'metered' | 'autoplayNext' | 'stillWatchingAfter'>;

/** The Settings screen's groups, in order. A later group (Languages) is appended here. */
export function playbackSettingsGroups(settings: Settings, actions: PlaybackSettingsActions, tv: boolean): SettingsGroup[] {
  const streaming = (network: keyof StreamingSettings): SettingRow => ({
    id: `streaming-${network}`, name: streamingNetworkName(network, tv), choices: streamingChoices(), current: settings.streaming[network], enabled: true,
    pick: value => { if (value !== settings.streaming[network]) actions.setStreaming({ [network]: value as StreamingQuality }); },
  });
  return [
    { id: 'streaming', title: msg('player.streaming'), note: msg(settings.metered ? 'player.streaming.onMobile' : 'player.streaming.nextTitle'),
      rows: [streaming('wifi'), streaming('mobile')] },
    { id: 'episodes', title: msg('ui.episodes'), rows: [
      { id: 'autoplay', name: msg('player.autoplayNext'), choices: autoplayChoices(), current: settings.autoplayNext ? 'on' : 'off', enabled: true,
        pick: value => actions.setAutoplayNext(value === 'on') },
      { id: 'still-watching', name: msg('player.stillWatching'), choices: stillWatchingChoices(), current: String(settings.stillWatchingAfter),
        enabled: settings.autoplayNext, pick: value => actions.setStillWatchingAfter(stillWatchingCount(value)) },
    ] },
  ];
}
