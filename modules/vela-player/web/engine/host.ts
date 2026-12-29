import type { CreateWebPlayerHost, VelaPlayerProps } from '../../../../packages/player-api/src/types';
import { PlaybackEngine } from './engine';
import type { Failure } from './model';
import { sessionFromPlan } from './protocol';
import { playbackMark } from './timing';
import { bundledRuntimeServices } from './host/bundled-runtime';
import { ControllerMediaAccess } from './host/controller-access';
import { createBrowserSurface, pageFullscreenContainer } from './host/surface';
import { createViewEvents, publicFailure } from './host/view-events';
import { usesSavedPlaybackSound } from './host/platform';

/** Typed DOM seam shared by React Native Web and any other browser shell. */
export const createWebPlayerHost: CreateWebPlayerHost = (element, initialProps, options) => {
  let props = initialProps;
  let revision = 0;
  let disposed = false;
  let lastCommand = -1;
  let lastInput: VelaPlayerProps['plan'] | VelaPlayerProps['session'];
  let planSession = '';
  let planRevision = -1;
  let lastSound: VelaPlayerProps['sound'];
  let lastShaping: VelaPlayerProps['audioShaping'];
  let lastServerError: VelaPlayerProps['serverError'];
  const ambient = props.ambient === true;
  const localPlan = (value: VelaPlayerProps) => value.plan?.sessionId.startsWith('local-') === true;
  const media = new ControllerMediaAccess(() => localPlan(props) ? null : options.access());
  const runtimes = bundledRuntimeServices(options.assetBaseURL);
  const surface = createBrowserSurface(element, initialProps.videoFill);
  const events = createViewEvents(
    () => props,
    () => engine,
  );
  // Fullscreen takes the whole page, so the player chrome drawn over the video stays visible.
  // A multiview tile plays beside others: muted until a command, never the viewer's saved volume.
  const engine = new PlaybackEngine(surface.video, events, pageFullscreenContainer(element), ambient, media, runtimes,
    props.tile !== undefined, usesSavedPlaybackSound(initialProps.plan, initialProps.session));

  async function applyCommand(command: NonNullable<VelaPlayerProps['command']>) {
    if (!Number.isSafeInteger(command.id)) {
      props.onError?.({ kind: 'action', message: 'Command requires integer id', recoverable: true });
      return;
    }
    if (command.id <= lastCommand) return;
    lastCommand = command.id;
    let failure: Failure | undefined;
    if (props.ambient && ['fullscreen', 'pip'].includes(command.type)) {
      failure = { kind: 'action', message: 'Preview controls are unavailable', recoverable: true };
    } else failure = await engine.command(command);
    if (disposed) return;
    props.onCommand?.({
      id: command.id,
      ok: !failure,
      ...(failure ? { failure: publicFailure(failure) } : {}),
    });
  }

  async function apply(next: VelaPlayerProps, currentRevision: number) {
    const [changed] = await Promise.all([media.refresh(), next.plan || next.session ? runtimes.probe() : undefined]);
    if (disposed || currentRevision !== revision) return;
    if (changed) {
      engine.retireMediaAuthorization();
      lastInput = undefined;
      planSession = '';
      planRevision = -1;
    }
    engine.setAmbient(next.ambient === true);
    if (next.serverError !== lastServerError) {
      lastServerError = next.serverError;
      if (next.serverError) engine.rejectCommand(publicFailure(next.serverError).message);
    }
    if (next.serverError) return;
    if (next.plan || next.session) engine.setSoundPersistence(usesSavedPlaybackSound(next.plan, next.session));
    if (next.sound && next.sound !== lastSound) engine.setSound(next.sound);
    lastSound = next.sound;
    if (next.audioShaping !== lastShaping) engine.setAudioShaping(next.audioShaping);
    lastShaping = next.audioShaping;
    const input = next.plan ?? next.session;
    if (!input && lastInput) {
      engine.retireMediaAuthorization();
      lastInput = undefined;
      planSession = '';
      planRevision = -1;
    }
    if (input && input !== lastInput) {
      const plan = next.plan;
      const stale =
        plan &&
        plan.sessionId === planSession &&
        (plan.revision <= planRevision ||
          plan.sourceGeneration < engine.controller.source ||
          plan.seekGeneration < engine.controller.seek);
      if (!stale) {
        const session = plan ? {
          ...sessionFromPlan(plan, localPlan(next) ? location.href : options.access()?.origin ?? location.href),
          livePictureRecovery: next.livePictureRecovery,
        } : next.session!;
        if (!session.id || !Array.isArray(session.sources)) throw new Error('Invalid playback session');
        if (plan) {
          planSession = plan.sessionId;
          planRevision = plan.revision;
        }
        lastInput = input;
        const current = engine.snapshot();
        if (current.sessionId !== session.id) playbackMark('plan:received');
        if (
          plan &&
          current.sessionId === session.id &&
          current.sourceId === session.selectedSourceId &&
          current.sourceGeneration === session.sourceGeneration &&
          current.seekGeneration === session.seekGeneration
        )
          engine.updateSession(session);
        else void engine.load(session);
      }
    }
    if (next.warmAdmission) engine.setWarmAdmission(next.warmAdmission);
    if (next.command) await applyCommand(next.command);
    if (!disposed && currentRevision === revision && next.recoveryRefusal) engine.refuseRecovery(next.recoveryRefusal);
  }

  function update(next: VelaPlayerProps) {
    if (disposed) return;
    // Silence the departing preview before any authorization or decoder work.
    if (props.ambient && next.ambient && next.sound?.muted && !surface.video.muted) engine.setSound({ muted: true });
    if (next.videoFill !== props.videoFill) {
      surface.video.style.objectFit = next.videoFill ? 'cover' : 'contain';
    }
    engine.setCaptionInsets(next.captionInsets);
    engine.setImageSubtitleWindows(next.pgsWindow, next.vobSubWindow);
    const captionOnly = next.captionInsets !== props.captionInsets &&
      next.plan === props.plan && next.session === props.session && next.command === props.command &&
      next.warmAdmission === props.warmAdmission && next.recoveryRefusal === props.recoveryRefusal &&
      next.ambient === props.ambient && next.serverError === props.serverError && next.sound === props.sound && next.audioShaping === props.audioShaping && next.videoFill === props.videoFill;
    props = next;
    if (captionOnly) return;
    const currentRevision = ++revision;
    void apply(next, currentRevision).catch((error) => {
      if (disposed || currentRevision !== revision) return;
      engine.retireMediaAuthorization();
      props.onError?.(
        publicFailure({
          kind: 'source',
          recoverable: false,
          message: error instanceof Error ? error.message : 'Player update failed',
        }),
      );
    });
  }

  update(initialProps);
  return {
    update,
    dispose() {
      if (disposed) return;
      disposed = true;
      revision++;
      engine.dispose();
      media.dispose();
      surface.dispose();
    },
  };
};
