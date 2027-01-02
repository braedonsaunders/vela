import { playedActions } from '../card-context-actions';
import { episodeSpoilerCard } from '../episode-spoilers';
// Capability-backed title mutations shown on every built-in title surface.
import { displayErrorMessage, downloadOfferReason, downloadPercent, formatDownloadBytes, isPlayableDownload, msg, withPlaybackDuration, type DownloadOffer, type DownloadOptions, type TitleActions as Actions, type WatchRequest } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type ComponentRef, type Ref } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { FocusPressable } from '../focus';
import { focusPressDoing } from '../escape';
import { useRouteFocusContext, viewerPressedSince } from '../route-focus';
import { HostContext, useHost, type SkinHost } from '../host';
import { useServerSwitch } from './auth/servers';
import Svg, { Circle } from 'react-native-svg';
import { Glyph } from './common/controls';
import { useConfirmAction } from './common/confirm';
import { SheetModal, useSheetEntryFocus } from './common/sheet-modal';
import { downloadChoices } from './download-choices';
import { lastInput } from '../tv-focus';
import { useLook } from './common/look';
import type { TitleVersions, VersionItem } from '@vela/core';
import { WatchFeedbackToast, useWatchFeedback } from './watch-feedback';
import { automaticPick, isAutomaticVersion, selectedVersion, tierAbove, versionSheetEntry, titleVersionArg, versionAvailability, versionBadge, versionControlLayout, versionIsUnavailable, versionRowFacts, versionRowTitle, versionSheetFacts, versionSheetSections, versionStereoLabel, versionSummary } from './versions';

const PreparedTitleActions = createContext<{ id: string; actions: Actions | null } | undefined>(undefined);
/** The version picked in this title's sheet, for the actions beside Play. Unset until the viewer picks one. */
const PickedTitleVersion = createContext<{ id: string; versionId: string } | undefined>(undefined);

