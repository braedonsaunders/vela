// The host of a plugin screen or surface (docs/plugin-screens.md): reads its document (core's
// useScreenDocument), resolves it for this viewport in the active skin's look, opens its page
// (useScreenPage: data read and followed live while shown), and draws it with the skin renderer
// in a context whose holes read that page and the shared record pool. Presses inside it come
// here (SkinHost.screenPress) and become the fixed actions; what leaves the screen (opening a
// page or a route, playback, links, confirmations, toasts) is the app's (ScreenAppActions).
// Section routes, pages and W5's surface hosts all draw through ScreenView.
import { memo, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Platform, Text, View } from 'react-native';
import { useScreenDocument, useScreenPage, useVela, useVelaState } from '@vela/core/react';
import { displayErrorMessage, localeContext, msg, screenDocumentHref, type ScreenTarget } from '@vela/core';
import type { ScreenDocument, SurfaceContext } from '@vela/protocol/screen';
import type { ScreenPageState } from '../../../core/src/screens/types';
import { documentScale, fixedInterfaceScale } from '../css';
import { responsiveWidth } from '../tv-pixel-scale';
import { isTvFocus, isTvFormFactor } from '../tv-focus';
import type { ScreenPress, SkinHost } from '../host';
import { fill, holds, type RNode } from '../resolve';
import { ScreenActive } from '../screen-active';
import { createPageFocus, focusElement, PageFocusContext } from '../escape';
import { formFactor, resolveScreenForView, resolveScreenLoadingShelf, type ResolvedScreen } from '../resolve/screen';
import { FocusPressable } from '../focus';
import { failedScreenSources, hasVisibleRetry } from './transition';
import { devicePlatform, foldOpen } from './platform';
import { resolveUi } from '../resolve/ui';
import { SkinNodeFor, SkinRoot, SkinRoute } from '../render';
import { ScreenBlockRuntimeProvider, createScreenBlockRuntime, samePageWithoutRev, useBlockLook, type ScreenBlockRuntime } from '../blocks';
import { screenRoot } from './items';
import { holdDocument, type HeldDocument } from './held-document';
import { ParamWrites } from './param-writes';
import { openLinkRefusal } from '../blocks/action-validation';
import { useRemote } from '../widgets/player/remote';
import { viewerMovedSince } from '../route-focus';
import { allowsScreenActivation } from './opening-activation';

/** Where a `navigate` goes: a page of a plugin screen, or one of the app's built-in routes. */
export type ScreenDestination =
  | { kind: 'page'; screen: string; page: string; href: string; params: Record<string, string>; presentation?: string }
  | { kind: 'route'; route: 'title' | 'live' | 'guide' | 'search' | 'home' | 'library'; id: string };

/** What leaves the screen: the app performs it (routes, playback, platform dialogs). */
export interface ScreenAppActions {
  navigate(to: ScreenDestination): void;
  /** The page's params changed (setParam): the route updates its address (web history replaces). */
  setParams(params: Record<string, string>): void;
  /** `{channel}`, `{programme, channel, from}` or `{item}`, through the app's watch routes. */
  play(args: Record<string, string>): void;
  /** Present only while multiview is available (env.canMultiview). */
  multiview?(channel: string): void;
  openLink(href: string): void;
  back(): void;
  confirm(text: string): Promise<boolean>;
  toast(text: string): void;
  /** Surfaces: a toast dismissing itself; tuning the context's channel or an event's target. */
  dismiss?(): void;
  watch?(args: Record<string, string>): void;
}

export interface ScreenViewProps {
  target: ScreenTarget;
  href: string;
  params?: Record<string, string>;
  context?: SurfaceContext;
  /** The app's skin host for this place (the active document, viewport, images). */
  host: SkinHost;
  /** Shown now: the page follows its live topic only while shown, and re-reads when shown again. */
  active: boolean;
  actions: ScreenAppActions;
  /** Draw as a route (the page's scroll, route focus) rather than inline (a surface). */
  route?: boolean;
  /** The host is a top-level section, even while its document is still loading. */
  section?: boolean;
  /** Drawn when the document cannot be drawn by this client (default: an "update the app" line). */
  refused?: (reason: string) => ReactNode;
  /** Surfaces: the host's client-only context (chrome, pictureTime, delayed, the playing channel under a
   *  toast), read by the document's {context.*} holes but never sent to Ether nor part of the page key. */
  local?: SurfaceContext;
  /** Surfaces: nothing is drawn until the first read answers, and nothing when it fails or the
   *  document is refused (a surface that cannot draw is left out, never a skeleton or an error). */
  quiet?: boolean;
  /** Renderer 20, a page in an experience's shell: its key, under which its `sections` keep their scroll. */
  scrollKey?: string;
  /** Renderer 20: given the document's local state for app code (a keyboard shortcut opening the
   * shell's queue panel), as a press of `toggle` or `open`/`close` would change it. */
  handle?: MutableRefObject<ScreenStateHandle | null>;
}

