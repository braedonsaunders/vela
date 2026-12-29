import { SYMBOLS } from '../icons';
import { useNativeMixedList } from '../native-list';
import { audioCardsOf, msg, type Card, type TitleActions } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { forwardRef, Fragment, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TVFocusGuideView,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeSyntheticEvent,
  type ViewStyle,
} from 'react-native';
import { useRefreshOwnerFeaturesOnOpen } from '../owner-features';
import { cardContextActions, supportsTitleActions, type CardContextAction, type CardPress } from '../card-context-actions';
import { cardMenuViewport, placeAtPoint, placeAtRect, type Point, type Rect, type Size } from '../card-context-placement';
import { isMenuPress, macPlatform, passRightClickThrough } from '../context-menu-reopen';
import { DismissScope, notePress, type Focusable } from '../escape';
import Reanimated from 'react-native-reanimated';
import { MOTION, presenceStyle } from '../presence';
import { FocusPressable } from '../focus';
import { InsetFocusRing } from '../focus-ring';
import { supportsOutsetFocusShadow } from '../tv-focus';
import { episodeSpoilerCard } from '../episode-spoilers';
import { useHost } from '../host';
import { useMultiview } from './multiview/context';
import { MINI_PLAYER_HEIGHT } from './media/player';
import { Glyph } from './common/controls';
import { useModalClose } from './common/use-modal-close';
import { useWatchFeedback } from './watch-feedback';
import { useLook } from './common/look';
import { cardMenuBackground } from '../resolve/ui';

export type CardMenuAnchor = { kind: 'point'; point: Point } | { kind: 'card'; rect: Rect };
export type CardMenuOpenMode = 'pointer' | 'touch' | 'keyboard' | 'tv';

interface Props {
  card: Card;
  primary: CardPress;
  href?: string;
  anchor: CardMenuAnchor;
  mode: CardMenuOpenMode;
  opener: Focusable | null;
  continueWatching?: boolean;
  /** The card is listed as this playlist entry (music: Remove from this playlist). */
  playlistEntry?: { playlistId: string; entryId: string };
  /** Music: the liked state the music app holds for this title, and how it likes or unlikes one
   * (its hearts and liked lists change with it). Without it the menu asks the title's actions. */
  favorite?: { on: boolean; set(on: boolean): Promise<void> };
  close(): void;
}

const web = Platform.OS === 'web';
const PANEL_WIDTH = 316;

function episodeLine(card: Card): string {
  if (card.kind !== 'episode' || (!card.seasonNumber && !card.episodeNumber)) return '';
  return msg('cardMenu.episodeNumber', {
    season: card.seasonNumberLabel || String(card.seasonNumber),
    episode: card.episodeNumberLabel || String(card.episodeNumber),
  });
}

function restore(target: Focusable | null): void {
  requestAnimationFrame(() => {
    if (target?.requestTVFocus) target.requestTVFocus();
    else target?.focus?.();
  });
}