/** Supplies the title document's version bindings and handles its sheet action. */
export function TitleVersionsScope({ id, host, prepare, openingReadPending, children }: {
  id: string; host: SkinHost; prepare?: boolean; openingReadPending?: boolean; children(host: SkinHost): ReactNode;
}) {
  const vela = useVela();
  const [prepared, setPrepared] = useState<{ id: string; actions: Actions | null }>();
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
    if (id) {
      const versions = vela.catalogue.titleVersions(id, controller.signal).catch(() => null);
      const actions = prepare ? vela.catalogue.titleActions(id, true).catch(() => null) : Promise.resolve(null);
      void Promise.all([versions, actions]).then(([data, actions]) => {
        if (controller.signal.aborted) return;
        setData(data);
        if (prepare) setPrepared({ id, actions });
        if (!data || data.versions.length > 1) return;
        // A title nobody has played is searched for only while its page is open.
        return vela.catalogue.laterTitleVersions(id, controller.signal).then(later => {
          if (later && !controller.signal.aborted) setData(later);
        });
      }).catch(() => {});
    }
    return () => controller.abort();
  }, [vela, id, prepare]);
  const initialActions = prepare && prepared?.id === id ? prepared : undefined;
  // Keep the frame and its opening layout in place until the detail and its toolbar can draw together.
  const opening = prepare && host.env.load === 'ready' && (openingReadPending || !initialActions);
  const hasVersions = (data?.versions.length ?? 0) > 1;
  const choice = selectedVersion(data?.versions, choiceId);
  const current = choice ?? selectedVersion(data?.versions, data?.selectedVersionId) ?? data?.versions[0];
  const pickedId = choice?.id;
  const picked = useMemo(() => pickedId ? { id, versionId: pickedId } : undefined, [id, pickedId]);
  const argument = (action: Parameters<SkinHost['dispatch']>[0], arg: string) => titleVersionArg(id, choice, action, arg);
  const detail = host.env.detail;
  const scopedDetail = detail && {
    ...detail,
    title: detail.resumeSeconds > 0 || !current || isAutomaticVersion(current)
      ? detail.title : detail.title.map(card => withPlaybackDuration(card, current.durationSeconds)),
    canOpenDiscMenu: detail.canOpenDiscMenu || !!choice?.disc && choice.disc.menus !== 'none',
  };
  const scoped: SkinHost = {
    ...host,
    env: {
      ...host.env,
      load: opening ? 'loading' : host.env.load,
      detail: opening ? undefined : scopedDetail,
      hasVersions: !opening && hasVersions,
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
    <PreparedTitleActions.Provider value={initialActions}>
      <PickedTitleVersion.Provider value={picked}>{children(scoped)}</PickedTitleVersion.Provider>
    </PreparedTitleActions.Provider>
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
  const entry = useRef<ComponentRef<typeof FocusPressable>>(null);
  const entryId = versionSheetEntry(data.versions, currentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { auto, groups } = versionSheetSections(data.versions);
  const pick = automaticPick(data.versions);
  const automatic = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { onAutomatic(await vela.catalogue.clearVersionChoice(id)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not clear your choice'); }
    finally { setBusy(false); }
  };
  const quiet = look.text({ 'font-size': small ? '13px' : '16px', color: '$ui.inkSecondary' });
  const px = look.px;
  const panelRadius = px(Math.min(look.ui.radiusPanel, 28));
  const row = (version: VersionItem) => ({
    version, selected: version.id === currentId, disabled: !open || busy, small,
    controlRef: version.id === entryId ? entry : undefined, run: () => onChoose(version),
  });
  return (
    <SheetModal openedBy={lastInput()} open={open} dismissOnBackdrop scrim={look.ui.scrim} still={look.still}
      onRequestClose={onClose} onClosed={onClosed} initialFocus={entry}>
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, small
        ? { justifyContent: 'flex-end', alignItems: 'stretch' }
        : { justifyContent: 'center', alignItems: 'center', padding: px(24) }]}>
        <ScrollView testID="versions-sheet" style={{
          flexGrow: 0, flexShrink: 1, maxHeight: small ? '88%' : '90%', width: small ? '100%' : px(720), maxWidth: '100%',
          backgroundColor: look.ui.page, borderRadius: panelRadius,
          ...(small ? { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 } : null),
        }} contentContainerStyle={{ paddingHorizontal: small ? 16 : px(28), paddingTop: small ? 10 : px(24), paddingBottom: small ? 28 : px(28), gap: small ? 14 : px(18) }}>
          {small ? <View style={{ alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: look.ui.trackStrong }} /> : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: small ? 10 : px(14) }}>
            <SheetChoice label="Close" disabled={!open} run={onClose} controlRef={entryId === undefined ? entry : undefined}
              style={focused => ({ width: px(44), height: px(44), borderRadius: px(22), alignItems: 'center', justifyContent: 'center',
                borderWidth: 2, borderColor: focused ? look.ui.accent : 'transparent', backgroundColor: focused ? look.ui.focusFill : 'transparent' })}>
              <Glyph inPoints symbol="back" size={small ? 22 : px(26)} color={look.ui.ink} />
            </SheetChoice>
            <Text accessibilityRole="header" style={look.text({ 'font-size': small ? '22px' : '30px', 'font-weight': '700' })}>Versions</Text>
          </View>
          {auto ? <AutoVersionCard {...row(auto)} pick={pick} reason={data.autoSelectionReason?.message} /> : null}
          {groups.map(group => <View key={group.tier} style={{ gap: small ? 8 : px(10) }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: px(8), paddingHorizontal: px(2) }}>
              <Text style={[look.text({ 'font-size': small ? '14px' : '17px', 'font-weight': '600', color: '$ui.inkSecondary' }), { textTransform: 'uppercase', letterSpacing: 0.6 }]}>{group.heading}</Text>
              {tierAbove(group.tier, pick) ? <Text style={[look.text({ 'font-size': small ? '12px' : '15px', color: '$ui.inkSecondary' }), {
                paddingHorizontal: px(10), paddingVertical: px(3), borderRadius: 999, borderWidth: 1, borderColor: look.ui.glassEdgeStrong,
              }]}>Higher quality</Text> : null}
            </View>
            <View style={{ backgroundColor: look.ui.raised, borderRadius: Math.min(panelRadius, px(18)), overflow: 'hidden' }}>
              {group.versions.map((version, index) => <VersionRow key={version.id} {...row(version)} first={index === 0} />)}
            </View>
          </View>)}
          {data.rememberedChoice?.scope === 'show' ? <Text style={quiet}>Remembered for this show: {data.rememberedChoice.label}</Text> : null}
          {error ? <Text accessibilityRole="alert" style={look.text({ color: '$ui.live' })}>{error}</Text> : null}
          {data.rememberedChoice ? <SheetChoice label="Use automatic" run={() => void automatic()} disabled={!open || busy}
            style={focused => ({ ...canvasControlLayout(look), alignSelf: 'flex-start', justifyContent: 'center',
              borderColor: focused ? look.ui.accent : 'transparent', backgroundColor: focused ? look.ui.focusFill : look.ui.control })}>
            <Text style={look.text({ 'font-size': small ? '15px' : '19px', 'font-weight': '700' })}>Use automatic</Text>
          </SheetChoice> : null}
        </ScrollView>
      </View>
    </SheetModal>
  );
}