/** The document's local state (`{state.*}`), driven from app code. */
export interface ScreenStateHandle {
  /** Flip a flag; `clear` flags close when it opens (Q: the queue, closing Sound). */
  toggle(flag: string, options?: { clear?: string[] }): void;
  set(flag: string, on: boolean): void;
  /** Whether a flag is up now. */
  isOn(flag: string): boolean;
}

const BOOL = /^(true|false)$/;
/** `name=value` or `name:value`: a state value, not a flag. */
function stateValue(flag: string): [string, string] | undefined {
  const m = /^([\w-]+)[=:](.*)$/.exec(flag);
  return m ? [m[1]!, m[2]!] : undefined;
}
const patchValue = (value: unknown): unknown => (typeof value === 'string' && BOOL.test(value) ? value === 'true' : value);

/** The arguments of a press without the ones that name the action itself. */
function without(args: Record<string, string>, ...names: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(args).filter(([name]) => !names.includes(name)));
}

interface ScreenOpening {
  time: number;
  repeatedAt: number;
}

function ScreenOpeningRemote({ opening }: { opening: ScreenOpening }) {
  useRemote(event => {
    if (event.eventType === 'longSelect' || event.eventType === 'select' && (event.repeatCount ?? 0) > 0) {
      opening.repeatedAt = Date.now();
    } else if (event.eventType === 'select' && event.eventKeyAction === 0) {
      opening.repeatedAt = -Infinity;
    }
  });
  return null;
}

/** A document resolved for this viewport and skin, or why it cannot be drawn. */
function useResolved(doc: ScreenDocument | undefined, host: SkinHost): { resolved?: ResolvedScreen; problem: string } {
  const { width, height } = host.viewport;
  const locale = localeContext();
  const scale = documentScale(host.viewport);
  // A built-in page takes the active skin's overrides of its experience (and its tokens and strings).
  const skin = host.doc.document;
  const fold = foldOpen(host.viewport);
  // The last document of this page that resolved: a newer one that cannot be drawn (a Studio draft
  // with an error) leaves it on screen instead of the failure.
  const lastGood = useRef<{ id: string; resolved: ResolvedScreen } | null>(null);
  return useMemo(() => {
    if (!doc) return { problem: '' };
    const id = `${doc.screen}/${doc.page}`;
    try {
      const resolved = resolveScreenForView(doc, { width, height, tv: isTvFormFactor(), platform: devicePlatform(), fold, scale, ...(host.viewport.pxStep ? { step: host.viewport.pxStep } : {}) },
        skin);
      if (resolved.warnings.length) console.warn(`${id}: ${resolved.warnings.join('; ')}`);
      lastGood.current = { id, resolved };
      return { resolved, problem: '' };
    } catch (error) {
      const problem = displayErrorMessage(error, msg('screen.unavailable'));
      if (lastGood.current?.id === id) {
        console.warn(`${id}: the new document cannot be drawn, the last one stays: ${problem}`);
        return { resolved: lastGood.current.resolved, problem: '' };
      }
      return { problem };
    }
  }, [doc, width, height, locale, skin, fold, scale, host.viewport.pxStep]);
}

const EMPTY_DRAW_DOCUMENT = { targetKey: '', value: undefined };

