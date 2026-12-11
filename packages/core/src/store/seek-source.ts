import type { PlaybackPlan } from '../wire';

/** The release and file facts associated with a host's source generation. */
export function seekSource(plan: PlaybackPlan) {
  return {
    sessionId: plan.sessionId,
    generation: plan.sourceGeneration,
    file: plan.paths?.find(path => path.id === plan.selectedPathId)?.sourceId,
    selected: plan.selectedVersionId,
    playing: plan.playingVersionId ?? undefined,
  };
}

export type SeekSource = ReturnType<typeof seekSource>;

export function sameSeekSource(issued: SeekSource, current: SeekSource): boolean {
  if (issued.sessionId !== current.sessionId) return false;
  if (issued.generation === current.generation) return true;
  if (issued.selected && current.selected && issued.selected !== current.selected) return false;
  if (issued.playing && current.playing && issued.playing !== current.playing) return false;
  if (issued.file && current.file) return issued.file === current.file;
  // An explicit playing release can confirm an older server's selected row.
  return !!(issued.playing || current.playing) &&
    (issued.playing ?? issued.selected) === (current.playing ?? current.selected);
}
