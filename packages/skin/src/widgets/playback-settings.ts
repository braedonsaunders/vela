// The viewer's playback choices, as the player menus and the Settings screen both offer them: the
// streaming cap for each kind of network, autoplay and the still-watching prompt. Both read and write
// the same player settings (core store/player-settings.ts), so a change on one shows on the other.
import { msg, SEEK_STEP_SECONDS, SKIP_MODES, STREAMING_QUALITIES, UP_NEXT_SECONDS, type EpisodeSpoilerSettings, type PlaybackChoices, type PlayerSettingsState, type StreamingQuality, type StreamingSettings } from '@vela/core';

export interface SettingChoice { value: string; label: string }

const STREAMING_LABELS: Record<StreamingQuality, string> = { original: 'player.streaming.original', '2160p': '4K', '1440p': '1440p', '1080p': '1080p', '720p': '720p', '480p': '480p', '360p': '360p', '240p': '240p', '144p': '144p' };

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
  setPlaybackChoice<K extends keyof PlaybackChoices>(key: K, value: PlaybackChoices[K]): void;
  setEpisodeSpoiler(key: keyof EpisodeSpoilerSettings, value: boolean): void;
}

export interface SettingRow { id: string; name: string; note?: string; choices: SettingChoice[]; current: string; enabled: boolean; pick(value: string): void }

export function videoUpscalingRow(enabled: boolean | null | undefined, pick: (enabled: boolean) => void, available = true): SettingRow | undefined {
  if (enabled == null) return undefined;
  return {
    id: 'aiUpscaling', name: msg('player.aiUpscaling'), current: enabled ? 'on' : 'off', enabled: available,
    note: msg('player.aiUpscalingBattery'),
    choices: [{ value: 'off', label: msg('ui.off') }, { value: 'on', label: msg('ui.on') }],
    pick: value => {
      if (available && (value === 'on' || value === 'off') && (value === 'on') !== enabled) pick(value === 'on');
    },
  };
}

export function automaticPictureInPictureRow(enabled: boolean | null, pending: boolean, pick: (value: boolean) => void): SettingRow | undefined {
  if (enabled === null) return;
  return {
    id: 'automatic-picture-in-picture', name: msg('player.automaticPictureInPicture'),
    current: enabled ? 'on' : 'off', enabled: !pending,
    choices: [{ value: 'off', label: msg('ui.off') }, { value: 'on', label: msg('ui.on') }],
    pick: value => { if (!pending && (value === 'on' || value === 'off') && (value === 'on') !== enabled) pick(value === 'on'); },
  };
}

export interface SettingsGroup { id: string; title: string; note?: string; rows: SettingRow[] }

export interface DisplayMatchingChoices {
  matchFrameRate: boolean;
  matchDynamicRange: boolean;
}

export type DisplayMatchingPreference = keyof DisplayMatchingChoices;

export interface DisplayMatchingSettings {
  choices?: DisplayMatchingChoices;
  pending: boolean;
  error: boolean;
  pick(key: DisplayMatchingPreference, enabled: boolean): void;
}

const displayMatchingKeys = ['matchFrameRate', 'matchDynamicRange'] as const;

type Settings = PlaybackChoices & Pick<PlayerSettingsState, 'streaming' | 'metered' | 'autoplayNext' | 'stillWatchingAfter' | 'episodeSpoilers'>;
type SetPlaybackChoice = PlaybackSettingsActions['setPlaybackChoice'];

function playbackRow<K extends keyof PlaybackChoices>(
  id: K, name: string, current: PlaybackChoices[K], options: readonly PlaybackChoices[K][],
  label: (value: PlaybackChoices[K]) => string, setChoice: SetPlaybackChoice, enabled = true,
): SettingRow {
  return {
    id, name: msg(name), current: String(current), enabled,
    choices: options.map(value => ({ value: String(value), label: label(value) })),
    pick: value => {
      const option = options.find(candidate => String(candidate) === value);
      if (option !== undefined && enabled) setChoice(id, option);
    },
  };
}

const secondsLabel = (seconds: number) => msg('player.secondsOption', { seconds });

