// The four player menus: subtitles (with their appearance where the engine draws the text),
// audio, quality (grouped by resolution, each by its bitrate and what it needs, with the info
// card's switch) and speed. Items the engine cannot switch to right now stay listed, dimmed.
import { SubtitleSearch, SubtitleSearchEntry } from './subtitle-search';
import { clock, msg, number, sleepLeftMs, type StreamingQuality, type StreamingSettings } from '@vela/core';
import type { GestureResponderEvent } from 'react-native';
import { useEffect } from 'react';
import { useState, type ReactNode } from 'react';
import type { CommandInput, PlayerChromeState } from './context';
import type { PlayerLook } from './look';
import { ChoiceRow, MenuHeading, MenuRule, MenuSection, SegmentRow, VersionChoiceRow } from './menu';
import { adaptiveUnavailableNote, autoSelectionReasonText, automaticQualityCommand, automaticQualitySelected, nextSubtitleOffset, qualityRowState, type PlayerView, type QualityOption } from './present';
import type { PlaybackPlan } from '@vela/player-api';
import { convertedFrom, playingElsewhere, versionIsUnavailable, versionLabel, versionMenuChips, versionMenuGroups, versionRowStatus, versionStereoLabel } from '../versions';
import { autoplayChoices, playbackChoiceRows, stillWatchingChoices, stillWatchingCount, streamingChoices, streamingNetworkName, upNextCountdownRow, videoUpscalingRow, type SettingRow } from '../playback-settings';

export type MenuName = 'subtitles' | 'audio' | 'quality' | 'speed' | 'sleep';

interface Props {
  look: PlayerLook;
  view: PlayerView;
  /** Nothing can change: the session is busy or has ended. */
  blocked: boolean;
  send(command: CommandInput): void;
}

const STANDARD_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const SUBTITLE_SETTINGS = [
  {
    setting: 'subtitleSize',
    name: 'player.subtitleSize',
    values: ['small', 'medium', 'large', 'xl'],
    label: (v: string) => `player.size.${v}`,
  },
  {
    setting: 'subtitleBackground',
    name: 'player.subtitleBackground',
    values: ['none', 'shadow', 'box'],
    label: (v: string) => `player.background.${v}`,
  },
  {
    setting: 'subtitleColor',
    name: 'player.subtitleColor',
    values: ['white', 'yellow'],
    label: (v: string) => `player.color.${v}`,
  },
  {
    setting: 'subtitlePosition',
    name: 'player.subtitlePosition',
    values: ['bottom', 'raised'],
    label: (v: string) => `player.position.${v}`,
  },
] as const;

/** A plugin overlay's switch, as the subtitles menu lists it (surfaces/player.tsx). */
interface OverlayChoice { id: string; label: string; on: boolean; toggle(): void }

export function SubtitlesMenu({ look, view, blocked, send, overlays }: Props & { overlays?: OverlayChoice[] }) {
  const [searching, setSearching] = useState(false);
  const off = view.subtitleId === '' && view.pendingSubtitleId === '';
  const appearance = view.subtitleLook;
  if (searching) return <SubtitleSearch look={look} blocked={blocked} send={send} onClose={() => setSearching(false)} />;
  return (
    <>
      <ChoiceRow
        look={look}
        name={msg('ui.off')}
        selected={off}
        enabled={!blocked}
        testID="player-cc-off"
        onChoose={() => { if (!off) send({ type: 'subtitle', trackId: null }); }}
      />
      {view.subtitles.map(track => (
        <ChoiceRow
          key={track.id}
          look={look}
          name={track.name}
          detail={track.detail}
          enabled={!blocked}
          selected={view.subtitleId === track.id}
          pending={view.pendingSubtitleId === track.id}
          onChoose={() => {
            if (view.pendingSubtitleId !== track.id && (view.subtitleId !== track.id || view.subtitleError))
              send({ type: 'subtitle', trackId: track.id });
          }}
        />
      ))}
      <SubtitleSearchEntry look={look} enabled={!blocked} onOpen={() => setSearching(true)} />
      {view.subtitleError ? <MenuHeading look={look} text={view.subtitleError} /> : null}
      {view.subtitleOffset !== null && view.subtitleId !== '' ? (
        <SubtitleDelay look={look} offset={view.subtitleOffset} blocked={blocked} send={send} />
      ) : null}
      {appearance && view.subtitleId !== '' ? (
        <>
          <MenuRule look={look} />
          {SUBTITLE_SETTINGS.map(({ setting, name, values, label }) => (
            <SegmentRow
              key={setting}
              look={look}
              name={msg(name)}
              enabled={!blocked}
              current={appearance[settingKey(setting)]}
              options={values.map(value => ({ value, label: msg(label(value)) }))}
              onPick={value => send({ type: 'subtitleStyle', value: `${setting}=${value}` })}
            />
          ))}
        </>
      ) : null}
      {overlays?.length ? (
        <>
          {/* Every plugin overlay can be switched off here (on screen over the picture). */}
          <MenuRule look={look} />
          <MenuHeading look={look} text={msg('player.onScreen')} />
          {overlays.map(overlay => (
            <ChoiceRow key={overlay.id} look={look} name={overlay.label} selected={overlay.on} enabled testID={`player-overlay-switch-${overlay.id}`}
              onChoose={overlay.toggle} />
          ))}
        </>
      ) : null}
    </>
  );
}