type SheetRowProps = {
  controlRef?: Ref<ComponentRef<typeof FocusPressable>>; version: VersionItem; selected: boolean; disabled: boolean; small: boolean; run(): void;
};

/** The accessible name keeps every fact a viewer could need, whatever the row shows. */
function versionRowLabel(version: VersionItem): string {
  const { name, facts, release } = versionSheetFacts(version);
  return [name, versionStereoLabel(version), facts, release, versionBadge(version, 'detail'), versionAvailability(version)].filter(Boolean).join('. ');
}

/** A version control's layout in this screen's points: `versionControlLayout` authored on the TV canvas. */
function canvasControlLayout(look: ReturnType<typeof useLook>) {
  const layout = versionControlLayout(look.ui.radiusControl);
  return {
    ...layout, minHeight: look.px(layout.minHeight), borderRadius: look.px(layout.borderRadius),
    paddingHorizontal: look.px(layout.paddingHorizontal), paddingVertical: look.px(layout.paddingVertical),
  };
}

function AutoVersionCard({ version, selected, disabled, small, run, controlRef, pick, reason }: SheetRowProps & { pick?: VersionItem; reason?: string }) {
  const look = useLook();
  const unavailable = versionIsUnavailable(version);
  const facts = pick ? versionRowFacts(pick) : '';
  const detail = reason || facts || 'The best version for this device';
  const px = look.px;
  return (
    <SheetChoice controlRef={controlRef} testID="version-card" selected={selected} disabled={disabled || unavailable} run={run}
      label={versionRowLabel(version)} style={focused => ({
        flexDirection: 'row', alignItems: 'center', gap: px(12), paddingVertical: small ? 14 : px(18), paddingHorizontal: small ? 16 : px(22),
        borderRadius: px(Math.min(look.ui.radiusPanel, 18)), borderWidth: 2,
        borderColor: focused ? look.ui.ink : look.ui.accent, backgroundColor: focused ? look.ui.focusFill : look.ui.focusHalo,
      })}>
      <View style={{ flex: 1, gap: px(4) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: px(10) }}>
          <Text style={[look.text({ 'font-size': small ? '14px' : '17px', 'font-weight': '700', color: '$ui.onAccent' }), {
            backgroundColor: look.ui.accent, paddingHorizontal: px(10), paddingVertical: px(2), borderRadius: 999, overflow: 'hidden',
          }]}>Auto</Text>
          {pick ? <Text style={look.text({ 'font-size': small ? '19px' : '24px', 'font-weight': '700' })}>{versionRowTitle(pick)}</Text> : null}
          {selected ? <Glyph inPoints symbol="checkmark" size={small ? 16 : px(20)} color={look.ui.accent} /> : null}
        </View>
        <Text style={look.text({ 'font-size': small ? '14px' : '17px', color: '$ui.inkSecondary' })} numberOfLines={2}>{unavailable ? versionAvailability(version) : detail}</Text>
      </View>
      <View style={{ width: small ? 44 : px(52), height: small ? 44 : px(52), borderRadius: px(26), backgroundColor: look.ui.accent, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ marginLeft: px(3) }}><Glyph inPoints symbol="play-fill" size={small ? 20 : px(24)} color={look.ui.onAccent} /></View>
      </View>
    </SheetChoice>
  );
}

