import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';
import { msg, reminderNow, VelaError, type ReminderNotice } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { FocusGroup } from '../blocks/sound/controls';
import { useHost } from '../host';
import { Glyph, Press } from '../widgets/guide/parts';
import { usePlayerLook, type PlayerLook } from '../widgets/player/look';
import { ReminderWarning, reminderKey } from './reminder-warning';

type Answer = 'watch' | 'dismiss';
interface Notice {
  item: ReminderNotice;
  error?: string;
  seconds: number;
  automatic: boolean;
  ready: boolean;
  busy: boolean;
  show(): void;
  hide(): void;
  answer(action: Answer): void;
  clear(): void;
}

const ReminderContext = createContext<Notice | null>(null);

function refusal(error: unknown): string {
  const details = error instanceof VelaError ? error.detail.details : undefined;
  return msg(details && 'recording' in details && details.recording === true ? 'liveReminder.recordingFull' : 'liveReminder.noStream');
}

/** The notice and its answer stay with the viewer while the active route supplies its surface. */
export function ReminderNoticeProvider({ children, watch }: {
  children: ReactNode;
  watch(channelId: string): Promise<void>;
}) {
  const vela = useVela();
  const auth = useVelaState(state => state.auth.revision);
  const offered = useVelaState(state => state.ownerFeatures.liveRemindersAvailable === true);
  const state = useVelaState(current => current.reminders);
  const warning = useMemo(() => new ReminderWarning(), [auth]);
  const [, paint] = useState(0);
  const [pending, setPending] = useState<number>();
  const [failure, setFailure] = useState<{ auth: number; item: ReminderNotice; message: string }>();
  const answering = useRef<{ auth: number } | null>(null);
  const failed = failure?.auth === auth ? failure : undefined;
  const busy = pending === auth;
  const serverNow = reminderNow(state);
  const items = useMemo(() => offered && state.connected ? state.items : [], [offered, state.connected, state.items]);
  const available = serverNow === undefined ? [] : items.filter(item => serverNow < Date.parse(item.expiresAt));
  const item = failed?.item ?? available[0];
  const key = item && reminderKey(item);

  useLayoutEffect(() => {
    warning.update(state.connected, items);
    paint(value => value + 1);
  }, [warning, state.connected, items]);
  useEffect(() => {
    if (!state.connected || !items.length) return;
    const timer = setInterval(() => paint(value => value + 1), 200);
    return () => clearInterval(timer);
  }, [state.connected, items.length]);

  const act = useCallback(async (chosen: ReminderNotice, action: Answer, automatic = false) => {
    const before = vela.getState();
    const current = before.reminders;
    const local = performance.now();
    const currentTime = reminderNow(current, local);
    if (before.auth.revision !== auth || answering.current?.auth === auth || currentTime === undefined) return;
    const count = current.items.filter(item => currentTime < Date.parse(item.expiresAt)).length;
    const allowance = warning.action(chosen, local, currentTime, count, current.connected);
    if (!allowance.allowed || automatic && !allowance.watch) return;
    const attempt = answering.current = { auth };
    setPending(auth);
    try {
      const accepted = await vela.reminders.answer(chosen, action);
      if (accepted?.answer === 'watch' && vela.getState().auth.revision === auth &&
          (!automatic || vela.getState().reminders.connected)) await watch(accepted.channelId);
    } catch (error) {
      if (vela.getState().auth.revision === auth) setFailure({ auth, item: chosen, message: refusal(error) });
    } finally {
      if (answering.current === attempt) {
        answering.current = null;
        setPending(undefined);
      }
    }
  }, [auth, vela, warning, watch]);

  const timing = item && serverNow !== undefined
    ? warning.action(item, performance.now(), serverNow, available.length, state.connected)
    : undefined;
  useEffect(() => {
    if (timing?.watch && item && !busy && !failed) void act(item, 'watch', true);
  }, [act, timing?.watch, item, busy, failed]);

  const show = useCallback(() => {
    if (!item) return;
    const current = vela.getState().reminders;
    const local = performance.now(), server = reminderNow(current, local);
    if (!current.connected || server === undefined) return;
    warning.show(item, local, server, current.items.filter(other => Date.parse(other.expiresAt) > server).length);
    paint(value => value + 1);
  }, [item, vela, warning]);
  const hide = useCallback(() => { if (key) warning.hide(key); }, [warning, key]);

  const notice = offered && item && (state.connected || failed) ? {
    item, seconds: timing?.seconds ?? 0, automatic: !!timing?.automatic,
    ready: !!timing?.allowed, busy: !!busy, error: failed?.message,
    show, hide, answer: (action: Answer) => { void act(item, action); },
    clear: () => setFailure(undefined),
  } : null;
  return <ReminderContext.Provider value={notice}>{children}</ReminderContext.Provider>;
}

