import { playedActions } from '../card-context-actions';
import { episodeSpoilerCard } from '../episode-spoilers';
// Capability-backed title mutations shown on every built-in title surface.
import { downloadOfferReason, downloadPercent, isPlayableDownload, msg, withPlaybackDuration, type DownloadOffer, type TitleActions as Actions, type WatchRequest } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { useCallback, useEffect, useRef, useState, type ReactNode, type ComponentRef, type Ref } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { FocusPressable } from '../focus';
import { focusPressDoing } from '../escape';
import { viewerPressedSince } from '../route-focus';
import { HostContext, useHost, type SkinHost } from '../host';
import { useServerSwitch } from './auth/servers';
import Svg, { Circle } from 'react-native-svg';
import { Glyph } from './common/controls';
import { confirmAction } from './common/confirm';
import { SheetModal, useSheetEntryFocus } from './common/sheet-modal';
import { lastInput } from '../tv-focus';
import { useLook } from './common/look';
import type { TitleVersions, VersionItem } from '@vela/core';
import { WatchFeedbackToast, useWatchFeedback } from './watch-feedback';
import { selectedVersion, versionSheetEntry, titleVersionArg, versionAvailability, versionControlLayout, versionIsUnavailable, versionSheetFacts, versionStereoLabel, versionSummary } from './versions';

/** Supplies the title document's version bindings and handles its sheet action. */
export function TitleVersionsScope({ id, host, children }: {
  id: string; host: SkinHost; children(host: SkinHost): ReactNode;
}) {
  const vela = useVela();
  const [data, setData] = useState<TitleVersions | null>(null);
  const [open, setOpen] = useState(false);
  const [choiceId, setChoiceId] = useState<string>();
  const returnToPlay = useRef(false);
  const focusFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(focusFrame.current), []);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setChoiceId(undefined);
    if (id) void vela.catalogue.titleVersions(id, controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); }).catch(() => {});
    return () => controller.abort();
  }, [vela, id]);
  const hasVersions = (data?.versions.length ?? 0) > 1;
  const choice = selectedVersion(data?.versions, choiceId);
  const current = choice ?? selectedVersion(data?.versions, data?.selectedVersionId) ?? data?.versions[0];
  const argument = (action: Parameters<SkinHost['dispatch']>[0], arg: string) => titleVersionArg(id, choice, action, arg);
  const detail = host.env.detail;
  const scopedDetail = detail && {
    ...detail,
    title: detail.title.map(card => withPlaybackDuration(card, current?.durationSeconds)),
    canOpenDiscMenu: detail.canOpenDiscMenu || !!choice?.disc && choice.disc.menus !== 'none',
  };
  const scoped: SkinHost = {
    ...host,
    env: {
      ...host.env,
      detail: scopedDetail,
      hasVersions,
      versionLabel: current ? versionSummary(current) : '',
    },
    dispatch(action, arg) {
      if (action === 'openVersions') {
        if (hasVersions) {
          cancelAnimationFrame(focusFrame.current);
          returnToPlay.current = false;
          setOpen(true);
        }
      } else host.dispatch(action, argument(action, arg));
    },
    href: host.href && ((action, arg) => host.href?.(action, argument(action, arg))),
  };
  const restoreFocus = useCallback((restored: boolean) => {
    const closedAt = Date.now();
    focusFrame.current = requestAnimationFrame(() => {
      if (viewerPressedSince(closedAt)) return;
      if (returnToPlay.current && focusPressDoing([`play:${id}`])) return;
      if (!restored) focusPressDoing(['openVersions:']);
    });
  }, [id]);

  return <>
    {children(scoped)}
    {data && <HostContext.Provider value={host}>
      <VersionsSheet id={id} data={data} open={open} currentId={current?.id} onClose={() => setOpen(false)}
        onClosed={restoreFocus} onChoose={version => {
          // Selection is local to this title visit. Opening a playback route is a separate action,
          // after the sheet has dismissed and the viewer has regained focus on the title.
          returnToPlay.current = true;
          setChoiceId(version.id);
          setOpen(false);
        }}
        onAutomatic={next => { setData(next); setChoiceId(undefined); }} />
    </HostContext.Provider>}
  </>;
}

