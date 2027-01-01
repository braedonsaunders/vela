import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, Text, TVFocusGuideView } from 'react-native';
import { msg } from '@vela/core';
import { fixedInterfaceScale } from '../css';
import { focusOn, type Focusable } from '../escape';
import { FocusPressable } from '../focus';
import type { SkinHost } from '../host';
import { resolveUi } from '../resolve/ui';
import { useRouteFocusContext, viewerDirectionVersion } from '../route-focus';
import { ScreenActive } from '../screen-active';
import { isTvFocus, tvFocusOutline, type TvFocusGuideRef } from '../tv-focus';
import { RevealContext } from '../tv-reveal';
import { mayHandOffRetry } from '../widgets/common/retry-policy';

export const PageOwnsRetry = createContext(false);

interface RetryProps {
  host: SkinHost;
  retry(): void | Promise<void>;
  visible?: boolean;
  working?: boolean;
  align?: 'center' | 'flex-start';
  testID?: string;
  target?(): Focusable | null | undefined;
  onGone?(): void;
  inset?: { side: number; top: number };
}

/** Keep the same native button until the next read has answered and its replacement has focus. */
export function ScreenRetry({ host, retry, visible = true, working, align = 'center', testID = 'screen-retry', target, onGone, inset }: RetryProps) {
  const [held, setHeld] = useState(visible);
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const focus = useRef(false);
  const pressed = useRef(false);
  const running = useRef(false);
  const reveal = useContext(RevealContext);
  const active = useContext(ScreenActive);
  const routeFocus = useRouteFocusContext();
  const button = useRef<ComponentRef<typeof FocusPressable>>(null);
  const top = useRef(0);
  const latest = useRef({ target, onGone });
  useLayoutEffect(() => { latest.current = { target, onGone }; }, [target, onGone]);
  const showing = visible || (held && !!working);
  useLayoutEffect(() => {
    if (showing) { setHeld(true); return; }
    if (!held) return;
    const done = () => { pressed.current = false; setHeld(false); latest.current.onGone?.(); };
    if (!isTvFocus() || !mayHandOffRetry(pressed.current, focus.current, active, true)) { done(); return; }
    const direction = viewerDirectionVersion();
    let frame = requestAnimationFrame(() => {
      const next = latest.current.target?.();
      if (!next || !mayHandOffRetry(pressed.current, focus.current, active, viewerDirectionVersion() === direction)) { done(); return; }
      focusOn(next);
      frame = requestAnimationFrame(done);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, held, showing]);
  if (!showing && !held) return null;
  const ui = resolveUi(host.doc.document.ui);
  const scale = fixedInterfaceScale(host.viewport);
  const pending = busy || working || !visible;
  return <FocusPressable ref={button} accessibilityRole="button" testID={testID} accessibilityState={{ busy: pending }}
    onLayout={inset && showing ? event => { top.current = event.nativeEvent.layout.y - inset.top; } : undefined}
    onFocus={() => { focus.current = true; setFocused(true); if (button.current) reveal?.(button.current); }}
    onBlur={() => { focus.current = false; setFocused(false); }}
    onPress={async () => {
      if (pending || running.current) return;
      running.current = true;
      pressed.current = true;
      routeFocus?.claim();
      setBusy(true);
      try { await retry(); }
      catch { /* The read owner reports its failure. */ }
      finally { running.current = false; setBusy(false); }
    }}
    style={[tvFocusOutline(focused, ui.accent, host.viewport.tvInterfaceSize), {
      alignSelf: align, paddingHorizontal: 20 * scale, paddingVertical: 12 * scale, borderRadius: 24 * scale,
      ...inset && { marginHorizontal: inset.side, marginTop: inset.top },
      ...inset && !showing && { position: 'absolute', top: top.current, left: 0, zIndex: 1 },
      backgroundColor: ui.popover, flexDirection: 'row', alignItems: 'center', gap: 8 * scale,
    }]}>
    {pending && <ActivityIndicator size="small" color={ui.ink} />}
    <Text style={{ color: ui.ink, fontSize: 16 * scale, fontWeight: '600' }}>{msg('ui.tryAgain')}</Text>
  </FocusPressable>;
}

/** Give a page that showed a retry one focus guide for its content. */
export function PageRetry({ children, ...props }: RetryProps & { children: ReactNode }) {
  const [guided, setGuided] = useState(false);
  const guide = useRef<TvFocusGuideRef>(null);
  if (props.visible && isTvFocus() && !guided) setGuided(true);
  return <>
    {guided ? <TVFocusGuideView ref={guide} autoFocus style={{ flex: 1 }}>{children}</TVFocusGuideView> : children}
    <ScreenRetry {...props} target={() => guide.current} />
  </>;
}