/** Draw inside the focused route's window, including full-screen native playback. */
export function ReminderNoticeLayer({ origin }: { origin?: string }) {
  const value = useContext(ReminderContext);
  return value ? <ReminderCard key={reminderKey(value.item)} {...value} origin={origin} /> : null;
}

function ReminderCard({ item, seconds, automatic, ready, busy, error, show, hide, answer, clear, origin }: Notice & { origin?: string }) {
  const look = usePlayerLook();
  const { viewport } = useHost();
  useLayoutEffect(() => hide, [hide]);
  const size = look.size;
  const gutter = look.gutter;
  const channel = [item.channelNumber, item.channelName].filter(Boolean).join(' · ');
  const caption = item.uncertain ? msg('liveReminder.uncertain') : automatic && seconds <= 30
    ? msg('liveReminder.switching', { seconds }) : seconds
      ? msg(automatic ? 'liveReminder.switchesIn' : 'liveReminder.startsIn', { minutes: Math.ceil(seconds / 60) }) : msg('liveReminder.startsNow');
  const width = Math.min(size(420), viewport.width - 2 * gutter);
  const logo = safeLogo(item.channelLogo, origin);
  return (
    <View pointerEvents="box-none" style={styles.layer}>
      <View testID="live-reminder-notice" onLayout={show}
        style={{ position: 'absolute', top: viewport.insets.top + gutter, right: Math.max(gutter, (viewport.width < width + 3 * gutter ? (viewport.width - width) / 2 : viewport.insets.right)),
          width, padding: size(14), gap: size(13), borderRadius: look.radiusPanel, backgroundColor: look.raised,
          borderColor: look.glassEdge, borderWidth: 1, boxShadow: `0px 8px 24px ${look.shadow}` }}>
        <View style={styles.facts}>
          {logo ? <Image source={{ uri: logo }} contentFit="contain" style={{ width: size(48), height: size(40) }} />
            : <Glyph name="bell" color={look.accent} size={size(24)} />}
          <View style={styles.title}>
            <Text style={look.text(13, 650, look.accent)}>{caption}{channel ? ` · ${channel}` : ''}</Text>
            <Text numberOfLines={2} accessibilityRole="header" style={look.text(17, 700)}>{item.title}</Text>
          </View>
        </View>
        {error ? <Text style={look.text(14)}>{error}</Text> : null}
        <FocusGroup style={styles.actions}>
          {error ? <NoticeButton look={look} label={msg('liveReminder.keepWatching')} action={clear} enabled preferred /> : <>
            <NoticeButton look={look} label={msg(automatic ? 'liveReminder.cancel' : 'liveReminder.watch')}
              action={() => answer(automatic ? 'dismiss' : 'watch')} enabled={ready && !busy} preferred />
            <NoticeButton look={look} label={msg(automatic ? 'liveReminder.watch' : 'liveReminder.dismiss')}
              action={() => answer(automatic ? 'watch' : 'dismiss')} enabled={ready && !busy} />
          </>}
        </FocusGroup>
      </View>
    </View>
  );
}

function safeLogo(path: string | undefined, origin: string | undefined): string | undefined {
  if (!path || !origin) return;
  try {
    const url = new URL(path, origin);
    if (url.origin === new URL(origin).origin && !url.username && !url.password && !url.hash) return url.href;
  } catch {}
}

function NoticeButton({ look, label, action, enabled, preferred = false }: {
  look: PlayerLook; label: string; action(): void; enabled: boolean; preferred?: boolean;
}) {
  return (
    <Press containedFocus label={label} onPress={enabled ? action : undefined} focusable={enabled} disabled={!enabled}
      hasTVPreferredFocus={enabled && preferred && look.tv}
      style={({ focused, hovered }) => ({
        flex: 1, minHeight: look.size(40), justifyContent: 'center', alignItems: 'center', borderRadius: look.radiusControl,
        backgroundColor: preferred ? look.ink : look.controlHover, paddingHorizontal: look.size(10),
        borderWidth: 2, borderColor: focused ? look.accent : hovered ? look.glassEdge : 'transparent', opacity: enabled ? 1 : 0.65,
      })}>
      <Text style={look.text(15, 650, preferred ? look.raised : look.ink)}>{label}</Text>
    </Press>
  );
}

const styles = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, zIndex: 1000 },
  facts: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flex: 1, gap: 3 },
  actions: { flexDirection: 'row', gap: 8 },
});