function VersionRow({ version, selected, disabled, small, run, controlRef, first }: SheetRowProps & { first: boolean }) {
  const look = useLook();
  const unavailable = versionIsUnavailable(version);
  const status = versionAvailability(version);
  // Plain availability is the normal case; only a note, a wait or an unverified delivery is worth a line.
  const ready = ['player.version.deliveryReady', 'player.version.sourceAvailable', 'player.version.sourceCached'].some(key => status === msg(key));
  const badge = versionBadge(version, 'detail');
  const facts = versionRowFacts(version);
  const release = versionSheetFacts(version).release;
  const secondary = look.text({ 'font-size': small ? '14px' : '17px', color: '$ui.inkSecondary' });
  const lines = unavailable ? [status] : [facts, ready ? '' : status].filter(Boolean);
  const px = look.px;
  return (
    <SheetChoice controlRef={controlRef} testID="version-card" selected={selected} disabled={disabled || unavailable} run={run}
      label={versionRowLabel(version)} style={focused => ({
        flexDirection: 'row', alignItems: 'center', gap: px(12), paddingVertical: small ? 12 : px(16), paddingHorizontal: small ? 16 : px(22),
        borderWidth: 2, borderColor: focused ? look.ui.accent : 'transparent', borderRadius: px(Math.min(look.ui.radiusPanel, 18)),
        backgroundColor: focused ? look.ui.focusFill : 'transparent', opacity: unavailable ? 0.5 : 1,
      })}>
      {first ? null : <View pointerEvents="none" style={{ position: 'absolute', top: -1, left: small ? 16 : px(22), right: small ? 16 : px(22), height: StyleSheet.hairlineWidth, backgroundColor: look.ui.track }} />}
      <View style={{ flex: 1, gap: px(3) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: px(8) }}>
          <Text style={look.text({ 'font-size': small ? '17px' : '21px', 'font-weight': '700' })}>{versionRowTitle(version)}</Text>
          {badge ? <Text style={[look.text({ 'font-size': small ? '12px' : '14px', 'font-weight': '600', color: '$ui.inkSecondary' }), {
            paddingHorizontal: px(8), paddingVertical: px(2), borderRadius: 999, backgroundColor: look.ui.control, overflow: 'hidden',
          }]}>{badge}</Text> : null}
        </View>
        {lines.map(line => <Text key={line} style={secondary}>{line}</Text>)}
        {release ? <Text style={look.text({ 'font-size': small ? '12px' : '15px', color: '$ui.inkQuiet' })} numberOfLines={1}>{release}</Text> : null}
      </View>
      {unavailable ? null : <View style={{
        width: small ? 34 : px(40), height: small ? 34 : px(40), borderRadius: px(20), alignItems: 'center', justifyContent: 'center',
        borderWidth: selected ? 0 : 2, borderColor: look.ui.inkSecondary, backgroundColor: selected ? look.ui.accent : 'transparent',
      }}>
        <View style={{ marginLeft: px(2) }}><Glyph inPoints symbol={selected ? 'checkmark' : 'play-fill'} size={small ? 14 : px(16)} color={selected ? look.ui.onAccent : look.ui.inkSecondary} /></View>
      </View>}
    </SheetChoice>
  );
}