export function ScreenView({ target, href, params = {}, context, host, active, actions, route = true, section = false, refused, local, quiet = false, scrollKey, handle }: ScreenViewProps) {
  const vela = useVela();
  const incoming = useScreenDocument(href, !active);
  const holding = useRef<HeldDocument<NonNullable<typeof incoming.value>> | undefined>(undefined);
  holding.current = holdDocument(holding.current, target, incoming.value);
  const document = incoming.value || !holding.current ? incoming : { ...incoming, value: holding.current.value };
  const previewExpired = useVelaState(state => state.screens.preview?.expired === true);
  // Commit the route frame and subscribe to its data before compiling or mounting a cached page.
  // The deferred document belongs to this address, including when a retained route changes page.
  const targetKey = JSON.stringify(target);
  const deferPage = route || !!scrollKey;
  const drawDocument = useMemo(() => ({ targetKey, value: document.value }), [targetKey, document.value]);
  const deferredDocument = useDeferredValue(drawDocument, deferPage ? EMPTY_DRAW_DOCUMENT : drawDocument);
  const drawing = deferPage ? deferredDocument : drawDocument;
  const { resolved, problem } = useResolved(drawing.targetKey === targetKey ? drawing.value : undefined, host);
  const remotePage = active && route && !section && target.kind === 'screen' && isTvFocus();
  const address = target.kind === 'screen' ? target.page : '';
  const opening = useMemo<ScreenOpening>(() => ({ time: Date.now(), repeatedAt: -Infinity }),
    [active, target.id, address]);
  const openingFocus = useMemo(() => ({ settled: false }), [target.id, address]);
  // Only the params the page declares are read (an address may carry other keys); before the
  // document is known every given param goes, so the first read does not wait for it.
  const declared = document.value?.params;
  const pageParams = declared ? Object.fromEntries(Object.entries(params).filter(([name]) => name in declared)) : params;
  const paramWrites = useMemo(() => new ParamWrites(), [targetKey, href]);
  const request = useMemo(() => (active ? { target, href, params: pageParams, context, pinnedParams: paramWrites.pinsFor(pageParams) } : undefined),
    // Params and context by value: a new object with the same entries is the same page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active, href, targetKey, paramWrites, JSON.stringify(pageParams), JSON.stringify(context ?? null)]);
  // Before the effects of what is drawn (a tab strip pins its default in one).
  useLayoutEffect(() => { if (request) paramWrites.drawn(request.params); }, [paramWrites, request]);
  const { key, page: shown } = useScreenPage(request, route);
  // Hidden, the page stops following its topic; what it last drew stays until it is shown again.
  const last = useRef<{ key: string; page: ScreenPageState } | null>(null);
  if (shown) last.current = { key, page: shown };
  const held = shown ?? (!active || last.current?.key === key ? last.current?.page : undefined);
  // The host's client-only context joins what the page was opened with (it changes without a new read).
  const page = useMemo(() => (held && local ? { ...held, context: { ...held.context, ...local } } : held),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [held, JSON.stringify(local ?? null)]);
  const visible = useContext(ScreenActive);
  const focusActive = active && visible;
  const changing = useRef(false);
  const pageFocus = useMemo(() => target.kind === 'screen' && isTvFocus()
    ? createPageFocus(() => { openingFocus.settled = true; }, () => changing.current)
    : undefined, [openingFocus, target.kind]);
  const loadingChoices = !!page?.changing?.some(name => page.pending[name]);
  useLayoutEffect(() => {
    changing.current = loadingChoices;
    pageFocus?.contentChanged();
  }, [loadingChoices, pageFocus]);
  useLayoutEffect(() => {
    pageFocus?.setActive(focusActive);
    return () => pageFocus?.setActive(false);
  }, [focusActive, pageFocus]);
  const pageKey = key || last.current?.key || '';
  // The page root's reader subscribes to nothing: each node drawing a hole reads through its own
  // tracked reader over this pool (screen/scoped-reads.ts), so a pushed record redraws only its readers.
  const pool = vela.screens.records;
  const record = useCallback((key: string) => pool.get(key), [pool]);
  // A section's loading and failure nodes start below a shell bar that floats over the page.
  const look = useBlockLook();
  const [state, setState] = useState<Record<string, string>>({});
  const stateNow = useRef(state);
  stateNow.current = state;
  useEffect(() => {
    if (!handle) return;
    handle.current = {
      toggle: (flag, options) => setState(s => {
        const on = s[flag] !== 'true';
        return { ...s, ...(on ? Object.fromEntries((options?.clear ?? []).map(name => [name, ''])) : {}), [flag]: on ? 'true' : '' };
      }),
      set: (flag, on) => setState(s => ({ ...s, [flag]: on ? 'true' : '' })),
      isOn: flag => stateNow.current[flag] === 'true',
    };
    return () => { handle.current = null; };
  }, [handle]);
  // A plugin action's answer may carry a line to show (at most 200 characters), for a few seconds.
  const [toast, setToast] = useState('');
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4000);
    return () => clearTimeout(timer);
  }, [toast]);
  // A records frame moves only the page's rev: the page drawn stays the same object, so nothing
  // redraws but the nodes that read the pushed records (they subscribe themselves).
  const steady = useRef<ScreenPageState | undefined>(undefined);
  if (!page || !steady.current || !samePageWithoutRev(steady.current, page)) steady.current = page;
  const drawnPage = steady.current;
  const ctx = useMemo(() => (drawnPage ? screenRoot(drawnPage, record, state, pool) : undefined), [drawnPage, record, state, pool]);
  const loadingCtx = useMemo(() => screenRoot(LOADING, record, state, pool), [record, state, pool]);

  const doc = document.value;
  const navigate = useCallback((args: Record<string, string>) => {
    if (args.route) {
      actions.navigate({ kind: 'route', route: args.route as 'title', id: args.id ?? '' });
      return;
    }
    const screen = args.screen || (target.kind === 'screen' ? target.id : '');
    const pageName = args.page || 'index';
    const nextHref = !args.screen || args.screen === screen ? screenDocumentHref(href, pageName) : '';
    actions.navigate({ kind: 'page', screen, page: pageName, href: nextHref, params: without(args, 'page', 'screen') });
  }, [actions, href, target]);

  const screenLinkRefusal = useCallback<NonNullable<SkinHost['screenLinkRefusal']>>(
    (href, read) => openLinkRefusal(href, () => vela.screens.links(pageKey, read), Platform.isTV),
    [pageKey, vela],
  );

  const press = useCallback((p: ScreenPress) => {
    // Text for the app's own actions; plugin actions get the typed values (ScreenActionArg).
    const args: Record<string, string> = Object.fromEntries(Object.entries(p.args).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v)]));
    const flag = args.flag ?? p.arg;
    switch (p.action) {
      case 'navigate': navigate(args); return;
      case 'setParam': {
        // `name` (documents), `param` (the tabs block) or the plain argument.
        const name = args.name || args.param || p.arg;
        if (!name || !request || !pageKey) return;
        actions.setParams(paramWrites.next(request.params, name, args.value ?? '', (args.clear ?? '').split(',').filter(Boolean)));
        return;
      }
      case 'toggle': setState(s => ({ ...s, [flag]: s[flag] === 'true' ? '' : 'true' })); return;
      case 'open': {
        // `open name=value` sets a state value (tabs bound to state); `open name` sets a flag.
        const value = stateValue(flag);
        if (value) setState(s => ({ ...s, [value[0]]: value[1] }));
        else setState(s => ({ ...s, [flag]: 'true' }));
        return;
      }
      case 'close': setState(s => ({ ...s, [flag]: '' })); return;
      case 'only': {
        // The tabs block sets a state-bound tab as `only name:value`.
        const value = stateValue(flag);
        if (value) setState(s => ({ ...s, [value[0]]: value[1] }));
        else setState(s => (s[flag] === 'true' ? { ...s, [flag]: '' } : { ...Object.fromEntries(Object.keys(s).map(k => [k, ''])), [flag]: 'true' }));
        return;
      }
      case 'play': actions.play(args); return;
      case 'multiview': if (args.channel || p.arg) actions.multiview?.(args.channel || p.arg); return;
      case 'openLink': {
        const href = args.href ?? '';
        const reason = screenLinkRefusal(href);
        if (reason) {
          if (__DEV__) console.warn(`[Vela] openLink refused for ${p.control}: ${reason}`);
        } else actions.openLink(href);
        return;
      }
      case 'back': actions.back(); return;
      case 'retry': void vela.screens.retry(pageKey, args.source ? [args.source] : undefined); return;
      case 'dismiss': actions.dismiss?.(); return;
      case 'watch': actions.watch?.(args); return;
      case 'plugin': {
        const name = args.name ?? '';
        if (!name || !pageKey) return;
        const confirm = doc?.actions?.[name]?.confirm;
        void (async () => {
          if (confirm && !(await actions.confirm(confirm))) return;
          const o = p.optimistic;
          try {
            const answer = await vela.screens.action(pageKey, {
              name, args: Object.fromEntries(Object.entries(p.args).filter(([k]) => k !== 'name')), control: p.control,
              ...(o ? { optimistic: { ...(o.record ? { record: o.record } : {}), ...(o.source ? { source: o.source } : {}), path: o.path, value: patchValue(o.value) } } : {}),
            });
            if (answer?.toast) { setToast(answer.toast.slice(0, 200)); actions.toast(answer.toast.slice(0, 200)); }
            if (answer?.navigate) navigate(answer.navigate.args as Record<string, string>);
          } catch {
            // The optimistic patch is dropped by core; the control is no longer busy.
          }
        })();
        return;
      }
      default:
        // A skin action pressed inside a screen (none in documents Ether validates).
        host.dispatch(p.action, p.arg);
    }
  }, [actions, doc, host, navigate, request, pageKey, vela, screenLinkRefusal, paramWrites]);

  const allowScreenActivation = useCallback(() => {
    if (!active || remotePage && !allowsScreenActivation(Date.now(), opening.time, opening.repeatedAt)) return false;
    openingFocus.settled = true;
    return true;
  }, [active, opening, openingFocus, remotePage]);

  const pinScreenParam = useCallback((name: string, value: string) => {
    if (!request || !pageKey) return;
    const next = paramWrites.pin(request.params, name, value);
    if (next) actions.setParams(next);
  }, [actions, pageKey, paramWrites, request]);

  // Activation and request changes update behavior without changing the host keys every
  // mounted control reads. Handlers called by the committed tree see the latest request.
  const handlers = useRef({ press, pinScreenParam, allowScreenActivation, active });
  useLayoutEffect(() => { handlers.current = { press, pinScreenParam, allowScreenActivation, active }; },
    [press, pinScreenParam, allowScreenActivation, active]);
  const callbacks = useMemo(() => ({
    screenPress: (event: ScreenPress) => handlers.current.press(event),
    pinScreenParam: (name: string, value: string) => handlers.current.pinScreenParam(name, value),
    allowScreenActivation: () => handlers.current.allowScreenActivation(),
  }), []);
  const canMultiview = !!actions.multiview;
  const screenHost = useMemo<SkinHost>(() => ({
    ...host,
    env: { ...host.env, load: page?.load ?? 'loading', error: page?.error ?? '', canMultiview, canPlay: true, isTV: isTvFormFactor(), platform: devicePlatform(),
      form: formFactor({ width: host.viewport.width, height: host.viewport.height, tv: isTvFormFactor(), fold: foldOpen(host.viewport) }),
      fold: foldOpen(host.viewport) ? host.viewport.fold!.posture as 'book' | 'tabletop' : '' },
    ...callbacks,
    screenLinkRefusal,
  }), [host, page?.load, page?.error, canMultiview, callbacks, screenLinkRefusal]);
  const deferredHost = useDeferredValue(screenHost);
  // env.canVisualize is the app's to say (host.env.canVisualize): false where it does not say.
  // A page in an experience's shell scrolls by its root `sections`; any other root gets a second scroller.
  useEffect(() => {
    if (scrollKey && resolved && resolved.tree.kind !== 'sections') console.warn(`${href}: an experience page's root is a sections block (this one is ${resolved.tree.kind}); its column will not scroll as one`);
  }, [scrollKey, resolved, href]);
  const title = resolved && ctx ? fill(resolved.title, ctx, screenHost.env) : '';
  const firstFocus = resolved?.focusInitial && ctx && isTvFocus() ? fill(resolved.focusInitial, ctx, screenHost.env) : '';
  const loadingInSections = route && resolved?.tree.kind === 'sections' && (!page || page.load === 'loading');
  const loadingNode = loadingInSections ? resolved?.loading : undefined;
  const loadingRoot = loadingInSections ? resolved?.tree : undefined;
  const restoreScrollKey = section ? `section:${targetKey}` : undefined;
  const runtime = useMemo<ScreenBlockRuntime>(() => createScreenBlockRuntime(
    (node, at) => SkinNodeFor({ node: node as RNode, ctx: at }),
    {
      requestNeeds: sources => { if (pageKey) void vela.screens.need(pageKey, sources); },
      loadNextPage: source => { if (pageKey && handlers.current.active) void vela.screens.nextSourcePage(pageKey, source); },
      pageTitle: title,
      loadingNode, loadingRoot,
      presentation: doc?.presentation === 'page' ? 'page' : 'section',
      scrollKey, restoreScrollKey,
      // Blocks that hold the named element make it the preferred focus from their first frame.
      ...(firstFocus ? { focusInitial: firstFocus } : {}),
    },
  ), [pageKey, vela, title, doc?.presentation, scrollKey, restoreScrollKey, firstFocus, loadingNode, loadingRoot]);

  // The element the document names first (focus.initial) takes focus once the page draws; without
  // it (a final game has no Watch button) route focus gives the first control or reading stop.
  const initial = page?.load === 'ready' ? firstFocus : '';
  useEffect(() => {
    // On a TV only, as route focus: the web and touch screens never draw focus before the viewer
    // uses the keyboard (other pages leave the web's first focus to the browser).
    if (!initial || !focusActive || !isTvFocus()) return;
    if (openingFocus.settled) return;
    let tries = 0;
    const timer = setInterval(() => {
      if (!openingFocus.settled && !viewerMovedSince(opening.time) && !focusElement(initial, false, pageFocus) && ++tries <= 20) return;
      openingFocus.settled = true;
      clearInterval(timer);
    }, 100);
    return () => clearInterval(timer);
  }, [initial, focusActive, opening, openingFocus, pageFocus]);
  // A Studio preview whose token is no longer live: one message for the whole tab (core's flag).
  if (previewExpired) return quiet ? null : <Refused host={host} reason="" expired />;
  // A document that failed to read again keeps drawing the one it had (core keeps it ready).
  const statusTop = route && document.value?.presentation === 'section' ? look.barTop : 0;
  const retryDocument = () => {
    if (pageKey && incoming.load === 'failed') void vela.screens.retry(pageKey);
    else void vela.screens.loadDocument(href, true);
  };
  const reason = problem || (document.load === 'failed' && !resolved ? document.error : '');
  if (reason) return quiet ? null : refused
    ? <>{refused(reason)}<ScreenRetry host={host} retry={retryDocument} /></>
    : <Refused host={host} reason={reason} retry={retryDocument} />;
  if (quiet && (!resolved || !ctx || !page || page.load !== 'ready')) return null;
  // A page already read only waits for its own drawing: no placeholder flashes on a quick device.
  if (!resolved) return <ScreenLoadingShelf host={host} inset={section ? look.barTop : 0} waitMs={document.value ? DRAWING_GRACE_MS : 0} />;
  // Keep the same sections scroller mounted from its opening placeholder through the first answer.
  const status = !loadingInSections && page?.load !== 'ready';
  const statusInset = page?.load === 'failed' ? 0 : statusTop;
  const node = page?.load === 'failed' ? resolved.failure
    : status ? resolved.loading : resolved.tree;
  const missingRetry = page?.load === 'failed' && !hasVisibleRetry(node, ctx, screenHost.env);
  const failedSources = page?.load === 'ready' && !hasVisibleRetry(node, ctx, screenHost.env) ? failedScreenSources(page) : [];
  return (
    <PageFocusContext.Provider value={pageFocus ?? null}>
      {remotePage && <ScreenOpeningRemote opening={opening} />}
      <Draw host={deferPage ? deferredHost : screenHost} node={node} ctx={ctx ?? loadingCtx}
        runtime={runtime} route={route} {...(status ? { status: statusInset } : {})} />
      {!quiet && missingRetry && <ScreenRetry host={host} retry={() => { void vela.screens.retry(pageKey); }} />}
      {!quiet && failedSources.length > 0 &&
        <ScreenRetry host={host} retry={() => { void vela.screens.retry(pageKey, failedSources); }} />}
      {/* A confirmation must not replace the page and detach its focused control. */}
      {toast ? <ScreenActionToast host={host} text={toast} /> : null}
    </PageFocusContext.Provider>
  );
}

