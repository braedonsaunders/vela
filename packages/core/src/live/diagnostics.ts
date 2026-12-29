type GuideTraceSink = (line: string) => void;
let sink: GuideTraceSink | undefined;

/** Device builds may send the same diagnostic lines to the platform log. */
export function setGuideTraceSink(next: GuideTraceSink | undefined) {
  sink = next;
}

export function guideModelTrace(phase: string, ...values: number[]) {
  if (process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS !== '1') return;
  if (sink) sink(['Vela guide model', phase, ...values].join(' '));
  else console.info('Vela guide model', phase, ...values);
}