const DELAY_STEPS = ['-0.5', '-0.1', '0', '+0.1', '+0.5'] as const;

function SubtitleDelay({ look, offset, blocked, send }: { look: PlayerLook; offset: number; blocked: boolean; send: Props['send'] }) {
  const shown = `${offset > 0 ? '+' : ''}${number(offset, { minimumFractionDigits: 1, maximumFractionDigits: 3 })} s`;
  return (
    <>
      <MenuRule look={look} />
      <SegmentRow
        look={look}
        name={msg('player.subtitleDelay', { value: shown })}
        enabled={!blocked}
        current=""
        options={DELAY_STEPS.map(step => ({ value: step, label: step === '0' ? msg('player.subtitleDelayReset') : `${step} s` }))}
        onPick={step => send({ type: 'subtitleStyle', value: `subtitleOffset=${nextSubtitleOffset(offset, step)}` })}
      />
    </>
  );
}

function settingKey(setting: (typeof SUBTITLE_SETTINGS)[number]['setting']) {
  const keys = {
    subtitleSize: 'size',
    subtitleBackground: 'background',
    subtitleColor: 'color',
    subtitlePosition: 'position',
  } as const;
  return keys[setting];
}

/** Delivery choices an engine may honour, with their values in menu order. */
const OUTPUT_SETTINGS: Record<string, readonly string[]> = {
  surround: ['lossless', 'compatible'],
  passthrough: ['auto', 'off'],
  immersive: ['on', 'off'],
  speakerLayout: ['5.1.2', '5.1.4', '7.1.2', '7.1.4', '9.1.6'],
  dolbyVision: ['auto', 'base-layer'],
};

function outputLabel(name: string, value: string): string {
  return name === 'speakerLayout' ? value : msg(`player.output.${name}.${value}`);
}

/** The engine's delivery choices (surround, passthrough, Atmos rendering, speakers, Dolby Vision); none when it has none. */
function OutputSettings({ look, view, blocked, send }: Props) {
  const settings = view.output.filter(({ name }) => OUTPUT_SETTINGS[name]);
  if (!settings.length) return null;
  return (
    <>
      <MenuRule look={look} />
      <MenuHeading look={look} text={msg('player.output')} />
      {settings.map(({ name, value }) => (
        <SegmentRow
          key={name}
          look={look}
          name={msg(`player.output.${name}`)}
          enabled={!blocked}
          current={value}
          options={OUTPUT_SETTINGS[name].map(option => ({ value: option, label: outputLabel(name, option) }))}
          onPick={next => { if (next !== value) send({ type: 'outputPreference', value: `${name}=${next}` }); }}
        />
      ))}
    </>
  );
}

export function AudioMenu({ look, view, blocked, send }: Props) {
  if (!view.audio.length) {
    return (
      <>
        <ChoiceRow look={look} name={msg('player.audioDefault')} selected enabled={false} onChoose={() => undefined} />
        <OutputSettings look={look} view={view} blocked={blocked} send={send} />
      </>
    );
  }
  return (
    <>
      {view.audio.map(track => (
        <ChoiceRow
          key={track.id}
          look={look}
          name={track.name}
          detail={track.detail}
          enabled={!blocked}
          selected={view.audioId === track.id}
          pending={view.pendingAudioId === track.id}
          onChoose={() => { if (view.audioId !== track.id && view.pendingAudioId !== track.id) send({ type: 'audio', trackId: track.id }); }}
        />
      ))}
      <OutputSettings look={look} view={view} blocked={blocked} send={send} />
    </>
  );
}

