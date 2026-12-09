import type { Command, PlaybackSound, Snapshot, VelaPlayerProps } from '@vela/player-api';
import { viewCommand } from './present';

/** The viewer's explicit preview choice takes precedence over quiet startup. */
export function initialPlaybackSound(
  choice: PlaybackSound | undefined,
  defaultMuted: boolean | undefined,
  quiet: boolean,
  forced: boolean,
): PlaybackSound | undefined {
  const muted = forced ? true : choice?.muted ?? (quiet ? true : defaultMuted);
  return muted === choice?.muted ? choice : { ...choice, muted };
}

/** Sound belongs to the watch, including while there is no player view to receive a command. */
export function playbackSound(
  current: PlaybackSound | undefined,
  command: Omit<Extract<Command, { type: 'mute' }>, 'id'> | Omit<Extract<Command, { type: 'volume' }>, 'id'>,
  muted: boolean,
): PlaybackSound | undefined {
  if (command.type === 'mute') return { ...current, muted: command.muted ?? !(current?.muted ?? muted) };
  if (!Number.isFinite(command.value) || command.value < 0 || command.value > 1) return current;
  return { ...current, volume: command.value };
}

/** Adopt the presenting player's initial sound, without overwriting choices made by the viewer. */
export function reportedPlaybackSound(current: PlaybackSound | undefined, report: Pick<Snapshot, 'muted' | 'volume'>): PlaybackSound | undefined {
  const muted = current?.muted ?? report.muted;
  const volume = current?.volume ?? (Number.isFinite(report.volume) && report.volume >= 0 && report.volume <= 1 ? report.volume : undefined);
  return muted === current?.muted && volume === current?.volume ? current : { muted, volume };
}

// Keep sound present even while a watch is waiting for its next plan.
export function watchViewControls(
  sound: PlaybackSound | undefined,
  sent: { command: Command | undefined; on: string },
  sessionId: string,
): Pick<VelaPlayerProps, 'sound' | 'command'> {
  return { sound, command: viewCommand(sent.command, sent.on, sessionId) };
}
