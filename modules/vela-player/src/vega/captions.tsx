import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { CaptionInsets, PlaybackPlan } from '@vela/player-api';
import { SubtitleCueIndex, type SubtitleTextCue } from '../../web/engine/universal/subtitles/text';
import { needsVegaCaptionWindow, readCaptionWindow, vegaCaptionDocument, vegaCaptionTime } from './caption-window';

export function VegaCaptions({ position, delay, plan, insets, onError }: {
  position(): number;
  delay: number;
  plan?: PlaybackPlan;
  insets?: CaptionInsets;
  onError(message: string | null): void;
}) {
  const { url, format } = vegaCaptionDocument(plan) ?? {};
  const delayRef = useRef(delay);
  delayRef.current = delay;
  const [active, setActive] = useState<SubtitleTextCue[]>([]);
  const report = useRef(onError);
  report.current = onError;

  useEffect(() => {
    setActive([]);
    report.current(null);
    if (!url) return;
    let complete = false;
    let request: AbortController | undefined;
    let nextPoll = 0;
    let windowStart = -1;
    let previous: SubtitleTextCue[] = [];
    let index = new SubtitleCueIndex([]);
    const update = () => {
      const now = vegaCaptionTime(position(), delayRef.current);
      if (!Number.isFinite(now)) return;
      const windowed = format === 'webvtt-window';
      if (!complete && (windowStart < 0 || (windowed && needsVegaCaptionWindow(windowStart, now)))) {
        request?.abort();
        request = undefined;
        index = new SubtitleCueIndex([]);
        windowStart = Math.max(0, Math.floor(now * 1000) / 1000);
        nextPoll = 0;
      }
      const current = index.active(now);
      if (current.length !== previous.length || current.some((cue, i) => cue !== previous[i])) {
        previous = current;
        setActive(current);
      }
      if (complete || request || Date.now() < nextPoll) return;
      const pending = request = new AbortController();
      const from = windowStart;
      nextPoll = Date.now() + 2000;
      void (async () => {
        try {
          const result = await readCaptionWindow(url, format === 'webvtt-window' ? from : null, pending.signal);
          if (!result || pending.signal.aborted) return;
          index = result.index;
          complete = result.complete;
          report.current(null);
        } catch {
          if (!pending.signal.aborted) report.current('Vega could not load the selected subtitles');
        } finally {
          if (request === pending) request = undefined;
        }
      })();
    };
    update();
    const tick = setInterval(update, 250);
    return () => { request?.abort(); clearInterval(tick); };
  }, [url, position, format]);

  if (!active.length) return null;
  return <View pointerEvents="none" style={[styles.overlay, { left: insets?.left ?? 0, right: insets?.right ?? 0, bottom: 24 + (insets?.bottom ?? 0) }]}>
    {active.map((cue, index) => <Text key={index} style={[styles.caption, { textAlign: cue.align }]}>
      {cue.runs.map(({ text, style }, run) => <Text key={run} style={{
        color: style.color, fontWeight: style.bold ? 'bold' : undefined, fontStyle: style.italic ? 'italic' : undefined,
        textDecorationLine: style.underline ? 'underline' : undefined,
      }}>{text}</Text>)}
    </Text>)}
  </View>;
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', alignItems: 'center' },
  caption: { backgroundColor: '#000c', color: '#fff', fontSize: 24, paddingHorizontal: 8 },
});
