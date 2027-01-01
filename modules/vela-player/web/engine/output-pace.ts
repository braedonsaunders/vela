/** -140 dB: under the last bit of 24-bit sound, but not the pure silence a browser looks for. */
const INAUDIBLE = 1e-7;

/**
 * Keeps an AudioContext on its output's clock while something plays. After 30 seconds of pure silence
 * (a muted film, a quiet passage) Chromium lets the output go and renders on a timer instead, which on
 * macOS ran at a quarter of the speed: whatever takes its time from this context slowed down with it.
 * Off while nothing plays, so an idle page still lets the audio device sleep.
 */
export class OutputPace {
  private source?: ConstantSourceNode;
  constructor(private readonly context: AudioContext) {}
  set(playing: boolean) {
    if (playing === !!this.source) return;
    if (!playing) {
      this.source!.stop();
      this.source!.disconnect();
      this.source = undefined;
      return;
    }
    const source = this.source = this.context.createConstantSource();
    source.offset.value = INAUDIBLE;
    source.connect(this.context.destination);
    source.start();
  }
}