export function VersionsSheet({ id, data, open, currentId, onClose, onClosed, onChoose, onAutomatic }: {
  id: string; data: TitleVersions; open: boolean; currentId?: string;
  onClose(): void; onClosed(restored: boolean): void; onChoose(version: VersionItem): void; onAutomatic(data: TitleVersions): void;
}) {
  const vela = useVela();
  const look = useLook();
  const { small } = useHost().env;
  const actionLabel = look.text({ 'font-size': small ? '16px' : '22px', 'font-weight': '700' });
  const entry = useRef<ComponentRef<typeof FocusPressable>>(null);
  const entryId = versionSheetEntry(data.versions, currentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const automatic = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { onAutomatic(await vela.catalogue.clearVersionChoice(id)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not clear your choice'); }
    finally { setBusy(false); }
  };
  return (
    <SheetModal openedBy={lastInput()} open={open} dismissOnBackdrop scrim={look.ui.scrim} still={look.still}
      onRequestClose={onClose} onClosed={onClosed} initialFocus={entry}>
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { justifyContent: 'center', alignItems: 'center', padding: 16 }]}>
        <ScrollView testID="versions-sheet" style={{ flexGrow: 0, flexShrink: 1, maxHeight: '92%', width: 800, maxWidth: '100%', backgroundColor: look.ui.page, borderRadius: look.ui.radiusPanel }}
          contentContainerStyle={{ padding: small ? 12 : 20, gap: 8 }}>
          <Text accessibilityRole="header" style={[look.text({ 'font-size': small ? '22px' : '28px', 'font-weight': '700' }), { paddingHorizontal: 4 }]}>Versions</Text>
          {data.rememberedChoice?.scope === 'show' ? <Text style={look.text({ 'font-size': '14px', color: '$ui.inkSecondary' })}>Your choice for this show: {data.rememberedChoice.label}</Text> : null}
          {data.versions.map(version => <VersionRow key={version.id} version={version} selected={version.id === currentId}
            controlRef={version.id === entryId ? entry : undefined} disabled={!open || busy} small={small} run={() => onChoose(version)} />)}
          {error ? <Text accessibilityRole="alert" style={look.text({ color: '$ui.live' })}>{error}</Text> : null}
          {data.rememberedChoice ? <VersionControl label="Use automatic" run={() => void automatic()} disabled={!open || busy}>
            <Text style={actionLabel}>Use automatic</Text>
          </VersionControl> : null}
          <VersionControl controlRef={entryId === undefined ? entry : undefined} label="Close" run={onClose} disabled={!open}>
            <Text style={actionLabel}>Close</Text>
          </VersionControl>
        </ScrollView>
      </View>
    </SheetModal>
  );
}

function VersionRow({ version, selected, disabled, small, run, controlRef }: {
  controlRef?: Ref<ComponentRef<typeof FocusPressable>>; version: VersionItem; selected: boolean; disabled: boolean; small: boolean; run(): void;
}) {
  const look = useLook();
  const { name, facts, release } = versionSheetFacts(version);
  const unavailable = versionIsUnavailable(version);
  const status = versionAvailability(version);
  const stereoLabel = versionStereoLabel(version);
  const badge = version.remembered ? 'Your choice' : version.pinned ? 'Pinned' : '';
  const secondary = look.text({ 'font-size': small ? '13px' : '17px', color: '$ui.inkSecondary' });
  return (
    <VersionControl controlRef={controlRef} testID="version-card" selected={selected} disabled={disabled || unavailable} run={run}
      label={[name, stereoLabel, facts, release, badge, status].filter(Boolean).join('. ')}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <Text style={[look.text({ 'font-size': small ? '16px' : '22px', 'font-weight': '700' }), { flex: 1 }]}>{name}</Text>
        {selected ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          <Glyph symbol="checkmark" size={small ? 14 : 18} color={look.ui.ink} />
          <Text style={look.text({ 'font-size': small ? '13px' : '17px', 'font-weight': '700' })}>Current</Text>
        </View> : null}
      </View>
      {facts ? <Text style={secondary}>{facts}</Text> : null}
      {release ? <Text style={secondary}>{release}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}>
        {stereoLabel ? <Text style={[look.text({ 'font-size': small ? '10px' : '13px', 'font-weight': '600', color: '$ui.inkSecondary' }), {
          alignSelf: 'center', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: look.ui.control,
        }]}>3D</Text> : null}
        {badge ? <Text style={secondary}>{badge}</Text> : null}
        <Text style={secondary}>{status}</Text>
      </View>
    </VersionControl>
  );
}