async function copyLink(href: string): Promise<void> {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    await navigator.clipboard.writeText(href);
    return;
  }
  const field = document.createElement('textarea');
  field.value = href;
  field.setAttribute('readonly', '');
  Object.assign(field.style, { position: 'fixed', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  if (!copied) throw new Error(msg('cardMenu.copyLinkFailed'));
}

type DismissMenu = (returnFocus?: boolean, afterClose?: () => void) => void;

export function CardContextMenu({ card: item, primary, href, anchor, mode, opener, continueWatching, playlistEntry, favorite, close }: Props) {
  useRefreshOwnerFeaturesOnOpen(`${item.kind}:${item.id}`);
  const host = useHost();
  const card = episodeSpoilerCard(item, host.env.episodeSpoilers);
  const vela = useVela();
  const showFeedback = useWatchFeedback();
  const [management, setManagement] = useState<TitleActions | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setManagement(undefined);
    if (!supportsTitleActions(card)) return () => { live = false; };
    void vela.catalogue.titleActions(card.id)
      .then(actions => { if (live) setManagement(actions); })
      .catch(() => { if (live) setManagement(null); });
    return () => { live = false; };
  }, [vela, card.id, card.kind]);

  const link = web && href ? new URL(href, window.location.href).href : undefined;
  const multiview = useMultiview() !== null;
  const liked = favorite?.on;
  const { canPlaylists, favoritesAllowed } = host.env;
  const actions = useMemo(() => cardContextActions(card, primary, management, { continueWatching, playlists: canPlaylists, favoritesAllowed, href: link, multiview, playlistEntry: canPlaylists ? playlistEntry : undefined, liked }), [card, primary, management, continueWatching, canPlaylists, favoritesAllowed, link, multiview, playlistEntry, liked]);
  const run = useCallback(async (item: CardContextAction, dismiss: DismissMenu) => {
    if (busy) return;
    if (item.command.kind === 'dispatch') {
      const { action, arg } = item.command;
      dismiss(false, () => {
        notePress(opener, `${primary.action}:${primary.arg}`);
        host.dispatch(action, arg);
      });
      return;
    }
    if (item.command.kind === 'openLink') {
      dismiss(false);
      window.open(item.command.href, '_blank', 'noopener,noreferrer');
      return;
    }
    if (item.command.kind === 'audio') {
      const op = item.command.op;
      dismiss(false);
      const cards = await audioCardsOf(vela, card);
      if (op === 'play') vela.audio.play({ items: cards, index: 0, source: card.media?.role === 'track' ? undefined : { id: card.id, name: card.name, kind: card.kind === 'playlist' ? 'playlist' : 'title' } });
      else if (op === 'next') vela.audio.playNext(cards);
      else vela.audio.addToQueue(cards);
      return;
    }
    if (item.command.kind === 'removeEntry') {
      setBusy(true);
      await vela.playlists.removeEntry(item.command.playlistId, item.command.entryId);
      dismiss();
      return;
    }
    if (item.command.kind === 'copyLink') {
      setBusy(true);
      setError('');
      try {
        await copyLink(item.command.href);
        dismiss();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : msg('cardMenu.copyLinkFailed'));
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setError('');
    try {
      const change = item.command.change;
      if (favorite && change.favorite !== undefined && Object.keys(change).length === 1) {
        // The music app likes it: its hearts, Liked Songs and Your Library change with it.
        await favorite.set(change.favorite);
        dismiss();
        return;
      }
      await vela.catalogue.setTitleWatch(card.id, change, card);
      if (change.notInterested === true) showFeedback(card.id, card.name, management?.watch.thumbsUp === true);
      // A like from here shows in Liked Songs and Your Library as one from the heart does: their
      // lists are read again (they were read once and kept, so the new like never appeared).
      if ('favorite' in item.command.change) {
        const role = card.media?.role;
        if (vela.music.likedAvailable && role) void vela.music.liked(role, false, true);
      }
      dismiss();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : msg('cardMenu.actionFailed'));
      setBusy(false);
    }
  }, [busy, card, favorite, host, management, opener, primary.action, primary.arg, showFeedback, vela]);

  return <AnchoredContextMenu title={card.name} meta={episodeLine(card)} anchor={anchor} mode={mode}
    opener={opener} actions={actions} busy={busy} error={error} close={close} run={run} />;
}

type MenuAction = Pick<CardContextAction, 'id' | 'label' | 'group' | 'tone'> & {
  icon: CardContextAction['icon'] | 'hide' | 'up' | 'down';
};