interface QualityProps extends Props {
  playbackChoices?: PlayerChromeState['playbackChoices'];
  setPlaybackChoice?: PlayerChromeState['setPlaybackChoice'];
  plan: PlaybackPlan | null;
  streaming?: PlayerChromeState['streaming'];
  autoplay?: PlayerChromeState['autoplay'];
  pendingQualityId?: string;
  pendingVersionId?: string;
  versionMessage: string;
  switchVersion(id: string): void;
  useAutomaticVersion?(): void;
  info: boolean;
  onInfo(event: GestureResponderEvent): void;
}

export function qualityMenuRows({ look, view, plan, blocked, send, switchVersion, pendingVersionId, versionMessage, useAutomaticVersion, info, onInfo, pendingQualityId, streaming, autoplay, playbackChoices, setPlaybackChoice }: QualityProps): ReactNode[] {
  // Release changes go through the server and can replace a stuck engine path.
  const canChangeVersion = !!plan && !view.ended && !pendingVersionId;
  const groups = versionMenuGroups(plan?.versions, view.qualities);
  const selectedVersionId = plan?.selectedVersionId;
  const hasVersions = groups.versions.length > 1;
  const originals = groups.converted.filter(option => option.original);
  const converted = groups.converted.filter(option => !option.original);
  const qualityRow = (option: QualityOption) => {
    const originalQuality = hasVersions && option.original;
    const row = qualityRowState(view, option, blocked, pendingQualityId);
    return <ChoiceRow
      key={option.id}
      look={look}
      name={originalQuality ? msg('player.quality.original') : option.original
        ? [option.resolution, option.traits].filter(Boolean).join(' · ') : option.resolution}
      detail={option.disabledReason || (blocked ? msg('player.qualityUnavailable') : '') ||
        (originalQuality ? msg('player.quality.noConversion') :
          [option.original ? '' : option.traits, option.rate, row.selected ? view.qualityCap : '', hasVersions ? '' : option.needs].filter(Boolean).join(' · '))}
      selected={row.selected}
      pending={row.pending}
      enabled={row.enabled}
      onChoose={() => { if (row.command) send(row.command); }}
    />;
  };
  const serverStream = view.serverStream;
  const qualityRows = [
    ...(hasVersions ? originals.map(qualityRow) : []),
    view.qualityAuto ? (
      <ChoiceRow key="auto" look={look}
        name={hasVersions ? msg('player.quality.automatic') : msg('player.auto')}
        detail={blocked ? msg('player.qualityUnavailable') : view.lockedQuality ? '' : view.quality}
        selected={automaticQualitySelected(view)}
        pending={pendingQualityId === 'auto' || (!!view.qualityAutoId && pendingQualityId === view.qualityAutoId)}
        enabled={!blocked}
        testID="player-quality-auto"
        // The engine's own choice (null), or the plan's adaptive path a native player adapts across.
        onChoose={() => {
          const command = automaticQualityCommand(view, blocked, pendingQualityId);
          if (command) send(command);
        }}
      />
    ) : null,
    ...(hasVersions ? converted : groups.converted).map(qualityRow),
    serverStream ? <ChoiceRow key={serverStream.choice} look={look} name={msg('player.quality.plexStream')}
      selected={serverStream.selected} pending={pendingQualityId === serverStream.choice}
      enabled={!blocked && !pendingQualityId && !pendingVersionId}
      onChoose={() => { if (!serverStream.selected) send({ type: 'quality', renditionId: serverStream.choice }); }} /> : null,
  ];
  const source = convertedFrom(groups.versions, selectedVersionId, view.playingLabel);
  const elsewhere = playingElsewhere(groups.versions, view.playingVersionId, view.playingLabel);
  const autoReason = autoSelectionReasonText(plan?.autoSelectionReason);
  const upscalingChoice = view.output.find(choice => choice.name === 'aiUpscaling');
  const upscaling = videoUpscalingRow(upscalingChoice && upscalingChoice.value === 'on',
    enabled => send({ type: 'outputPreference', value: `aiUpscaling=${enabled ? 'on' : 'off'}` }), !blocked);
  const adaptiveReason = adaptiveUnavailableNote(plan);
  const convertedTitle = source ? msg('player.quality.convertedFrom', { version: source }) : msg('player.quality.convertedFromCurrent');
  const hasConversions = view.qualityAuto || converted.length > 0 || !!serverStream;
  const showQuality = hasVersions && (hasConversions || originals.length > 0);
  return [
    view.qualityExplanation ? <MenuHeading key="playing-quality-explanation" look={look} text={view.qualityExplanation} /> : null,
    autoReason ? <MenuHeading key="source-selection-reason" look={look} text={autoReason} /> : null,
    useAutomaticVersion ? <ChoiceRow key="use-auto-version" look={look} name={msg('player.version.useAutomatic')}
      selected={false} enabled={canChangeVersion} onChoose={useAutomaticVersion} testID="player-use-automatic-version" /> : null,
    hasVersions ? <MenuSection key="versions" look={look} title={msg('player.versions')}>
      {groups.versions.map(version => {
        const unavailable = versionIsUnavailable(version);
        return <VersionChoiceRow key={`version:${version.id}`} look={look} name={versionLabel(version)}
          chips={versionMenuChips(version)} stereoLabel={versionStereoLabel(version)}
          status={versionRowStatus(version, view.playingVersionId)} unavailable={unavailable}
          selected={version.id === selectedVersionId} pending={version.id === pendingVersionId}
          enabled={canChangeVersion && !unavailable}
          onChoose={() => { if (version.id !== selectedVersionId) switchVersion(version.id); }} />;
      })}
      {elsewhere ? <MenuHeading look={look} text={elsewhere} /> : null}
      {versionMessage ? <MenuHeading look={look} text={versionMessage} /> : null}
    </MenuSection> : null,
    showQuality ? <MenuRule key="quality-divider" look={look} /> : null,
    // Why the playing path cannot adapt by itself (Ether 0.3.25 path.adaptiveUnavailable), above the qualities to pick from.
    adaptiveReason ? <MenuHeading key="adaptive-unavailable" look={look} text={adaptiveReason} /> : null,
    ...(showQuality ? [
      <MenuSection key="quality" look={look} title={hasConversions ? convertedTitle : msg('player.quality.title')}>{qualityRows}</MenuSection>,
    ] : qualityRows),
    !view.qualities.length && !view.qualityAuto && !serverStream ? (
      <ChoiceRow key="current" look={look} name={view.quality || view.path} selected enabled={false} onChoose={() => undefined} />
    ) : null,
    ...(upscaling ? [<PlayerSettingRow key={upscaling.id} look={look} row={upscaling} />] : []),
    ...(streaming ? [<MenuRule key="streaming-divider" look={look} />, <StreamingSettingsRows key="streaming" look={look} streaming={streaming} />] : []),
    ...(autoplay ? [<MenuRule key="autoplay-divider" look={look} />,
      <AutoplaySettingsRows key="autoplay" look={look} autoplay={autoplay} choices={playbackChoices} setChoice={setPlaybackChoice} />] : []),
    ...(playbackChoices && setPlaybackChoice ? [
      <PlaybackChoiceRows key="playback-choices" look={look} choices={playbackChoices} setChoice={setPlaybackChoice} />,
    ] : []),
    <MenuRule key="info-divider" look={look} />,
    <ChoiceRow
      key="info"
      look={look}
      name={msg('player.info')}
      detail={look.tv ? '' : 'I'}
      selected={info}
      enabled
      preservePointerFocus
      onChoose={onInfo}
      testID="player-info-toggle"
    />,
  ];
}