function VersionControl({ label, selected, disabled, run, testID, children, controlRef }: {
  controlRef?: Ref<ComponentRef<typeof FocusPressable>>; label: string; selected?: boolean; disabled: boolean; run(): void; testID?: string; children: ReactNode;
}) {
  const look = useLook();
  const [focused, setFocused] = useState(false);
  const { focusable, onEntryFocus } = useSheetEntryFocus(!!controlRef);
  return <FocusPressable ref={controlRef} focusable={focusable} accessible={focusable} accessibilityRole={selected === undefined ? 'button' : 'radio'} accessibilityLabel={label}
    aria-checked={selected} disabled={disabled} onPress={run} testID={testID}
    onFocus={() => { setFocused(true); onEntryFocus?.(); }} onBlur={() => setFocused(false)}
    style={{
      ...versionControlLayout(look.ui.radiusControl), justifyContent: 'center', gap: 2,
      borderColor: focused ? look.ui.accent : 'transparent',
      backgroundColor: focused ? look.ui.focusFill : look.ui.raised,
      opacity: disabled ? 0.55 : 1,
    }}>
    {children}
  </FocusPressable>;
}

export function TitleActions() {
  const vela = useVela();
  const host = useHost();
  const look = useLook();
  const item = host.env.detail?.title[0];
  const title = item && episodeSpoilerCard(item, host.env.episodeSpoilers);
  const id = title?.id ?? '';
  const showFeedback = useWatchFeedback();
  const [actions, setActions] = useState<Actions | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    let live = true;
    setActions(null);
    if (id) void vela.catalogue.titleActions(id).then(value => { if (live) setActions(value); }).catch(() => {});
    return () => { live = false; };
  }, [vela, id]);
  const canFavorite = host.env.favoritesAllowed && actions?.favorite;
  const hasWatchActions = !!actions && (actions.watched || canFavorite || actions.watchlist || actions.notInterested);
  const supportsDownloads = useVelaState(state => state.downloads.supported);
  const downloadTitle = supportsDownloads && (title?.viewerActions?.includes('download') ?? true)
    && (title?.kind === 'movie' || title?.kind === 'episode');
  const addToPlaylist = host.env.canPlaylists && (title?.viewerActions?.includes('playlist') ?? true);
  if (!title || (!hasWatchActions && !addToPlaylist && !downloadTitle)) return null;

  const change = async (value: Omit<WatchRequest, 'idempotencyKey'>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await vela.catalogue.setTitleWatch(id, value, title);
      if (value.notInterested === true) showFeedback(id, title.name, actions?.watch.thumbsUp === true);
      setActions(await vela.catalogue.titleActions(id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : msg('cardMenu.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ alignItems: 'flex-start', maxWidth: '100%', gap: 4 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 2 }}>
        {actions?.watched ? playedActions(title.kind, actions.watch, title.progressSeconds > 0 || actions.hasEpisodeProgress).map(({ played, label }) =>
          <ActionButton key={String(played)} testID={played || actions.watch.played ? 'detail-watch-played' : 'detail-watch-unwatched'} disabled={busy}
            icon={played ? 'checkmark' : 'check-circle'} active={!played && actions.watch.played}
            label={label} run={() => void change({ played })} />) : null}
        {canFavorite && actions ? <ActionButton testID="detail-watch-favourite" disabled={busy}
          icon={actions.watch.favorite ? 'heart-fill' : 'heart'} active={actions.watch.favorite}
          label={msg(actions.watch.favorite ? 'cardMenu.removeFavourite' : 'cardMenu.addFavourite')}
          run={() => void change({ favorite: !actions.watch.favorite })} /> : null}
        {actions?.watchlist ? <ActionButton testID="detail-watch-watchlist" disabled={busy}
          icon={actions.watch.watchlisted ? 'bookmark-fill' : 'bookmark'} active={actions.watch.watchlisted}
          label={msg(actions.watch.watchlisted ? 'cardMenu.removeWatchlist' : 'cardMenu.addWatchlist')}
          run={() => void change({ watchlisted: !actions.watch.watchlisted })} /> : null}
        {actions?.notInterested ? <ActionButton testID="detail-not-interested" disabled={busy}
          icon="thumbs-down" active={!!title.notInterested}
          label={msg(title.notInterested ? 'cardMenu.clearNotInterested' : 'cardMenu.notInterested')}
          run={() => void change({ notInterested: !title.notInterested })} /> : null}
        {actions?.notInterested && actions.thumbsUp ? <ActionButton testID="detail-thumbs-up" disabled={busy}
          icon="thumbs-up" active={!!title.thumbsUp}
          label={msg(title.thumbsUp ? 'cardMenu.clearThumbsUp' : 'cardMenu.thumbsUp')}
          run={() => void change({ thumbsUp: !title.thumbsUp })} /> : null}
        {addToPlaylist ? <ActionButton testID="detail-add-playlist" disabled={busy}
          icon="playlist-add" active={false} label={msg('cardMenu.addToPlaylist')}
          run={() => host.dispatch('addToPlaylist', `${id}|${title.kind}`)} /> : null}
        {downloadTitle ? <TitleDownload key={id} id={id} kind={title.kind} name={title.name} onError={setError} onNote={setNote} /> : null}
      </View>
      <WatchFeedbackToast title={id} />
      {error ? <Text accessibilityRole="alert" style={look.text({ 'font-size': '13px', color: '$ui.accent' })}>{error}</Text> : null}
      {note && !error ? <Text testID="detail-download-note" style={[look.text({ 'font-size': '13px', color: '$ui.inkSecondary' }), { maxWidth: '100%', flexShrink: 1 }]}>{note}</Text> : null}
    </View>
  );
}

const SAVE_FILE_NOTE = 'This browser may clear stored videos, so Vela saves the file to your downloads instead.';

function TitleDownload({ id, kind, name, onError, onNote }: { id: string; kind: string; name: string; onError(message: string): void; onNote(message: string): void }) {
  const vela = useVela();
  const host = useHost();
  const switcher = useServerSwitch();
  const look = useLook();
  const revision = useVelaState(state => state.auth.revision);
  const persisted = useVelaState(state => state.downloads.persisted);
  const item = useVelaState(state => state.downloads.items.find(item => item.titleId === id));
  const [offer, setOffer] = useState<DownloadOffer>({ kind: 'none', reason: 'unsupported' });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let current = true;
    void vela.downloads.offer(kind).then(value => {
      if (current) setOffer(value);
    }).catch(() => {});
    return () => { current = false; };
  }, [vela, revision, kind, persisted]);
  const reason = downloadOfferReason(offer);
  // Why this title saves a file or can't be downloaded here is information, not an error.
  const note = item ? '' : offer.kind === 'save-file' ? SAVE_FILE_NOTE : offer.kind === 'none' && offer.reason === 'browser' ? reason : '';
  useEffect(() => {
    onNote(note);
    return () => onNote('');
  }, [note, onNote]);
  if (offer.kind === 'none' && !item) return null;

  const versionId = async () => (await vela.catalogue.titleVersions(id).catch(() => null))?.selectedVersionId ?? undefined;
  const download = async () => {
    if (busy) return;
    setBusy(true);
    onError('');
    try {
      let started: unknown;
      if (item?.status === 'failed' || item?.status === 'paused') {
        started = await vela.downloads.resume(id);
      } else {
        const version = await versionId();
        if (vela.getState().auth.revision !== revision) return;
        started = await vela.downloads.enqueue(id, { versionId: version });
      }
      // A browser that won't keep its storage turns Download into Save file; the note says why.
      if (!started && vela.getState().downloads.persisted === false && vela.getState().downloads.traits.engine === 'page') {
        vela.downloads.clearError();
        return;
      }
      setFailed(!started);
      if (!started) onError(vela.getState().downloads.error || 'Could not start the download');
    } finally {
      setBusy(false);
    }
  };
  const saveFile = async () => {
    if (busy) return;
    setBusy(true);
    onError('');
    try {
      const version = await versionId();
      if (vela.getState().auth.revision !== revision) return;
      const done = await vela.downloads.saveFile(id, { versionId: version });
      setSaved(done);
      if (!done && vela.getState().downloads.error) onError(vela.getState().downloads.error);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!await confirmAction('Remove download?', name, 'Remove')) return;
    if (vela.getState().auth.revision !== revision) return;
    await vela.downloads.remove(id).catch(() => onError('Could not remove the download'));
  };
  const downloaded = isPlayableDownload(item);
  const status = item?.status;
  const transferring = status === 'queued' || status === 'downloading';
  const retry = status === 'failed' || failed;
  const percent = downloadPercent(item);
  const saving = !item && offer.kind === 'save-file';
  const label = saving ? (busy ? 'Saving file' : saved ? 'Saved' : 'Save file')
    : downloaded ? 'Downloaded' : busy ? 'Preparing download' : status === 'downloading' ? 'Downloading' :
    status === 'queued' ? 'Download queued' : retry ? 'Retry download' : status === 'paused' ? 'Resume download' : 'Download';
  const press = () => {
    if (saving) void saveFile();
    else if (downloaded) {
      // The page has no native action sheet: the Downloads library plays and deletes there.
      if (Platform.OS === 'web') {
        if (switcher?.openDownloads) switcher.openDownloads();
        else host.dispatch('play', id);
        return;
      }
      Alert.alert(name, undefined, [
        { text: 'Play offline', onPress: () => host.dispatch('play', id) },
        { text: 'Remove', style: 'destructive', onPress: () => void remove() },
        { text: 'Cancel', style: 'cancel' },
      ]);
    } else if (transferring) switcher?.openDownloads?.();
    else void download();
  };
  return <ActionButton label={label} icon={saving ? (saved ? 'checkmark' : 'download') : retry && !downloaded ? 'restart' : status === 'queued' && !downloaded ? 'clock' : 'download'}
    testID="detail-download" disabled={busy || (transferring && !downloaded && !switcher?.openDownloads)} round
    active={downloaded} run={press} value={status === 'downloading' && percent !== undefined ? `${percent}%` : undefined}>
    {downloaded ? <View pointerEvents="none" style={{
      // A TV's 3px focus border moves the button's content box inward: keep the badge on the rim.
      position: 'absolute', right: Platform.isTV ? -4 : -1, bottom: Platform.isTV ? -4 : -1, width: 16, height: 16, borderRadius: 8,
      alignItems: 'center', justifyContent: 'center', backgroundColor: look.ui.ink,
    }}><Glyph symbol="checkmark" size={11} color={look.ui.inkInverse} /></View> : null}
    {status === 'downloading' && !downloaded ? (
      <Svg width={44} height={44} viewBox="0 0 44 44" style={StyleSheet.absoluteFill} pointerEvents="none" accessible={false}>
        <Circle cx={22} cy={22} r={20} stroke={look.ui.glassEdgeStrong} strokeWidth={2} fill="none" />
        <Circle cx={22} cy={22} r={20} stroke={look.ui.accent} strokeWidth={2} fill="none"
          strokeDasharray={[2 * Math.PI * 20, 2 * Math.PI * 20]}
          strokeDashoffset={2 * Math.PI * 20 * (1 - (percent ?? 22) / 100)}
          strokeLinecap="round" transform="rotate(-90 22 22)" />
      </Svg>
    ) : null}
  </ActionButton>;
}