function ScreenActionToast({ host, text }: { host: SkinHost; text: string }) {
  const scale = fixedInterfaceScale(host.viewport);
  const ui = resolveUi(host.doc.document.ui);
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 32 * scale, alignItems: 'center' }}>
      <Text testID="screen-toast" accessibilityLiveRegion="polite" style={{ maxWidth: 520 * scale, paddingHorizontal: 18 * scale, paddingVertical: 10 * scale, borderRadius: 12 * scale,
        overflow: 'hidden', backgroundColor: ui.popover, color: ui.ink, fontSize: 14 * scale, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

const DRAWING_GRACE_MS = 150;

function ScreenLoadingShelf({ host, inset, waitMs }: { host: SkinHost; inset: number; waitMs: number }) {
  const [shown, setShown] = useState(waitMs === 0);
  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => setShown(true), waitMs);
    return () => clearTimeout(timer);
  }, [shown, waitMs]);
  const { width } = host.viewport;
  const skin = host.doc.document;
  const layoutWidth = responsiveWidth(width, host.viewport.tvInterfaceSize !== undefined);
  const tree = useMemo(() => resolveScreenLoadingShelf(skin, layoutWidth), [skin, layoutWidth]);
  return (
    <View testID="screen-document-loading" accessibilityRole="progressbar" accessibilityLabel={msg('ui.findingTitles')}
      style={{ flex: 1, paddingTop: inset, overflow: 'hidden' }}>
      {shown && <SkinRoot host={host} node={tree} />}
    </View>
  );
}