/** The streaming cap for each network type, applied from the next start. */
function StreamingSettingsRows({ look, streaming }: { look: PlayerLook; streaming: NonNullable<PlayerChromeState['streaming']> }) {
  const options = streamingChoices();
  const pick = (network: keyof StreamingSettings) => (value: string) => {
    if (value !== streaming.settings[network]) streaming.set({ [network]: value as StreamingQuality });
  };
  return (
    <>
      <MenuHeading look={look} text={msg('player.streaming')} />
      <SegmentRow look={look} name={streamingNetworkName('wifi', look.tv)} enabled
        current={streaming.settings.wifi} options={options} onPick={pick('wifi')} />
      <SegmentRow look={look} name={streamingNetworkName('mobile', look.tv)} enabled
        current={streaming.settings.mobile} options={options} onPick={pick('mobile')} />
      <MenuHeading look={look} text={msg(streaming.metered ? 'player.streaming.onMobile' : 'player.streaming.nextTitle')} />
    </>
  );
}

type ChoiceProps = {
  look: PlayerLook;
  choices: NonNullable<PlayerChromeState['playbackChoices']>;
  setChoice: NonNullable<PlayerChromeState['setPlaybackChoice']>;
};

function PlayerSettingRow({ look, row }: { look: PlayerLook; row: SettingRow }) {
  return <SegmentRow look={look} name={row.name} enabled={row.enabled} current={row.current} options={row.choices} onPick={row.pick} />;
}