export function AnchoredContextMenu<Action extends MenuAction>({ title, meta, anchor, mode, opener, actions, busy = false, error, close, run }: {
  title: string;
  meta?: string;
  anchor: CardMenuAnchor;
  mode: CardMenuOpenMode;
  opener: Focusable | null;
  actions: Action[];
  busy?: boolean;
  error?: string;
  close(): void;
  run(action: Action, dismiss: DismissMenu): void;
}) {
  const host = useHost();
  const look = useLook('sheet');
  const NativeList = useNativeMixedList();
  const { fontScale } = useWindowDimensions();
  const [menuSize, setMenuSize] = useState<Size>({ width: look.sheetPx(PANEL_WIDTH), height: 1 });
  const first = useRef<ComponentRef<typeof FocusPressable> | null>(null);
  const guide = useRef<Focusable | null>(null);
  const layerRef = useRef<unknown>(null);
  const pressedInLayer = useRef(false);
  const panelRef = useRef<unknown>(null);

  // Reveal the panel once placed and keep it opaque throughout its entrance and exit.
  const measured = menuSize.height > 1;
  const still = look.still || Platform.isTV;
  const [leaving, setLeaving] = useState(false);
  const leave = useCallback(() => {
    if (leaving) return;
    if (still) { close(); return; }
    setLeaving(true);
    setTimeout(close, MOTION.quick);
  }, [leaving, still, close]);

  const focusFirst = mode === 'keyboard' || mode === 'tv';
  useEffect(() => {
    if (NativeList || !focusFirst || menuSize.height <= 1) return;
    const frame = requestAnimationFrame(() => {
      const target = first.current as unknown as Focusable | null;
      if (target?.requestTVFocus) target.requestTVFocus();
      else target?.focus?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [NativeList, focusFirst, menuSize.height]);

  // While something is queued the mini player floats over every screen, above this menu too (on
  // iPhone it has a window of its own): the menu fits above it, or its last items sat under the bar
  // and a tap on "Go to album" opened Now Playing.
  const queued = useVelaState(state => !!state.audio.queue);
  const dock = queued ? look.sheetPx(MINI_PLAYER_HEIGHT) + Math.max(look.sheetPx(14), host.viewport.insets.bottom + look.sheetPx(10)) : 0;
  const viewport = cardMenuViewport(host.viewport, host.viewport.insets.bottom, dock);
  const placement = anchor.kind === 'point'
    ? placeAtPoint(anchor.point, menuSize, viewport)
    : placeAtRect(anchor.rect, menuSize, viewport);

  const pendingAction = useRef<(() => void) | undefined>(undefined);
  const [handoff, setHandoff] = useState(false);
  const finishHandoff = useCallback(() => {
    close();
    pendingAction.current?.();
  }, [close]);
  const finishClose = useModalClose(!handoff, !handoff, finishHandoff);
  // Navigation waits for the modal's controller to dismiss before presenting the next screen.
  const dismiss = useCallback<DismissMenu>((returnFocus = true, afterClose) => {
    if (pendingAction.current || leaving) return;
    if (afterClose) {
      pendingAction.current = afterClose;
      setHandoff(true);
      return;
    }
    if (returnFocus) { leave(); restore(opener); }
    else close();
  }, [close, leave, leaving, opener]);

  // A right-click outside the open menu goes to the page under it (context-menu-reopen.ts): this
  // menu closes at once (no leaving motion, which would close the next menu opened in its place)
  // and the card there opens its own menu at the pointer. Over this menu the browser's never opens.
  useEffect(() => {
    if (!web) return;
    const mac = macPlatform();
    const layer = () => layerRef.current as unknown as HTMLElement | null;
    const panel = () => panelRef.current as unknown as HTMLElement | null;
    const onPress = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!isMenuPress(event, mac) || !target || !layer()?.contains(target) || panel()?.contains(target)) return;
      if (pendingAction.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      passRightClickThrough(layer());
      dismiss(false);
      restore(opener);
    };
    const onContextMenu = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target || !layer()?.contains(target)) return;
      event.preventDefault();
      // No press came first (a long touch, a pen): the right-click on the backdrop still closes.
      if (!panel()?.contains(target) && !pendingAction.current) { dismiss(false); restore(opener); }
    };
    // A browser can retarget the opening long-press's click to the menu on finger-up.
    const onPointerDown = (event: PointerEvent) => {
      if (layer()?.contains(event.target as Node)) pressedInLayer.current = true;
    };
    const onClick = (event: MouseEvent) => {
      if (pressedInLayer.current || event.detail === 0 || !layer()?.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    if (mode === 'touch') {
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('click', onClick, true);
    }
    document.addEventListener('mousedown', onPress, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    return () => {
      if (mode === 'touch') {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('click', onClick, true);
      }
      document.removeEventListener('mousedown', onPress, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
    };
  }, [dismiss, mode, opener]);

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setMenuSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
  };
  const panelStyle = look.box({
    width: `${PANEL_WIDTH}px`,
    'max-width': 'calc(100vw - 24px)',
    'max-height': 'calc(100vh - 24px)',
    padding: '6px',
    'border-radius': '13px',
    'background-color': cardMenuBackground(look.ui),
    border: '1px solid $ui.glassEdge',
    'box-shadow': '0px 18px 60px $ui.shadow',
  });
  const skin = `${host.doc.id} ${host.doc.name}`.toLowerCase();
  const kids = skin.includes('kids');
  const broadcast = skin.includes('broadcast');
  const radius = look.sheetPx(kids ? 20 : broadcast ? 5 : 13);
  const Trap = Platform.isTV ? TVFocusGuideView : View;

  return (
    // Keep the scope on top until the handoff completes so Back cannot reach the page below.
    <DismissScope open dismiss={() => dismiss()} guide={guide}>
      {/* The native modal's window stacks above the card, including its Android elevation. */}
      <Modal visible={!handoff} transparent onDismiss={finishClose} onRequestClose={() => dismiss()} supportedOrientations={['portrait', 'landscape']}>
        <View ref={layerRef as never} style={StyleSheet.absoluteFill} accessibilityViewIsModal importantForAccessibility="yes" pointerEvents={leaving || handoff ? 'none' : 'auto'}>
          <FocusPressable
            style={StyleSheet.absoluteFill}
            onPress={() => dismiss()}
            accessibilityRole="button"
            accessibilityLabel={msg('ui.close')}
            focusable={false}
            testID="card-context-dismiss"
          />
          <Reanimated.View
            ref={panelRef as never}
            onLayout={onLayout}
            testID="card-context-menu"
            accessibilityRole="menu"
            accessibilityLabel={msg('cardMenu.actionsFor', { title })}
            style={[
              panelStyle,
              { borderRadius: radius },
              {
                position: 'absolute', left: placement.x, top: placement.y, maxHeight: Math.max(0, viewport.height - look.sheetPx(24)), overflow: 'hidden',
              } as ViewStyle,
              presenceStyle(measured && !leaving, { opacity: 1, scale: 0.96, y: -4 }, still, MOTION.enter, MOTION.quick),
              still ? null : { transitionProperty: 'transform' } as ViewStyle,
              measured ? null : { opacity: 0 },
            ]}
          >
            <View style={{ paddingHorizontal: look.sheetPx(12), paddingTop: look.sheetPx(9), paddingBottom: look.sheetPx(10), gap: look.sheetPx(2) }}>
              <Text numberOfLines={1} style={look.text({
                'font-size': kids ? '15px' : '13px',
                'font-weight': kids ? '750' : '650',
                'letter-spacing': broadcast ? '0.06em' : '0',
                'text-transform': broadcast ? 'uppercase' : 'none',
                color: '$ui.ink',
              })}>{title}</Text>
              {meta ? <Text style={look.text({ 'font-size': '12px', 'font-weight': '550', color: '$ui.inkQuiet' })}>{meta}</Text> : null}
            </View>
            <View style={[look.box({ height: '1px', 'background-color': '$ui.glassEdge' }), { marginHorizontal: look.sheetPx(6) }]} />
            {NativeList ? <>
              <NativeList autoFocus={focusFirst} active={!leaving && !handoff} onClose={() => dismiss()} still={still}
                rows={actions.map(action => ({ id: action.id, testID: `card-context-${action.id}`, title: action.label,
                  kind: 'action', icon: SYMBOLS[menuSymbols[action.icon]], disabled: busy, warning: action.tone === 'warning' }))}
                onPick={({ id }) => {
                  const action = actions.find(item => item.id === id);
                  if (action && !pendingAction.current && !leaving) run(action, dismiss);
                }}
                style={{ flexShrink: 1, minHeight: 0, height: actions.length * look.sheetPx(42) * Math.max(1, fontScale) }}
                look={{ height: look.sheetPx(42), inset: look.sheetPx(1), titleSize: look.sheetPx(14), titleWeight: kids ? '650' : '480',
                  font: look.text({ 'font-size': '14px' }).fontFamily, radius: look.sheetPx(kids ? 14 : broadcast ? 3 : 9),
                  padding: look.sheetPx(10), gap: look.sheetPx(11), ink: look.ui.ink, secondary: look.ui.inkSecondary,
                  accent: look.ui.accent, warning: look.ui.live, focus: look.ui.controlHover, focusEdge: look.ui.accent }} />
              {error ? <Text accessibilityRole="alert" style={[look.text({ 'font-size': '13px', color: '$ui.accent' }), { padding: 10 }]}>{error}</Text> : null}
            </> : <ScrollView style={{ flexGrow: 0, flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ gap: look.sheetPx(2) }} keyboardShouldPersistTaps="handled">
              <Trap
                ref={Platform.isTV ? (guide as never) : undefined}
                {...(Platform.isTV ? { autoFocus: true, trapFocusUp: true, trapFocusDown: true, trapFocusLeft: true, trapFocusRight: true } : {})}
                style={{ gap: look.sheetPx(2) }}
              >
                {actions.map((action, index) => (
                  <Fragment key={action.id}>
                    {index > 0 && actions[index - 1]?.group !== action.group
                      ? <View style={[look.box({ height: '1px', 'background-color': '$ui.glassEdge' }), { marginHorizontal: look.sheetPx(6), marginVertical: 4 }]} />
                      : null}
                    <MenuItem
                      ref={index === 0 ? first : undefined}
                      action={action}
                      disabled={busy}
                      radius={kids ? 14 : broadcast ? 3 : 9}
                      bold={kids}
                      run={() => { if (!pendingAction.current && !leaving) run(action, dismiss); }}
                    />
                  </Fragment>
                ))}
              </Trap>
              {error ? <Text accessibilityRole="alert" style={[look.text({ 'font-size': '13px', color: '$ui.accent' }), { padding: 10 }]}>{error}</Text> : null}
            </ScrollView>}
          </Reanimated.View>
        </View>
      </Modal>
    </DismissScope>
  );
}

const menuSymbols: Record<MenuAction['icon'], string> = {
  play: 'play-fill', restart: 'restart', info: 'info', checked: 'check-circle', unchecked: 'circle',
  external: 'external', copy: 'copy', 'thumbs-up': 'thumbs-up', 'thumbs-down': 'thumbs-down',
  heart: 'heart', 'heart-filled': 'heart-fill', bookmark: 'bookmark', 'bookmark-filled': 'bookmark-fill',
  remove: 'remove', hide: 'eye-off', show: 'layers', season: 'list', 'playlist-add': 'playlist-add', multiview: 'multiview',
  up: 'arrow-up', down: 'arrow-down', 'play-next': 'play-next', queue: 'queue', artist: 'artist', album: 'album',
};

const MenuItem = forwardRef<ComponentRef<typeof FocusPressable>, {
  action: MenuAction;
  disabled: boolean;
  radius: number;
  bold: boolean;
  run(): void;
}>(function MenuItem({ action, disabled, radius, bold, run }, ref) {
  const look = useLook('sheet');
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pressed, setPressed] = useState(false);
  const highlighted = hover || focus;
  const insetRing = focus && !supportsOutsetFocusShadow();
  const warning = action.tone === 'warning';
  const colour = warning ? look.ui.live : look.ui.ink;
  const move = (event: NativeSyntheticEvent<unknown> & { key?: string; currentTarget?: unknown }) => {
    if (!web) return;
    const key = event.key ?? (event as unknown as { nativeEvent?: { key?: string } }).nativeEvent?.key;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key ?? '')) return;
    const target = event.currentTarget as unknown as HTMLElement;
    const items = Array.from(target.closest('[role="menu"]')?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const at = items.indexOf(target);
    const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : (at + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
    (event as unknown as { preventDefault(): void; stopPropagation(): void }).preventDefault();
    (event as unknown as { preventDefault(): void; stopPropagation(): void }).stopPropagation();
  };
  return (
    <FocusPressable
      ref={ref}
      onPress={run}
      disabled={disabled}
      focusable={!disabled}
      accessibilityRole="menuitem"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled }}
      testID={`card-context-${action.id}`}
      {...(web ? { onKeyDown: move as never } : {})}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
      onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
      style={[
        look.box({
          'min-height': '40px', padding: '7px 10px', 'justify-content': 'center',
          'border-radius': `${radius}px`,
          ...(highlighted ? { 'background-color': '$ui.controlHover' } : {}),
          border: focus ? '1px solid $ui.glassEdgeStrong' : '1px solid transparent',
          ...(focus && !insetRing ? { 'box-shadow': '0px 0px 0px 2px $ui.accent' } : {}),
        }),
        web ? ({ outlineStyle: 'none' } as unknown as ViewStyle) : null,
        pressed ? { opacity: 0.7, transform: [{ scale: 0.985 }] } : null,
        disabled ? { opacity: 0.5 } : null,
      ]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
        <View style={{ width: 22, height: 22, alignItems: 'center', justifyContent: 'center', opacity: warning ? 0.82 : 0.92 }}>
          <Glyph symbol={menuSymbols[action.icon]} size={18} color={colour} />
        </View>
        <Text style={[look.text({ 'font-size': '14px', 'font-weight': bold || highlighted ? '650' : '480', color: '$ui.ink' }), warning ? { color: colour, opacity: 0.88 } : null]}>{action.label}</Text>
      </View>
      {insetRing && <InsetFocusRing corners={{ borderRadius: radius }} />}
    </FocusPressable>
  );
});
