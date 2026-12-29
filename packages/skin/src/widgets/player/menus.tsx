import { SubtitleSearch, SubtitleSearchEntry } from './subtitle-search';
import { clock, msg, number, sleepLeftMs } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { isTvFocus } from '../../tv-focus';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { CommandInput, PlayerChromeState } from './context';
import type { PlayerLook } from './look';
import { ChoiceRow, MenuHeading, MenuRule, MenuSection, PlayerChoices, SegmentRow, VersionChoiceRow } from './menu';
import { adaptiveUnavailableNote, autoSelectionReasonText, automaticQualityCommand, automaticQualitySelected, nextSubtitleOffset, qualityRowState, type PlayerView, type QualityOption } from './present';
import type { PlaybackPlan } from '@vela/player-api';
import { convertedFrom, isAutomaticVersion, playingElsewhere, versionChoiceId, versionIsUnavailable, versionLabel, versionMenuChips, versionMenuGroups, versionReplaced, versionRowStatus, versionStereoLabel } from '../versions';
import { playbackSettingsGroups, videoUpscalingRow } from '../playback-settings';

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
      <PlayerChoices look={look}>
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
      </PlayerChoices>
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

function AudioShapingRows({ look, view, blocked, replacing, onChoose }: Pick<Props, 'look' | 'view' | 'blocked'> & {
  replacing?: boolean;
  onChoose(): void;
}) {
  const shaping = view.audioShaping;
  if (!shaping) return null;
  const { values, paths, choose } = shaping;
  const options = [
    { key: 'nightMode', name: msg('player.nightMode'), value: values.nightMode ? 'on' : 'off', next: { nightMode: !values.nightMode } },
    { key: 'dialogueBoost', name: msg('player.dialogueBoost'), value: values.dialogueBoost,
      next: { dialogueBoost: values.dialogueBoost === 'off' ? 'low' : values.dialogueBoost === 'low' ? 'high' : 'off' } },
    { key: 'loudness', name: msg('player.loudnessLevelling'), value: values.loudness ? 'on' : 'off', next: { loudness: !values.loudness } },
  ] as const;
  return options.map(({ key, name, value, next }, index) => {
    const enabled = paths[key] !== 'unavailable';
    const detail = enabled ? msg(`player.audioShaping.${value}`) : msg('player.audioShaping.unavailable');
    return <ChoiceRow key={key} testID={`player-audio-shaping-${key}`} look={look} name={name} detail={detail} enabled={(!blocked || !!replacing) && enabled}
      selected={enabled && value !== 'off'} focus={!view.audio.length && index === options.findIndex(option => paths[option.key] !== 'unavailable')}
      onChoose={() => {
        if (blocked) return;
        onChoose();
        choose(next);
      }} />;
  });
}

export function AudioMenu({ look, view, blocked, replacing, send }: Props & { replacing?: boolean }) {
  const previous = useRef(view);
  const usedShaping = useRef(false);
  if (!replacing) previous.current = view;
  // A server-side change leaves a gap between plans. Keep the same rows and native
  // focus destinations mounted while the replacement starts.
  const shown = replacing ? previous.current : view;
  const initial = Math.max(0, shown.audio.findIndex(track => track.id === shown.audioId));
  return (
    <>
      <PlayerChoices look={look}>
        {shown.facts.delivery?.kind === 'transcode' && shown.format.audio ? (
          <MenuHeading look={look} text={msg('player.audio.streamFormat', { format: shown.format.audio })} />
        ) : null}
        {!shown.audio.length
          ? <ChoiceRow look={look} name={msg('player.audioDefault')} selected enabled={false} onChoose={() => undefined} />
          : shown.audio.map((track, index) => (
            <ChoiceRow
              key={track.id}
              look={look}
              name={track.name}
              detail={track.detail}
              enabled={!blocked || !!replacing}
              selected={shown.audioId === track.id}
              focus={!usedShaping.current && index === initial}
              pending={shown.pendingAudioId === track.id}
              onChoose={() => {
                if (!blocked && shown.audioId !== track.id && shown.pendingAudioId !== track.id) send({ type: 'audio', trackId: track.id });
              }}
            />
          ))}
      </PlayerChoices>
      <AudioShapingRows look={look} view={shown} blocked={blocked} replacing={replacing}
        onChoose={() => { usedShaping.current = true; }} />
      <OutputSettings look={look} view={shown} blocked={blocked} send={send} />
    </>
  );
}

