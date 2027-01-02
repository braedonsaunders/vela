// Why the picture moved. The player posts its position to the server; a jump in it carries who asked for it,
// so that a log can tell a press from a repair, and both from a jump nobody asked for.
import type { SeekReason, SeekReport } from '@vela/protocol/types';
import type { Snapshot } from '@vela/player-api';

/** A seek that has not shown by then is not what moved the picture. */
const ASKED_MS = 15_000;
/** An engine can land in two steps: to the start of a segment, then to the place itself. */
const LANDING_MS = 3_000;
/** Less than this is a keyframe, a slid window or the clock's own unevenness. */
const JUMP_SECONDS = 3;

type Seen = Pick<Snapshot, 'sessionId' | 'state' | 'position' | 'seekTarget'> & { speed?: number | null };

export function seekReports() {
  let asked: { reason: SeekReason; until: number } | undefined;
  let last: { session: string | null; position: number; at: number } | undefined;
  let pending: SeekReport | undefined;
  /** When the clock last stopped for a seek or for data: no time is played from there. */
  let stoppedAt: number | undefined;
  return {
    ask(reason: SeekReason, now: number) { asked = { reason, until: now + ASKED_MS }; },
    /** A position the player reports as the place of the picture. */
    see(next: Seen, now: number) {
      if (!Number.isFinite(next.position) || next.seekTarget != null ||
          next.state !== 'playing' && next.state !== 'paused') { stoppedAt ??= now; return; }
      const from = last;
      const until = stoppedAt ?? now;
      stoppedAt = undefined;
      last = { session: next.sessionId, position: next.position, at: now };
      // A seek can be asked for before the first picture is told of.
      if (!from) return;
      // Another session is another title, unless this one was opened again.
      if (from.session !== next.sessionId && asked?.reason !== 'reopen') { asked = undefined; return; }
      const moved = next.position - from.position;
      const played = Math.max(0, until - from.at) / 1000 * Math.max(1, next.speed ?? 1);
      if (moved > -JUMP_SECONDS && moved < played + JUMP_SECONDS) return;
      const reason = asked && now < asked.until ? asked.reason : pending?.reason ?? 'player';
      if (asked) asked.until = Math.min(asked.until, now + LANDING_MS);
      // Several jumps between two reports are one way from the first place to the last.
      pending = { reason, fromSeconds: pending?.fromSeconds ?? from.position, toSeconds: next.position };
    },
    /** What the next report says, once. */
    take(): SeekReport | undefined {
      const report = pending;
      pending = undefined;
      return report;
    },
  };
}