const LOADING: ScreenPageState = { href: '', key: '', params: {}, sources: {}, pending: {}, errors: {}, load: 'loading', rev: 0 };

/** The page's tree (its sections scroll and keep clear of the shell themselves); or, with `status`
 * (the points to keep clear at the top), its loading or failure node filling the page below the
 * shell's bar, as the built-in Sports screen drew its skeleton and failure. */
const Draw = memo(function Draw({ host, node, ctx, runtime, route, status }: { host: SkinHost; node: RNode; ctx: ReturnType<typeof screenRoot>; runtime: ScreenBlockRuntime; route: boolean; status?: number }) {
  return (
    <ScreenBlockRuntimeProvider value={runtime}>
      {status !== undefined
        ? <View style={{ flex: 1, paddingTop: status }}><SkinRoot host={host} node={node} ctx={ctx} /></View>
        : route ? <SkinRoute host={host} node={node} ctx={ctx} /> : <SkinRoot host={host} node={node} ctx={ctx} />}
    </ScreenBlockRuntimeProvider>
  );
});

/** A document this client cannot draw: a newer renderer, a block it lacks, a broken document. */
function Refused({ host, reason, expired = false, retry }: { host: SkinHost; reason: string; expired?: boolean; retry?: () => void }) {
  const ui = resolveUi(host.doc.document.ui);
  const scale = fixedInterfaceScale(host.viewport);
  const update = /renderer|update|needs /i.test(reason);
  if (expired) return (
    <View testID="screen-preview-expired" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 * scale }}>
      <Text style={{ color: ui.ink, fontSize: 18 * scale, fontWeight: '700', textAlign: 'center' }}>{msg('screen.previewExpired')}</Text>
    </View>
  );
  return (
    <View testID="screen-refused" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 * scale, gap: 10 * scale }}>
      <Text style={{ color: ui.ink, fontSize: 18 * scale, fontWeight: '700', textAlign: 'center' }}>
        {msg(update ? 'screen.updateRequired' : 'screen.unavailable')}
      </Text>
      {reason !== msg('screen.unavailable') &&
        <Text style={{ color: ui.inkQuiet, fontSize: 14 * scale, textAlign: 'center' }}>{reason}</Text>}
      {retry && <ScreenRetry host={host} retry={retry} />}
    </View>
  );
}


function ScreenRetry({ host, retry }: { host: SkinHost; retry(): void }) {
  const ui = resolveUi(host.doc.document.ui);
  const scale = fixedInterfaceScale(host.viewport);
  return (
    <FocusPressable accessibilityRole="button" testID="screen-retry" onPress={retry}
      style={{ alignSelf: 'center', paddingHorizontal: 20 * scale, paddingVertical: 12 * scale,
        borderRadius: 24 * scale, backgroundColor: ui.popover }}>
      <Text style={{ color: ui.ink, fontSize: 16 * scale, fontWeight: '600' }}>{msg('ui.tryAgain')}</Text>
    </FocusPressable>
  );
}