export function playbackChoiceRows(choices: PlaybackChoices, setChoice: SetPlaybackChoice): SettingRow[] {
  const modeLabel = (mode: PlaybackChoices['skipIntro']) => msg(`player.skipMode.${mode}`);
  return [
    playbackRow('skipIntro', 'player.skipIntro', choices.skipIntro, SKIP_MODES, modeLabel, setChoice),
    playbackRow('skipCredits', 'player.skipCredits', choices.skipCredits, SKIP_MODES, modeLabel, setChoice),
    playbackRow('skipRecap', 'player.skipRecap', choices.skipRecap, SKIP_MODES, modeLabel, setChoice),
    playbackRow('skipPreview', 'player.skipPreview', choices.skipPreview, SKIP_MODES, modeLabel, setChoice),
    playbackRow('seekBack', 'player.backStep', choices.seekBack, SEEK_STEP_SECONDS, secondsLabel, setChoice),
    playbackRow('seekForward', 'player.forwardStep', choices.seekForward, SEEK_STEP_SECONDS, secondsLabel, setChoice),
  ];
}

export function upNextCountdownRow(choices: PlaybackChoices, setChoice: SetPlaybackChoice, autoplay: boolean): SettingRow {
  return playbackRow('upNextSeconds', 'player.upNextCountdown', choices.upNextSeconds, UP_NEXT_SECONDS, secondsLabel, setChoice, autoplay);
}

const spoilerKeys = ['hideEpisodeStills', 'hideEpisodeSummaries', 'hideEpisodeNames'] as const;

/** The Settings screen's groups, in order. A later group (Languages) is appended here. */
export function playbackSettingsGroups(settings: Settings, actions: PlaybackSettingsActions, tv: boolean, surface?: DisplayMatchingSettings | 'player', upscaling?: SettingRow, automaticPiP?: SettingRow): SettingsGroup[] {
  const displayMatching = surface === 'player' ? undefined : surface;
  const streaming = (network: keyof StreamingSettings): SettingRow => ({
    id: `streaming-${network}`, name: streamingNetworkName(network, tv), choices: streamingChoices(), current: settings.streaming[network], enabled: true,
    pick: value => { if (value !== settings.streaming[network]) actions.setStreaming({ [network]: value as StreamingQuality }); },
  });
  const setChoice: SetPlaybackChoice = (key, value) => actions.setPlaybackChoice(key, value);
  const toggleChoices = [{ value: 'off', label: msg('ui.off') }, { value: 'on', label: msg('ui.on') }];
  const groups: SettingsGroup[] = [
    { id: 'streaming', title: msg('player.streaming'), note: msg(settings.metered ? 'player.streaming.onMobile' : 'player.streaming.nextTitle'),
      rows: [streaming('wifi'), streaming('mobile')] },
    { id: 'episodes', title: msg('ui.episodes'), rows: [
      { id: 'autoplay', name: msg('player.autoplayNext'), choices: autoplayChoices(), current: settings.autoplayNext ? 'on' : 'off', enabled: true,
        pick: value => actions.setAutoplayNext(value === 'on') },
      { id: 'still-watching', name: msg('player.stillWatching'), choices: stillWatchingChoices(), current: String(settings.stillWatchingAfter),
        enabled: settings.autoplayNext, pick: value => actions.setStillWatchingAfter(stillWatchingCount(value)) },
    ] },
    { id: 'playback', title: msg('ui.playback'),
      note: displayMatching?.error ? msg('player.displayMatchingError') : displayMatching?.choices ? msg('player.displayMatchingNextTitle') : undefined,
      rows: [
      ...(upscaling ? [upscaling] : []),
      ...(automaticPiP ? [automaticPiP] : []),
      ...playbackChoiceRows(settings, setChoice),
      upNextCountdownRow(settings, setChoice, settings.autoplayNext),
      { id: 'showCastWhenPaused', name: msg('player.showCastWhenPaused'), choices: toggleChoices,
        current: settings.showCastWhenPaused ? 'on' : 'off', enabled: true, pick: value => setChoice('showCastWhenPaused', value === 'on') },
      ...displayMatchingKeys.flatMap(id => {
        if (!displayMatching?.choices) return [];
        return [{
          id, name: msg(`player.${id}`), current: displayMatching.choices[id] ? 'on' : 'off',
          choices: toggleChoices, enabled: !displayMatching.pending,
          pick: (value: string) => {
            if (!displayMatching.pending && (value === 'on' || value === 'off')) displayMatching.pick(id, value === 'on');
          },
        }];
      }),
    ] },
    { id: 'spoilers', title: msg('ui.spoilers'), rows: spoilerKeys.map(id => ({
      id, name: msg(`ui.${id}`), choices: toggleChoices, current: settings.episodeSpoilers[id] ? 'on' : 'off', enabled: true,
      pick: value => actions.setEpisodeSpoiler(id, value === 'on'),
    })) },
  ];
  if (surface !== 'player') return groups;
  return groups.filter(group => group.id !== 'spoilers').map(group => ({
    ...group, rows: group.rows.filter(row => row.id !== 'showCastWhenPaused'),
  }));
}