function SheetChoice({ label, selected, disabled, run, testID, children, controlRef, style }: {
  controlRef?: Ref<ComponentRef<typeof FocusPressable>>; label: string; selected?: boolean; disabled: boolean; run(): void; testID?: string;
  children: ReactNode; style(focused: boolean): ViewStyle;
}) {
  const [focused, setFocused] = useState(false);
  const { focusable, onEntryFocus } = useSheetEntryFocus(!!controlRef);
  return <FocusPressable ref={controlRef} focusable={focusable} accessible={focusable} accessibilityRole={selected === undefined ? 'button' : 'radio'} accessibilityLabel={label}
    aria-checked={selected} disabled={disabled} onPress={run} testID={testID}
    onFocus={() => { setFocused(true); onEntryFocus?.(); }} onBlur={() => setFocused(false)}
    style={{ ...style(focused), opacity: disabled ? 0.55 : style(focused).opacity ?? 1 }}>
    {children}
  </FocusPressable>;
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
      ...canvasControlLayout(look), justifyContent: 'center', gap: look.px(2),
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
  const prepared = useContext(PreparedTitleActions);
  const initial = prepared?.id === id ? prepared : undefined;
  const [changedActions, setActions] = useState<Actions | null>();
  const actions = changedActions === undefined ? initial?.actions : changedActions;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    let live = true;
    setActions(undefined);
    if (id && !initial) void vela.catalogue.titleActions(id).then(value => { if (live) setActions(value); }).catch(() => {});
    return () => { live = false; };
  }, [vela, id, initial]);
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
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', maxWidth: '100%', alignItems: 'center', gap: 8, padding: 2 }}>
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
  const confirmAction = useConfirmAction();
  const vela = useVela();
  const host = useHost();
  const switcher = useServerSwitch();
  const look = useLook();
  const revision = useVelaState(state => state.auth.revision);
  const persisted = useVelaState(state => state.downloads.persisted);
  const item = useVelaState(state => state.downloads.items.find(item => item.titleId === id));
  const preparation = useVelaState(state => state.downloads.preparing[id]);
  const scope = useContext(PickedTitleVersion);
  const picked = scope?.id === id ? scope.versionId : undefined;
  const [choices, setChoices] = useState<DownloadOptions | null>(null);
  const [showPreparation, setShowPreparation] = useState(false);
  const entry = useRef<ComponentRef<typeof FocusPressable>>(null);
  const cancelled = useRef(false);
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

  const stopped = item?.status === 'failed' || item?.status === 'paused';
  // An unfinished download of another version is replaced by the picked one, not continued.
  const otherVersion = stopped && !!picked && !!item?.versionId && item.versionId !== picked;
  // Play takes the version picked on this page, so a download does too; without a pick the server's own applies.
  const versionId = async () => picked ?? (await vela.catalogue.titleVersions(id).catch(() => null))?.selectedVersionId ?? undefined;
  const download = async (choice?: { versionId: string; qualityId?: string }) => {
    if (busy) return;
    setBusy(true);
    onError('');
    cancelled.current = false;
    try {
      let started: unknown;
      if (stopped && !otherVersion) {
        started = await vela.downloads.resume(id);
      } else {
        const version = choice?.versionId ?? await versionId();
        if (vela.getState().auth.revision !== revision) return;
        if (!choice) {
          const options = await vela.downloads.qualityOptions(id, version);
          if (vela.getState().auth.revision !== revision) return;
          if (options?.options.some(option => option.mode === 'convert' && option.qualityId) && options.versionId) {
            setChoices(options);
            return;
          }
        }
        started = await vela.downloads.enqueue(id, { versionId: version, qualityId: choice?.qualityId });
      }
      if (cancelled.current || vela.getState().auth.revision !== revision) return;
      // A browser that won't keep its storage turns Download into Save file; the note says why.
      if (!started && vela.getState().downloads.persisted === false && vela.getState().downloads.traits.engine === 'page') {
        vela.downloads.clearError();
        return;
      }
      setFailed(!started);
      if (!started) onError(vela.getState().downloads.error || 'Could not start the download');
    } catch (error) {
      if (vela.getState().auth.revision !== revision) return;
      setFailed(true);
      onError(displayErrorMessage(error, msg('media.ui.loadFailed')));
    } finally {
      if (choice) setChoices(null);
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
  const retry = (status === 'failed' && !otherVersion) || failed;
  const percent = downloadPercent(item);
  const saving = !item && offer.kind === 'save-file';
  const label = saving ? (busy ? 'Saving file' : saved ? 'Saved' : 'Save file')
    : downloaded ? 'Downloaded' : (busy || preparation) ? 'Preparing download' : status === 'downloading' ? 'Downloading' :
    status === 'queued' ? 'Download queued' : retry ? 'Retry download' : status === 'paused' && !otherVersion ? 'Resume download' : 'Download';
  const press = () => {
    if (saving) void saveFile();
    else if (preparation) setShowPreparation(true);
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
  const closeChoices = () => {
    if (preparation?.cancellable) {
      cancelled.current = true;
      vela.downloads.cancelPreparation(id);
    }
    if (!busy || preparation?.cancellable) {
      setChoices(null);
      setShowPreparation(false);
    }
  };
  const progress = preparation?.percent;
  return <>
    <ActionButton label={label} icon={saving ? (saved ? 'checkmark' : 'download') : retry && !downloaded ? 'restart' : status === 'queued' && !downloaded ? 'clock' : 'download'}
    testID="detail-download" disabled={(busy && !preparation) || (transferring && !downloaded && !switcher?.openDownloads)} round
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
    </ActionButton>
    <SheetModal open={!!choices || (showPreparation && !!preparation)} openedBy={lastInput()}
      dismissOnBackdrop={!busy && !preparation}
      scrim={look.ui.scrim} still={look.still} onRequestClose={closeChoices} initialFocus={entry}>
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { justifyContent: 'center', alignItems: 'center', padding: look.px(16) }]}>
        <ScrollView testID="download-quality-sheet" style={{ flexGrow: 0, flexShrink: 1, maxHeight: '90%',
          width: look.px(480), maxWidth: '100%', backgroundColor: look.ui.page, borderRadius: look.px(look.ui.radiusPanel) }}
          contentContainerStyle={{ padding: look.px(16), gap: look.px(8) }}>
          <Text accessibilityRole="header" style={look.text({ 'font-size': '22px', 'font-weight': '700' })}>
            {busy || preparation ? 'Preparing download' : 'Download quality'}
          </Text>
          {busy || preparation ? <Text testID="download-preparation-progress" accessibilityLiveRegion="polite"
            style={look.text({ color: '$ui.inkSecondary' })}>
            {progress == null ? 'Waiting for the server…' : `Preparing · ${progress}%`}
          </Text> : choices && downloadChoices(choices.options).map(({ option, label }, index) => {
            return <VersionControl key={option.qualityId} label={label} disabled={busy}
              controlRef={index === 0 ? entry : undefined} testID={`download-quality-${option.qualityId}`}
              run={() => void download({ versionId: choices.versionId, qualityId: option.mode === 'convert' ? option.qualityId : undefined })}>
              <Text style={look.text({ 'font-size': '16px', 'font-weight': '700' })}>{label}</Text>
              {option.estimatedBytes ? <Text style={look.text({ color: '$ui.inkSecondary' })}>
                {formatDownloadBytes(option.estimatedBytes)}
              </Text> : null}
            </VersionControl>;
          })}
          <VersionControl label={busy || preparation ? 'Cancel preparation' : 'Cancel'}
            controlRef={!choices || preparation ? entry : undefined} disabled={!!(busy || preparation) && !preparation?.cancellable}
            run={closeChoices}>
            <Text style={look.text({ 'font-size': '16px' })}>Cancel</Text>
          </VersionControl>
        </ScrollView>
      </View>
    </SheetModal>
  </>;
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
  const routeFocus = useRouteFocusContext();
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
      onFocus={() => { setFocus(true); routeFocus?.claim(); }} onBlur={() => setFocus(false)}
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
