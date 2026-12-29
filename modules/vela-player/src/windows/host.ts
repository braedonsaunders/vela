import { earliestMediaEnd, fullscreenHost, mediaAttachmentKey } from '@vela/player-api';
import type { VelaPlayerProps, WebPlayerHost } from '@vela/player-api';
import { readSubtitlePreferences, updateSubtitlePreference } from '../../web/engine/universal/subtitles/preferences';
import type { SubtitlePreferences } from '../../web/engine/universal/subtitles/types';
import { desktopMediaAuthorization, isDesktopNativeHost, lastNativeCapabilities, listen, send } from './bridge';
import { embeddedBitmapSubtitles } from './embedded-subtitles';
import { snapshotMatchesPlan, windowsSnapshot } from './snapshot';

let sequence = 0;
/** The native mount drawing beneath the page: the latest one, until its fallback or disposal. */
let beneath: string | null = null;
const beneathListeners = new Set<(on: boolean) => void>();
const setBeneath = (id: string | null) => {
  const changed = (beneath === null) !== (id === null);
  beneath = id;
  if (changed) for (const listener of beneathListeners) listener(id !== null);
};

/** Whether a native video is composited beneath the page. */
export function onVideoBeneathPage(listener: (on: boolean) => void): () => void {
  beneathListeners.add(listener);
  listener(beneath !== null);
  return () => beneathListeners.delete(listener);
}

/** Reveal native video behind the page and restore the page on dispose or browser fallback. */
function seeThrough(node: HTMLElement): () => void {
  const saved: [HTMLElement, string, string, string, string][] = [];
  const styleSheet = document.createElement('style');
  styleSheet.textContent = ':fullscreen::backdrop { background: transparent !important; }';
  // A transparent title modal can keep Home painted even when Watch hides the title.
  // Suppress inactive route layers alongside the focused Watch branch, outside its chrome.
  if (node.closest('[data-testid="watch-stage"]')) {
    styleSheet.textContent += `
      :has([data-testid="watch-stage"]:not([inert] *)) > [inert] { display: none !important; }
    `;
  }
  document.head.appendChild(styleSheet);
  for (let element: HTMLElement | null = node; element; element = element.parentElement) {
    const style = element.style;
    saved.push([element, style.getPropertyValue('background-color'), style.getPropertyPriority('background-color'),
      style.getPropertyValue('background-image'), style.getPropertyPriority('background-image')]);
    style.setProperty('background-color', 'transparent', 'important');
    style.setProperty('background-image', 'none', 'important');
  }
  return () => {
    styleSheet.remove();
    for (const [element, color, colorPriority, image, imagePriority] of saved) {
      element.style.setProperty('background-color', color, colorPriority);
      element.style.setProperty('background-image', image, imagePriority);
    }
  };
}

