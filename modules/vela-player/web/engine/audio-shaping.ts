import type { AudioShapingDSP } from '@vela/player-api';
import type { Snapshot } from './model';
import { OutputPace } from './output-pace';
import { loadProgrammeLoudness } from './programme-loudness-worklet';

export type AudioShapingState = NonNullable<Snapshot['audioShapingState']>;
const linear = (db: number) => 10 ** (db / 20);

/** One PCM graph, shared by the media element and the packet decoder's AudioWorklet. */
export class AudioShapingGraph {
  private readonly input: GainNode;
  private nodes: AudioNode[] = [];
  private level?: GainNode;
  private meter?: AudioWorkletNode;
  private meterSettings?: AudioShapingDSP['loudnessMeter'];
  private measured?: number;
  private meterGeneration = 0;

  private setMeter(settings: AudioShapingDSP['loudnessMeter']) {
    if (this.meterSettings === settings && this.meter) {
      this.input.connect(this.meter);
      return;
    }
    this.meter?.disconnect();
    this.meter?.port.close();
    this.meter = undefined;
    this.meterSettings = settings;
    this.measured = undefined;
    const generation = ++this.meterGeneration;
    if (!settings) return;
    void loadProgrammeLoudness(this.context).then(() => {
      if (this.meterGeneration !== generation) return;
      const meter = new AudioWorkletNode(this.context, 'vela-programme-loudness', {
        channelCount: this.channels, channelCountMode: 'explicit', channelInterpretation: 'discrete',
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: settings,
      });
      this.meter = meter;
      meter.port.onmessage = ({ data }) => {
        if (typeof data !== 'number' || !Number.isFinite(data)) return;
        this.measured = data;
        const target = Math.min(settings.maxGainDB, Math.max(0, settings.targetLUFS - data));
        this.level?.gain.setTargetAtTime(linear(target), this.context.currentTime, settings.adjustmentSeconds);
      };
      this.input.connect(meter);
      meter.connect(this.context.destination);
    }).catch(() => { /* AudioWorklet support is probed separately from the other effects. */ });
  }

  constructor(private readonly context: AudioContext, readonly channels: number) {
    this.input = context.createGain();
    this.input.channelCount = channels;
    this.input.channelCountMode = 'explicit';
    this.input.connect(context.destination);
  }

  attach(source: AudioNode) {
    source.connect(this.input);
  }

  set(value?: AudioShapingDSP) {
    this.input.disconnect();
    for (const node of this.nodes) node.disconnect();
    this.nodes = [];
    this.level = undefined;
    this.setMeter(value?.loudnessMeter);
    if (!value) {
      this.input.connect(this.context.destination);
      return;
    }
    const audio = this.context;
    let output: AudioNode = this.input;
    const append = <T extends AudioNode>(node: T): T => {
      output.connect(node);
      output = node;
      this.nodes.push(node);
      return node;
    };
    const gain = (value: number) => {
      const node = audio.createGain();
      node.gain.value = value;
      return node;
    };
    if (value.loudnessGainDB !== undefined || value.loudnessMeter) {
      const { loudnessMeter: meter } = value;
      const db = meter && this.measured !== undefined
        ? Math.min(meter.maxGainDB, Math.max(0, meter.targetLUFS - this.measured))
        : value.loudnessGainDB ?? 0;
      this.level = append(gain(linear(db)));
    }
    if (value.dialogueGainDB > 0 && this.channels > 1) {
      const boost = linear(value.dialogueGainDB);
      const split = append(audio.createChannelSplitter(this.channels));
      const merge = audio.createChannelMerger(this.channels);
      this.nodes.push(merge);
      if (this.channels === 2) {
        const cross = (boost - 1) / 2;
        for (let channel = 0; channel < 2; channel++) {
          const own = gain(1 + cross);
          const other = gain(cross);
          this.nodes.push(own, other);
          split.connect(own, channel);
          split.connect(other, 1 - channel);
          own.connect(merge, 0, channel);
          other.connect(merge, 0, channel);
        }
      } else {
        for (let channel = 0; channel < this.channels; channel++) {
          if (channel === 2 && this.channels !== 4) {
            const center = gain(boost);
            this.nodes.push(center);
            split.connect(center, channel);
            center.connect(merge, 0, channel);
          } else split.connect(merge, channel, channel);
        }
      }
      output = merge;
    }
    if (value.compressor) {
      const spec = value.compressor;
      const createCompressor = () => {
        const compressor = audio.createDynamicsCompressor();
        compressor.threshold.value = spec.thresholdDB;
        compressor.knee.value = spec.kneeDB;
        compressor.ratio.value = spec.ratio;
        compressor.attack.value = spec.attackMilliseconds / 1000;
        compressor.release.value = spec.releaseMilliseconds / 1000;
        return compressor;
      };
      if (this.channels <= 2) append(createCompressor());
      else {
        // DynamicsCompressorNode accepts at most two channels. Keep each surround channel.
        const split = append(audio.createChannelSplitter(this.channels));
        const merge = audio.createChannelMerger(this.channels);
        this.nodes.push(merge);
        for (let channel = 0; channel < this.channels; channel++) {
          const compressor = createCompressor();
          this.nodes.push(compressor);
          split.connect(compressor, channel);
          compressor.connect(merge, 0, channel);
        }
        output = merge;
      }
      append(gain(linear(spec.makeupGainDB)));
    }
    const ceiling = linear(value.limiterDB);
    // Pack the hard ceiling into the transfer function. Its plateaus also bound samples beyond ±1.
    const limiter = append(audio.createWaveShaper());
    limiter.curve = Float32Array.from({ length: 4097 }, (_, index) => Math.max(-ceiling, Math.min(ceiling, (index - 2048) / 2048)));
    output.connect(audio.destination);
  }