function PlaybackChoiceRows({ look, choices, setChoice }: ChoiceProps) {
  return (
    <>
      <MenuRule look={look} />
      {playbackChoiceRows(choices, setChoice).map(row => <PlayerSettingRow key={row.id} look={look} row={row} />)}
    </>
  );
}

function AutoplaySettingsRows({ look, autoplay, choices, setChoice }: Pick<ChoiceProps, 'look'> & Partial<Omit<ChoiceProps, 'look'>> & { autoplay: NonNullable<PlayerChromeState['autoplay']> }) {
  return (
    <>
      <SegmentRow look={look} name={msg('player.autoplayNext')} enabled current={autoplay.enabled ? 'on' : 'off'}
        options={autoplayChoices()}
        onPick={value => autoplay.setEnabled(value === 'on')} />
      {choices && setChoice ? <PlayerSettingRow look={look} row={upNextCountdownRow(choices, setChoice, autoplay.enabled)} /> : null}
      <SegmentRow look={look} name={msg('player.stillWatching')} enabled={autoplay.enabled}
        current={String(autoplay.promptAfter)} options={stillWatchingChoices()} onPick={value => autoplay.setPromptAfter(stillWatchingCount(value))} />
    </>
  );
}

const SLEEP_MINUTES = [15, 30, 60];

/** The sleep timer: off, after some minutes, or at the end of what plays. The running timer shows what is left. */
export function SleepMenu({ look, sleep, episode }: { look: PlayerLook; sleep: NonNullable<PlayerChromeState['sleep']>; episode: boolean }) {
  const { value } = sleep;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (value.mode !== 'timer') return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [value.mode]);
  const left = clock(Math.ceil(sleepLeftMs(value, now) / 1000));
  const minutes = value.mode === 'timer' ? value.minutes : 0;
  return (
    <>
      <ChoiceRow look={look} name={msg('player.sleep.off')} selected={value.mode === 'off'} enabled onChoose={() => sleep.set('off')} testID="player-sleep-off" />
      {SLEEP_MINUTES.map(count => (
        <ChoiceRow key={count} look={look} name={msg('player.sleep.minutes', { count: number(count) })}
          detail={value.mode === 'timer' && minutes === count ? msg('player.sleep.in', { time: left }) : ''}
          selected={value.mode === 'timer' && minutes === count} enabled onChoose={() => sleep.set('timer', count)} testID={`player-sleep-${count}`} />
      ))}
      <ChoiceRow look={look} name={msg(episode ? 'player.sleep.episode' : 'player.sleep.title')}
        detail={value.mode === 'item' ? msg('player.sleep.atEnd') : ''}
        selected={value.mode === 'item'} enabled onChoose={() => sleep.set('item')} testID="player-sleep-end" />
    </>
  );
}

export function SpeedMenu({ look, view, blocked, send }: Props) {
  const live = view.speeds.length > 0;
  const speeds = live ? view.speeds : STANDARD_SPEEDS;
  return (
    <>
      {speeds.map(rate => (
        <ChoiceRow
          key={rate}
          look={look}
          name={`${number(rate, { maximumFractionDigits: 2 })}×`}
          detail={rate === 1 ? msg('player.normal') : ''}
          selected={live ? view.speed === rate : rate === 1}
          enabled={live && !blocked}
          onChoose={() => send({ type: 'speed', value: rate })}
        />
      ))}
    </>
  );
}