/** Subtitle appearance is the page's preference (shared with the browser engine); libmpv draws it. */
function serializable(props: VelaPlayerProps, subtitles: SubtitlePreferences) {
  let command = props.command?.type === 'fullscreen' || props.command?.type === 'subtitleStyle' ? undefined : props.command;
  // An explicit server path (including Original on a capped plan) is a session switch.
  if (command?.type === 'quality' && command.renditionId?.startsWith('path:')) {
    command = { id: command.id, type: 'switchPath', pathId: command.renditionId.slice(5) };
  }
  const plan = props.plan;
  const path = plan?.paths.find(path => path.id === plan.selectedPathId);
  return { plan: plan ? embeddedBitmapSubtitles(plan, lastNativeCapabilities()) : null, attachmentKey: mediaAttachmentKey(path), earliestEnd: earliestMediaEnd(plan?.durationSeconds),
    command, recoveryRefusal: props.recoveryRefusal, active: props.active, metadata: props.metadata, serverError: props.serverError, subtitleAppearance: subtitles,
    pgsWindow: props.pgsWindow, audioShaping: props.audioShaping };
}
export function createWindowsPlayerHost(node: HTMLElement, initial: VelaPlayerProps, fallback?: (props: VelaPlayerProps) => WebPlayerHost): WebPlayerHost {
  const id = `windows-player-${++sequence}`;
  let props = initial;
  let subtitles = readSubtitlePreferences();
  let styleId = 0;
  const restorePage = seeThrough(node);
  setBeneath(id);
  const restore = () => {
    restorePage();
    if (beneath === id) setBeneath(null);
  };
  let browser: WebPlayerHost | undefined;
  let revision = 0;
  const publishCaptionInsets = () => {
    const { width, height } = node.getBoundingClientRect();
    if (!width || !height) return;
    const insets = props.captionInsets;
    // mpv's text margins are symmetric, in units of a 720px reference height.
    // Align toward the unoccluded side when the column is narrower on one edge.
    const left = insets?.left ?? 0, right = insets?.right ?? 0;
    const margin = Math.min(width * 0.46, Math.max(left, right)) * 720 / height;
    send({ kind: 'caption-insets', id, insets: insets ?? {}, mpv: {
      align: right > left ? 'left' : left > right ? 'right' : 'center',
      margin: Math.max(19, Math.ceil(margin)),
      textScale: insets?.textHeight === undefined ? 1 : insets.textHeight / height,
      lift: Math.min(100, (insets?.bottom ?? 0) * 100 / height),
      // mpv exposes one vertical margin for unstyled subtitles, in 720px units.
      verticalMargin: Math.max(34, Math.ceil((insets?.top ?? 0) * 720 / height)),
    } });
  };
  // The desktop shells consume single commands. Give sound updates their own native IDs
  // so the viewer's transport command can follow them in the same bridge update.
  let nativeCommandId = 0;
  let sentCommand: { original: number; native: number } | undefined;
  let sentSound: VelaPlayerProps['sound'];
  const publish = () => {
    const version = ++revision;
    const next = props;
    const deliver = (attachment = {}) => {
      const fields = { ...serializable(next, subtitles), ...attachment };
      const { command } = fields;
      const sendProps = (command: typeof fields.command) => {
        // Authorization can supersede the initial publish before any message reaches the shell.
        send({ kind: mounted ? 'update' : 'mount', id, props: { ...fields, command } });
        mounted = true;
      };
      if (next.plan && next.sound !== sentSound) {
        sentSound = next.sound;
        if (next.sound?.muted !== undefined) sendProps({ id: ++nativeCommandId, type: 'mute', muted: next.sound.muted });
        if (next.sound?.volume !== undefined) sendProps({ id: ++nativeCommandId, type: 'volume', value: next.sound.volume });
      }
      if (command && command.id !== sentCommand?.original) {
        nativeCommandId = Math.max(nativeCommandId + 1, command.id);
        sentCommand = { original: command.id, native: nativeCommandId };
        sendProps({ ...command, id: sentCommand.native });
      } else {
        sendProps(undefined);
      }
    };
    if (!isDesktopNativeHost()) {
      deliver();
      publishCaptionInsets();
      return;
    }
    void desktopMediaAuthorization(next).then(attachment => {
      if (disposed || browser || version !== revision || !attachment) return;
      deliver(attachment);
      bounds();
    });
  };
  let mounted = false;
  let disposed = false;
  const bounds = () => {
    if (disposed || browser) return;
    // Both shells place the native video at the picture's rectangle (it moves into the Up Next inset).
    const rect = node.getBoundingClientRect();
    send({ kind: 'bounds', id, bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scaleFactor: window.devicePixelRatio } });
    if (mounted) publishCaptionInsets();
  };
  const observer = new ResizeObserver(bounds);
  observer.observe(node);
  window.addEventListener('resize', bounds);
  window.addEventListener('scroll', bounds, true);
  document.addEventListener('fullscreenchange', bounds);
  let fullscreenId = initial.command?.type === 'fullscreen' ? initial.command.id : 0;
  const unsubscribe = listen(message => {
    if (message.kind !== 'event' || message.id !== id) return;
    if (browser || disposed) return;
    switch (message.event) {
      case 'fallback':
        if (fallback) {
          send({ kind: 'dispose', id });
          restore();
          browser = fallback(props);
        }
        break;
      case 'snapshot': if (snapshotMatchesPlan(message.value, props)) props.onSnapshot?.(windowsSnapshot(message.value, props, subtitles)); break;
      case 'error': props.onError?.(message.value as Parameters<NonNullable<VelaPlayerProps['onError']>>[0]); break;
      case 'command': {
        const result = message.value as Parameters<NonNullable<VelaPlayerProps['onCommand']>>[0];
        if (sentCommand && result.id === sentCommand.native) props.onCommand?.({ ...result, id: sentCommand.original });
        break;
      }
      case 'observation': props.onObservation?.(message.value as Parameters<NonNullable<VelaPlayerProps['onObservation']>>[0]); break;
      case 'session-command': props.onSessionCommand?.(message.value as Parameters<NonNullable<VelaPlayerProps['onSessionCommand']>>[0]); break;
      case 'session-refresh': props.onSessionRefresh?.(message.value as Parameters<NonNullable<VelaPlayerProps['onSessionRefresh']>>[0]); break;
      case 'close': if (window.history.length > 1) window.history.back(); else window.location.assign('/vela'); break;
    }
  });
  publish();
  bounds();
  return {
    update(next) {
      const captionOnly = next.captionInsets !== props.captionInsets &&
        next.plan === props.plan && next.command === props.command && next.recoveryRefusal === props.recoveryRefusal &&
        next.sound === props.sound && next.audioShaping === props.audioShaping && next.active === props.active && next.serverError === props.serverError && next.metadata === props.metadata;
      props = next;
      if (browser) { browser.update(next); return; }
      if (captionOnly) { publishCaptionInsets(); return; }
      if (next.command?.type === 'fullscreen' && next.command.id > fullscreenId) {
        fullscreenId = next.command.id;
        void Promise.resolve(fullscreenHost()?.toggle()).catch(() => {});
      }
      const command = next.command;
      if (command?.type === 'subtitleStyle' && command.id > styleId) {
        styleId = command.id;
        try {
          subtitles = updateSubtitlePreference(subtitles, command.value);
          next.onCommand?.({ id: command.id, ok: true });
        } catch (error) {
          next.onCommand?.({ id: command.id, ok: false, failure: { kind: 'action', message: error instanceof Error ? error.message : 'Invalid subtitle style', recoverable: true } });
        }
      }
      publish();
    },
    dispose() {
      disposed = true;
      browser?.dispose();
      observer.disconnect();
      window.removeEventListener('resize', bounds);
      window.removeEventListener('scroll', bounds, true);
      document.removeEventListener('fullscreenchange', bounds);
      unsubscribe();
      restore();
      send({ kind: 'dispose', id });
    },
  };
}
