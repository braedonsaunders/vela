import type { GuideChannel, GuideProgramme, LiveRecordings } from '@vela/core';
import { msg, recordingActions } from '@vela/core';

export type ProgrammeMenuCapability = {
  label: string;
  run(): void;
};

export function tvProgrammeOptions(channel: GuideChannel, programme: GuideProgramme, actions: {
  watch(): void; replay?(kind: 'catchUp' | 'startOver'): void; recordings?: LiveRecordings;
  favourite(): void; reminder?: ProgrammeMenuCapability; hide?: ProgrammeMenuCapability;
}) {
  const result = [{
    id: 'watch', title: msg('live.watch'),
    run: programme.replay === 'catchUp' && actions.replay ? () => actions.replay?.('catchUp') : actions.watch,
  }];
  if (programme.replay === 'startOver' && actions.replay) {
    result.push({ id: 'start-over', title: msg('catchUp.startOver'), run: () => actions.replay?.('startOver') });
  }
  const recordings = actions.recordings;
  if (recordings) {
    const view = recordings.view();
    const labels = { record: 'liveRecording.record', recordSeries: 'liveRecording.recordSeries',
      stop: 'liveRecording.stop', cancel: 'liveRecording.cancel', cancelSeries: 'liveRecording.cancelSeries' };
    for (const action of recordingActions(programme, view.byProgramme.get(programme.id), recordings.offer,
      recordings.ruleFor(programme.id), view.pendingRules.get(programme.id)?.outcome)) {
      if (view.busy.has(programme.id)) break;
      result.push({ id: action, title: msg(labels[action]), run: () => {
        if (action === 'record' || action === 'recordSeries') void recordings.record(programme.id, action === 'recordSeries');
        else if (action === 'cancelSeries') void recordings.cancelSeries(programme.id);
        else void recordings.cancel(programme.id);
      } });
    }
  }
  if (actions.reminder) result.push({ id: 'reminder', title: actions.reminder.label, run: actions.reminder.run });
  result.push({ id: 'favourite', title: msg(channel.favorite ? 'live.removeFavourite' : 'live.addFavourite'), run: actions.favourite });
  if (actions.hide) result.push({ id: 'hide', title: actions.hide.label, run: actions.hide.run });
  return result;
}