function ActionButton({ label, icon, active, testID, run, disabled, round, value, children }: {
  label: string;
  icon: string;
  active: boolean;
  testID: string;
  run(): void;
  disabled: boolean;
  round?: boolean;
  value?: string;
  children?: ReactNode;
}) {
  const look = useLook();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pressed, setPressed] = useState(false);
  const lit = hover || focus;
  const tooltip = useCallback((node: ComponentRef<typeof FocusPressable> | null) => {
    if (Platform.OS === 'web') (node as unknown as HTMLElement | null)?.setAttribute('title', label);
  }, [label]);
  return (
    <FocusPressable
      ref={tooltip}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected: active }}
      // Android keeps the last value when the prop goes undefined: clear it with an empty text.
      accessibilityValue={{ text: value ?? '' }}
      testID={testID}
      disabled={disabled} onPress={run}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
      onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
      style={[
        look.box({
          width: '44px', height: '44px', 'align-items': 'center', 'justify-content': 'center',
          'border-radius': round ? '22px' : '$ui.radiusControl', 'background-color': lit || active ? '$ui.controlHover' : '$ui.control',
          border: focus ? '1px solid $ui.accent' : '1px solid $ui.glassEdge',
          'backdrop-filter': 'blur(16px)',
        }),
        Platform.OS === 'web' ? ({ outlineStyle: 'none' } as unknown as ViewStyle) : null,
        pressed ? { opacity: 0.7, transform: [{ scale: 0.985 }] } : null,
        // Android draws no box shadows and a 1px tan edge reads like an active fill: a TV shows focus
        // as a ring in ink and a lift, as the media pages' round buttons do.
        Platform.isTV ? { borderWidth: 3, borderColor: focus ? look.ui.ink : 'transparent', transform: [{ scale: focus ? 1.1 : 1 }] } : null,
        disabled ? { opacity: 0.5 } : null,
      ]}
    >
      {children}
      <Glyph symbol={icon} size={18} color={look.ui.ink} />
    </FocusPressable>
  );
}
