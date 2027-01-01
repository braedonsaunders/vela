import { expect, test } from 'bun:test';
import { foregroundViewerStream, viewerEventsPlaybackBusy } from '../src/viewer-event-playback';

test('lineup follow-up releases the browser viewer stream for distinct playback sessions', () => {
  const first = { sessionId: 'one' }, second = { sessionId: 'two' };
  const events: string[] = [];
  const stream = foregroundViewerStream(() => {
    events.push('open');
    return () => { events.push('close'); };
  });
  stream.setVisible(true);
  stream.setPlaybackBusy(viewerEventsPlaybackBusy({ plan: first }, first, [{ plan: first }]));
  expect(events).toEqual(['open']);
  stream.setPlaybackBusy(viewerEventsPlaybackBusy({ plan: first }, first, [{ plan: first, next: second }]));
  expect(events).toEqual(['open', 'close']);
  stream.setPlaybackBusy(viewerEventsPlaybackBusy({}, null, [{ plan: first }, { plan: second }]));
  expect(events).toEqual(['open', 'close']);
  stream.setPlaybackBusy(viewerEventsPlaybackBusy({}, null, [{ plan: first }]));
  expect(events).toEqual(['open', 'close', 'open']);
  stream.setVisible(false);
  stream.setPlaybackBusy(false);
  expect(events).toEqual(['open', 'close', 'open', 'close']);
});

test('reminders keep the one viewer stream open during foreground playback', () => {
  const events: string[] = [];
  const stream = foregroundViewerStream(() => {
    events.push('open');
    return () => { events.push('close'); };
  }, true);
  stream.setPlaybackBusy(true);
  stream.setVisible(true);
  stream.setPlaybackBusy(false);
  stream.setPlaybackBusy(true);
  expect(events).toEqual(['open']);
  stream.setVisible(false);
  expect(events).toEqual(['open', 'close']);
});
