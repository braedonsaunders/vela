// VelaEmbedView on the web and the desktop apps (Electron, WebView2): an iframe of the player URL. The
// sandbox lets the player run as its own origin but never navigate this page or open windows.
import { createElement, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { VelaEmbedViewProps } from './types';
import { commandDelivery } from './command-delivery';

export type { VelaEmbedViewProps } from './types';

interface DesktopCompanions {
  canListen: boolean;
  call(method: 'reserve' | 'revoke' | 'close', slot?: number, hints?: unknown): Promise<string | boolean | null>;
  subscribe(listener: (event: unknown) => void): () => void;
}

const desktopCompanions = () => typeof window === 'undefined' ? undefined :
  (window as Window & { __VELA_COMPANION_CONTROLLERS__?: DesktopCompanions }).__VELA_COMPANION_CONTROLLERS__;
export function canListenForCompanions(): boolean { return desktopCompanions()?.canListen === true; }

/** Browsers and the desktop hosts can embed. */
export function canEmbed(): boolean {
  return typeof document !== 'undefined';
}

export function canLaunchPluginApp(): boolean {
  return canEmbed();
}

const axisNames = ['lx', 'ly', 'rx', 'ry'];
const keyboardButtons: Record<string, number> = {
  ArrowUp: 12, ArrowDown: 13, ArrowLeft: 14, ArrowRight: 15, Enter: 9, Space: 0,
};

export function VelaEmbedView({ playerUrl, handshake, interactive, command, layout, pageHideMessage, companionBundle, inputActive, keyboardCodes, suspended, onMenuRequest,
  onMessage, onFailure, onLayout, accessibilityLabel, testID, style }: VelaEmbedViewProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const inputTarget = useRef<HTMLDivElement | null>(null);
  const companionHost = desktopCompanions();
  const localCompanions = useRef(false);
  const nonce = useRef('');
  const [deliverOnce] = useState(commandDelivery);
  const bundle = useRef(companionBundle);
  bundle.current = companionBundle;
  const handlers = useRef({ onMessage, onFailure, onMenuRequest });
  handlers.current = { onMessage, onFailure, onMenuRequest };
  useEffect(() => {
    let origin: string;
    try { origin = new URL(playerUrl).origin; } catch {
      handlers.current.onFailure('invalid-url');
      return;
    }
    let heard = false;
    const receive = (event: MessageEvent) => {
      // Only the player's own frame, from the player's origin.
      if (event.origin !== (interactive ? 'null' : origin) || event.source !== frame.current?.contentWindow || typeof event.data !== 'string') return;
      heard = true;
      handlers.current.onMessage(event.data);
    };
    window.addEventListener('message', receive);
    const timer = interactive ? undefined : setInterval(() => {
      if (heard) { clearInterval(timer); return; }
      try { frame.current?.contentWindow?.postMessage(handshake, origin); } catch { /* the frame is still loading */ }
    }, 250);
    return () => {
      clearInterval(timer);
      window.removeEventListener('message', receive);
    };
  }, [playerUrl, handshake, interactive]);
  useEffect(() => {
    if (!interactive || !companionHost?.canListen) return;
    const unsubscribe = companionHost.subscribe(payload => {
      if (!nonce.current || !localCompanions.current) return;
      frame.current?.contentWindow?.postMessage(JSON.stringify({
        protocol: 'ether.clientLaunch', version: 1, type: 'controllerInput', nonce: nonce.current, payload,
      }), '*');
    });
    return () => {
      unsubscribe();
      localCompanions.current = false;
      nonce.current = '';
      void companionHost.call('close').catch(() => undefined);
    };
  }, [interactive, companionHost, playerUrl]);
  useEffect(() => {
    if (!interactive || !suspended || !companionHost?.canListen) return;
    localCompanions.current = false;
    void companionHost.call('close').catch(() => undefined);
  }, [companionHost, interactive, suspended]);
  useEffect(() => {
    if (interactive && inputActive && !suspended) inputTarget.current?.focus({ preventScroll: true });
  }, [interactive, inputActive, suspended]);
  useEffect(() => {
    if (!interactive || suspended) return;
    const emit = (payload: object) => {
      if (!nonce.current) return;
      frame.current?.contentWindow?.postMessage(JSON.stringify({
        protocol: 'ether.clientLaunch', version: 1, type: 'controllerInput', nonce: nonce.current, payload: { slot: 1, ...payload },
      }), '*');
    };
    const pressed = new Set<number>();
    const pressedKeys = new Set<string>();
    const axes = new Map<number, number>();
    let menuDown = false;
    let previousIndex: number | undefined;
    let raf: number;
    const reset = () => {
      if (pressed.size || axes.size || pressedKeys.size) emit({ type: 'reset' });
      pressed.clear();
      axes.clear();
      pressedKeys.clear();
      previousIndex = undefined;
    };
    const button = (index: number, down: boolean) => {
      if (pressed.has(index) === down) return;
      if (down) pressed.add(index); else pressed.delete(index);
      emit({ type: 'standardButton', index, down });
    };
    const poll = () => {
      const device = Array.from(navigator.getGamepads?.() ?? []).find(candidate => candidate?.mapping === 'standard');
      if (previousIndex !== undefined && device?.index !== previousIndex) reset();
      previousIndex = device?.index;
      const menu = !!device?.buttons[16]?.pressed;
      if (menu && !menuDown) handlers.current.onMenuRequest?.();
      menuDown = menu;
      if (inputActive && device) {
        for (let index = 0; index < 16; index++) button(index, !!device.buttons[index]?.pressed);
        for (const [index, axis] of axisNames.entries()) {
          const raw = device.axes[index] ?? 0;
          const value = Math.abs(raw) < 0.18 ? 0 : Math.round(raw * 1000) / 1000;
          if (value === (axes.get(index) ?? 0)) continue;
          if (value) axes.set(index, value); else axes.delete(index);
          emit({ type: 'axis', axis, value });
        }
      }
      raf = requestAnimationFrame(poll);
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
          (event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable]'))) return;
      if (event.code === 'Escape' && event.type === 'keydown' && !event.repeat) {
        event.preventDefault();
        handlers.current.onMenuRequest?.();
      } else if (inputActive && (keyboardCodes
        ? event.target === inputTarget.current && keyboardCodes.includes(event.code)
        : Object.hasOwn(keyboardButtons, event.code) &&
          !(event.target instanceof HTMLElement && event.target.closest('button, a, [role=button]')))) {
        event.preventDefault();
        const down = event.type === 'keydown';
        if (!keyboardCodes) {
          button(keyboardButtons[event.code]!, down);
          return;
        }
        if (pressedKeys.has(event.code) === down) return;
        if (down) pressedKeys.add(event.code); else pressedKeys.delete(event.code);
        emit({ type: 'key', code: event.code, down });
      }
    };
    const target = inputTarget.current;
    target?.addEventListener('blur', reset);
    raf = requestAnimationFrame(poll);
    window.addEventListener('blur', reset);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', key);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('blur', reset);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', key);
      target?.removeEventListener('blur', reset);
      reset();
    };
  }, [inputActive, interactive, keyboardCodes, suspended]);
  useEffect(() => {
    if (!interactive || !command) return;
    const pass = () => frame.current?.contentWindow?.postMessage(command, '*');
    const message = JSON.parse(command) as { type: string; nonce: string; id: string; payload?: { slot?: number; background?: boolean } };
    if (!deliverOnce(message.nonce, message.id)) return;
    nonce.current = message.nonce;
    if (!companionHost?.canListen) { pass(); return; }
    if (message.type === 'quit' || message.type === 'suspend' || (message.type === 'pause' && message.payload?.background)) {
      void companionHost.call('close').catch(() => undefined);
      localCompanions.current = false;
    }
    if (message.type !== 'reserveController' && message.type !== 'revokeController') { pass(); return; }
    const slot = message.payload?.slot;
    const method = message.type === 'reserveController' ? 'reserve' : 'revoke';
    let stopped = false;
    void companionHost.call(method, slot, bundle.current ? JSON.parse(bundle.current) : undefined).then(result => {
      if (stopped) return;
      if (!result) { pass(); return; }
      const reply = { protocol: 'ether.clientLaunch', version: 1, nonce: message.nonce };
      if (typeof result === 'string') {
        localCompanions.current = true;
        handlers.current.onMessage(JSON.stringify({ ...reply, type: 'controllerReserved', payload: { slot, url: result, transport: 'lan' } }));
      }
      handlers.current.onMessage(JSON.stringify({ ...reply, type: 'ack', id: message.id }));
    }).catch(() => { if (!stopped) pass(); });
    return () => { stopped = true; };
  }, [command, companionHost, deliverOnce, interactive]);
  const layoutKey = layout?.key;
  const layoutMessage = layout?.message;
  useEffect(() => {
    if (interactive && layoutMessage) frame.current?.contentWindow?.postMessage(layoutMessage, '*');
  }, [interactive, layoutKey, layoutMessage, playerUrl]);
  useEffect(() => {
    if (!interactive || !pageHideMessage) return;
    const hide = () => frame.current?.contentWindow?.postMessage(pageHideMessage, '*');
    window.addEventListener('pagehide', hide);
    return () => window.removeEventListener('pagehide', hide);
  }, [interactive, pageHideMessage]);
  return (
    <View style={style} testID={testID} onLayout={onLayout}>
      {createElement('div', {
        ref: inputTarget,
        tabIndex: interactive ? -1 : undefined,
        style: { width: '100%', height: '100%', outline: 'none' },
      }, createElement('iframe', {
        ref: frame,
        src: playerUrl,
        title: accessibilityLabel,
        // The host menu must remain above the player, including when the browser is fullscreen.
        allow: interactive ? "gamepad 'none'; fullscreen 'none'; autoplay *" : 'autoplay; encrypted-media; picture-in-picture; fullscreen',
        allowFullScreen: interactive ? undefined : true,
        referrerPolicy: interactive ? 'no-referrer' : 'strict-origin-when-cross-origin',
        sandbox: interactive ? 'allow-scripts' : 'allow-scripts allow-same-origin allow-presentation',
        'data-testid': testID ? `${testID}-frame` : undefined,
        style: { border: 0, width: '100%', height: '100%', display: 'block', backgroundColor: '#000' },
      }))}
    </View>
  );
}