interface QualityProps extends Props {
  plan: PlaybackPlan | null;
  pendingQualityId?: string;
  pendingVersionId?: string;
  versionMessage: string;
  switchVersion(id: string): void;
  useAutomaticVersion?(): void;
}

export function qualityMenuRows({ look, view, plan, blocked, send, switchVersion, pendingVersionId, versionMessage, useAutomaticVersion, pendingQualityId }: QualityProps): ReactNode[] {
  // Release changes go through the server and can replace a stuck engine path.
  const canChangeVersion = !!plan && !view.ended && !pendingVersionId;
  const groups = versionMenuGroups(plan?.versions, view.qualities);
  const selectedVersionId = versionChoiceId(groups.versions, plan?.selectedVersionId, plan?.playingVersionId);
  const hasVersions = groups.versions.length > 1;
  const focusVersion = hasVersions && canChangeVersion && groups.versions.some(version =>
    version.id === selectedVersionId && !versionIsUnavailable(version));
  // A version and its conversion can both be checked. Only one may claim TV focus.
  const automatic = automaticQualitySelected(view);
  const focusAuto = !focusVersion && automatic && !blocked;
  const focusOption = !focusVersion && !focusAuto ? groups.converted.find(option => {
    const row = qualityRowState(view, option, blocked, pendingQualityId);
    return row.enabled && row.selected;
  }) : undefined;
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
      focus={focusOption === option}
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
        focus={focusAuto}
        selected={automatic}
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
      focus={!focusVersion && !focusAuto && !focusOption && serverStream.selected}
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
  const choices = [
    view.qualityExplanation ? <MenuHeading key="playing-quality-explanation" look={look} text={view.qualityExplanation} /> : null,
    autoReason ? <MenuHeading key="source-selection-reason" look={look} text={autoReason} /> : null,
    useAutomaticVersion ? <ChoiceRow key="use-auto-version" look={look} name={msg('player.version.useAutomatic')}
      selected={false} enabled={canChangeVersion} onChoose={useAutomaticVersion} testID="player-use-automatic-version" /> : null,
    hasVersions ? <MenuSection key="versions" look={look} title={msg('player.versions')}>
      {groups.versions.map(version => {
        const unavailable = versionIsUnavailable(version);
        const row = version.id === view.playingVersionId && view.playingLabel && !isAutomaticVersion(version)
          ? { ...version, label: view.playingLabel } : version;
        return <VersionChoiceRow key={`version:${version.id}`} look={look} name={versionLabel(row)}
          chips={versionMenuChips(row)} stereoLabel={versionStereoLabel(version)}
          status={versionRowStatus(version, view.playingVersionId)} unavailable={unavailable}
          selected={version.id === selectedVersionId} pending={version.id === pendingVersionId}
          enabled={canChangeVersion && !unavailable}
          onChoose={() => { if (version.id !== selectedVersionId || versionReplaced(version, view.playingVersionId)) switchVersion(version.id); }} />;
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
  ];
  return [
    <PlayerChoices key="quality-choices" look={look}>{choices}</PlayerChoices>,
    ...(upscaling ? [<SegmentRow key={upscaling.id} look={look} name={upscaling.name} enabled={upscaling.enabled}
      current={upscaling.current} options={upscaling.choices} onPick={upscaling.pick} />] : []),
  ];
}

export function PreferencesMenu({ look }: { look: PlayerLook }) {
  const vela = useVela();
  const settings = useVelaState(state => state.playerSettings);
  const groups = playbackSettingsGroups(settings, vela.playerSettings, isTvFocus(), 'player');
  return <>{groups.map((group, index) => (
    <Fragment key={group.id}>
      {index > 0 ? <MenuRule look={look} /> : null}
      <MenuHeading look={look} text={group.title} />
      {group.rows.map((row, position) => <SegmentRow initial={index === 0 && position === 0} key={row.id} look={look} name={row.name} enabled={row.enabled}
        current={row.current} options={row.choices} onPick={row.pick} />)}
      {group.note ? <MenuHeading look={look} text={group.note} /> : null}
    </Fragment>
  ))}</>;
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
  const initial = Math.max(0, speeds.indexOf(view.speed));
  return (
    <>
      {speeds.map((rate, index) => (
        <ChoiceRow
          key={rate}
          focus={index === initial}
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