  dispose() {
    this.input.disconnect();
    this.setMeter(undefined);
    for (const node of this.nodes) node.disconnect();
    this.nodes = [];
  }
}

/** An element can only acquire one source node. Leave it on a neutral graph after a toggle off. */
export class ElementAudioShaping {
  private context?: AudioContext;
  private pace?: OutputPace;
  private source?: MediaElementAudioSourceNode;
  private graph?: AudioShapingGraph;
  private settings?: AudioShapingDSP;
  private channels = 2;
  private failed = false;
  private disposed = false;

  constructor(private readonly element: HTMLMediaElement, private readonly changed: () => void) {}

  // An element routed through a context plays at that context's speed.
  private readonly paced = () => this.pace?.set(!!this.source && !this.element.paused);

  get state(): AudioShapingState {
    if (this.failed) return 'unavailable';
    return this.settings && this.graph && this.context?.state === 'running' ? 'applied' : 'off';
  }

  private readonly resume = () => {
    if (!this.context || this.disposed || this.failed) return;
    void this.context.resume().then(() => {
      if (this.disposed || this.failed || !this.settings) return;
      if (!this.source) this.source = this.context!.createMediaElementSource(this.element);
      this.paced();
      this.configure();
      this.changed();
    }).catch(() => {
      if (this.disposed) return;
      this.failed = true;
      this.changed();
    });
  };

  private configure() {
    if (!this.context || !this.source) return;
    if (this.graph?.channels !== this.channels) {
      this.source.disconnect();
      this.graph?.dispose();
      this.graph = new AudioShapingGraph(this.context, this.channels);
      this.graph.attach(this.source);
    }
    this.graph.set(this.settings);
  }

  set(value: AudioShapingDSP | undefined, channels: number) {
    if (this.disposed || this.failed || this.settings === value && this.channels === channels) return;
    this.settings = value;
    this.channels = channels;
    if (this.source || !value) {
      this.configure();
      return;
    }
    if (!this.context) {
      try {
        this.context = new AudioContext({ latencyHint: 'interactive' });
        this.pace = new OutputPace(this.context);
        for (const event of ['play', 'pause', 'ended']) this.element.addEventListener(event, this.paced);
        const page = this.element.ownerDocument;
        page.addEventListener('pointerdown', this.resume);
        page.addEventListener('keydown', this.resume);
      } catch {
        this.failed = true;
        return;
      }
    }
    this.resume();
  }

  dispose() {
    this.disposed = true;
    this.element.ownerDocument.removeEventListener('pointerdown', this.resume);
    this.element.ownerDocument.removeEventListener('keydown', this.resume);
    for (const event of ['play', 'pause', 'ended']) this.element.removeEventListener(event, this.paced);
    this.source?.disconnect();
    this.graph?.dispose();
    void this.context?.close().catch(() => {});
  }
}
