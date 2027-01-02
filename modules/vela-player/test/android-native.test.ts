import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Build hosts provide their existing Kotlin compiler; no test framework or Android runtime needed.
const compiler = process.env.VELA_KOTLINC || Bun.which('kotlinc');
// Dev machines keep scratch output on ~/.scratch; CI runners have no such folder.
const scratchRoot = process.env.VELA_TEST_TMPDIR ??
  (existsSync(join(homedir(), '.scratch/tmp')) ? join(homedir(), '.scratch/tmp') : tmpdir());
(compiler ? test : test.skip)('Android production recovery and scoped HTTP run on the JVM', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-native-'));
  const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/player');
  const fixtures = join(import.meta.dir, 'fixtures/android');
  try {
    const sources = ['AudioDecoderSelection', 'AudioSinkRecovery', 'LiveDistanceLog', 'TunneledStartup', 'TunneledVideo', 'PlaybackPlan', 'AdaptiveVodAbandon', 'AdaptiveVodRetry', 'AdaptiveVodThroughput', 'OpeningTranscodeQueue', 'AdaptiveWarmGate', 'MediaBodyTransfer', 'TimeshiftClock', 'PlaybackBuffering', 'LivePlaylistTiming', 'PathRecovery', 'MediaScope', 'MediaFailure', 'VideoCapabilities', 'MediaAccess', 'ScopedMediaDataSource', 'AttachmentRange', 'SubtitleWindowClock', 'MediaButtonStart', 'PlayStartLog', 'HardwareKeyboard'].map(f => join(source, f + '.kt'));
    const stubs = ['Uri', 'Common', 'DataSource', 'Probe', 'Json', 'report/Clock', 'report/Log'].map(f => join(fixtures, f + '.kt'));
    const compile = Bun.spawn([compiler!, ...sources, ...stubs, '-include-runtime', '-d', join(scratch, 'probe.jar')], { stdout: 'pipe', stderr: 'pipe' });
    const output = await new Response(compile.stderr).text();
    expect(await compile.exited, output).toBe(0);
    const runtime = process.env.VELA_KOTLIN_STDLIB;
    const run = Bun.spawn(['java', '-cp', [join(scratch, 'probe.jar'), runtime].filter(Boolean).join(':'), 'app.ether.vela.player.ProbeKt'], { stdout: 'pipe', stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
    const subtitleProbe = Bun.spawn(['java', '-cp', [join(scratch, 'probe.jar'), runtime].filter(Boolean).join(':'),
      'app.ether.vela.player.ProbeKt', 'imageSubtitleWindowFormats'], { stdout: 'pipe', stderr: 'pipe' });
    const windowFormats = (await new Response(subtitleProbe.stdout).text()).trim().split('\n');
    expect(await subtitleProbe.exited, await new Response(subtitleProbe.stderr).text()).toBe(0);
    expect(windowFormats).toEqual(['pgs']);
    const videoCases = [
      ['selected 4K HEVC exceeds the advertised limit', [true, true, 'EXCEEDS_CAPABILITIES', true], false],
      ['selected 1080p AVC is handled', [true, true, 'HANDLED', true], false],
      ['unsupported video was never selected', [true, true, 'NONE', true], true],
      ['extractor omitted expected video', [true, false, 'NONE', true], true],
      ['audio-only media', [true, false, 'NONE', false], false],
      ['tracks are pending', [false, false, 'NONE', true], false],
    ] as const;
    const videoProbe = Bun.spawn(['java', '-cp', [join(scratch, 'probe.jar'), runtime].filter(Boolean).join(':'),
      'app.ether.vela.player.ProbeKt', ...videoCases.map(([, facts]) => facts.join(','))], { stdout: 'pipe', stderr: 'pipe' });
    const decisions = (await new Response(videoProbe.stdout).text()).trim().split('\n');
    expect(await videoProbe.exited, await new Response(videoProbe.stderr).text()).toBe(0);
    videoCases.forEach(([scenario, , refuse], index) => expect(decisions[index], scenario).toBe(String(refuse)));
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

(compiler ? test : test.skip)('Android snapshots only report output from the load bound to the current plan', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-report-'));
  const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/player');
  const fixtures = join(import.meta.dir, 'fixtures/android/report');
  try {
    const sources = ['PlaybackPlan', 'PlayerState', 'PlayerReport', 'SubtitleWindowClock', 'SubtitleLook', 'OutputPreferences', 'TimeshiftClock', 'PlaybackBuffering', 'PlayStartLog']
      .map(file => join(source, file + '.kt'));
    const stubs = ['Clock', 'Log', 'Format', 'NetworkMetering', 'SourceProbe', '../Json'].map(file => join(fixtures, file + '.kt'));
    const jar = join(scratch, 'report.jar');
    const compile = Bun.spawn([compiler!, ...sources, ...stubs, '-include-runtime', '-d', jar], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const runtime = process.env.VELA_KOTLIN_STDLIB;
    const run = Bun.spawn(['java', '-cp', [jar, runtime].filter(Boolean).join(':'), 'app.ether.vela.player.SourceProbeKt'], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

(compiler ? test : test.skip)('Android plays on with a subtitle file its parser refuses', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-subtitles-'));
  const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/player');
  try {
    const compile = Bun.spawn([compiler!, ...['SidecarSubtitleParsers', 'SubtitleWindowClock'].map(f => join(source, f + '.kt')),
      ...['Common', 'Consumer', 'Text', 'SubtitleProbe'].map(f => join(import.meta.dir, 'fixtures/android/subtitles', f + '.kt')),
      '-include-runtime', '-d', join(scratch, 'subtitles.jar')], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const runtime = process.env.VELA_KOTLIN_STDLIB;
    const run = Bun.spawn(['java', '-cp', [join(scratch, 'subtitles.jar'), runtime].filter(Boolean).join(':'), 'app.ether.vela.player.SubtitleProbeKt'], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

(compiler ? test : test.skip)('Android offline downloads resume, refuse and stay in their origin on the JVM', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-downloads-'));
  const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/player');
  try {
    const compile = Bun.spawn([compiler!, join(source, 'OfflineTransfer.kt'), ...['Os', 'DownloadProbe'].map(f => join(import.meta.dir, 'fixtures/android', f + '.kt')),
      '-include-runtime', '-d', join(scratch, 'downloads.jar')], { stdout: 'pipe', stderr: 'pipe' });
    const output = await new Response(compile.stderr).text();
    expect(await compile.exited, output).toBe(0);
    const runtime = process.env.VELA_KOTLIN_STDLIB;
    const run = Bun.spawn(['java', '-cp', [join(scratch, 'downloads.jar'), runtime].filter(Boolean).join(':'), 'app.ether.vela.player.DownloadProbeKt'], { stdout: 'pipe', stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

(compiler ? test : test.skip)('Android display matching, format facts, subtitle appearance and output preferences run on the JVM', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-formats-'));
  const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/player');
  try {
    const sources = ['PlaybackFormatFacts', 'DisplayModes', 'AvFormats', 'SubtitleLook', 'DolbyVision', 'AssSample', 'MatroskaAttachments', 'OutputPreferences', 'PictureInPictureShape', 'VideoShape', 'VisualizerAudio', 'VisualizerTier'].map(f => join(source, f + '.kt'));
    const probe = join(import.meta.dir, 'fixtures/android/FormatProbe.kt');
    const stubs = ['Media3', 'Util', 'AudioSink', 'Host'].map(file => join(import.meta.dir, 'fixtures/android/formats', file + '.kt'));
    const compile = Bun.spawn([compiler!, ...sources, ...stubs, probe, '-include-runtime', '-d', join(scratch, 'formats.jar')], { stdout: 'pipe', stderr: 'pipe' });
    const output = await new Response(compile.stderr).text();
    expect(await compile.exited, output).toBe(0);
    const runtime = process.env.VELA_KOTLIN_STDLIB;
    const run = Bun.spawn(['java', '-cp', [join(scratch, 'formats.jar'), runtime].filter(Boolean).join(':'), 'app.ether.vela.player.FormatProbeKt'], { stdout: 'pipe', stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

// The libdovi JNI bridge built for the host (VELA_DOVI_HOST_DIR holds libvela_dovi.so), against dovi_tool's
// test RPUs (VELA_DOVI_ASSETS is its assets/tests directory). See modules/vela-player/android/dovi/build.sh.
const doviHost = process.env.VELA_DOVI_HOST_DIR, doviAssets = process.env.VELA_DOVI_ASSETS;
(compiler && doviHost && doviAssets ? test : test.skip)('Android libdovi bridge converts Profile 7 RPUs to 8.1', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-dovi-'));
  const source = join(import.meta.dir, '../android/src/main/java/app/ether/vela/player');
  try {
    const compile = Bun.spawn([compiler!, join(source, 'DolbyVision.kt'), join(import.meta.dir, 'fixtures/android/DoviProbe.kt'),
      '-include-runtime', '-d', join(scratch, 'dovi.jar')], { stdout: 'pipe', stderr: 'pipe' });
    const output = await new Response(compile.stderr).text();
    expect(await compile.exited, output).toBe(0);
    const runtime = process.env.VELA_KOTLIN_STDLIB;
    const run = Bun.spawn(['java', `-Djava.library.path=${doviHost}`, '-cp', [join(scratch, 'dovi.jar'), runtime].filter(Boolean).join(':'),
      'app.ether.vela.player.DoviProbeKt', doviAssets!], { stdout: 'pipe', stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

const cxx = Bun.which('c++');
(cxx ? test : test.skip)('Android visualizer short FFT is Blackman-windowed dB from the last 1024 heard samples', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-spectrum-'));
  try {
    const native = join(import.meta.dir, '../android/visualizer');
    const exe = join(scratch, process.platform === 'win32' ? 'spectrum.exe' : 'spectrum');
    const compile = Bun.spawn([cxx!, '-std=c++17', '-I', native, join(native, 'analyser.cpp'),
      join(import.meta.dir, 'fixtures/android/VisualizerSpectrum.cpp'), '-o', exe], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    expect(await Bun.spawn([exe]).exited).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

(cxx ? test : test.skip)('Android visualizer validates command framing, payload sizes and ID bounds', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-commands-'));
  try {
    const native = join(import.meta.dir, '../android/visualizer');
    const exe = join(scratch, process.platform === 'win32' ? 'commands.exe' : 'commands');
    const compile = Bun.spawn([cxx!, '-std=c++17', '-I', native,
      join(import.meta.dir, 'fixtures/android/VisualizerCommands.cpp'), '-o', exe], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    expect(await Bun.spawn([exe]).exited).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

(compiler ? test : test.skip)('Android audio shaping accepts empty pipeline polls and preserves PCM processing', async () => {
  const scratch = await mkdtemp(join(scratchRoot, 'vela-android-shaping-'));
  const sources = ['AudioShapingDsp', 'AudioShapingProcessor']
    .map(file => join(import.meta.dir, '../android/src/main/java/app/ether/vela/player', file + '.kt'));
  const fixtures = ['AudioShapingProbe', 'Common', 'report/Log', 'shaping/AudioFormat', 'shaping/Media3Audio', 'shaping/Media3Output']
    .map(file => join(import.meta.dir, 'fixtures/android', file + '.kt'));
  const jar = join(scratch, 'shaping.jar');
  try {
    const compile = Bun.spawn([compiler!, ...sources, ...fixtures, '-include-runtime', '-d', jar], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const runtime = process.env.VELA_KOTLIN_STDLIB;
    const run = Bun.spawn(['java', '-cp', [jar, runtime].filter(Boolean).join(':'), 'app.ether.vela.player.AudioShapingProbeKt'], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
