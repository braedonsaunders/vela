import { expect, test } from 'bun:test';
import { viewerPromptDue, viewerPromptSettings } from '../src/viewer-prompt-settings';

test('launch prompting is off by default and applies only to opening', () => {
  expect(viewerPromptDue(viewerPromptSettings(null), true, 0, 0)).toBe(false);
  const settings = viewerPromptSettings('{"onOpen":true}');
  expect(viewerPromptDue(settings, true, 0, 0)).toBe(true);
  expect(viewerPromptDue(settings, false, 0, 0)).toBe(false);
});

test('idle prompting starts at the chosen time away and ignores absent or invalid timestamps', () => {
  const settings = viewerPromptSettings('{"awayHours":2}');
  expect(viewerPromptDue(settings, false, 10, 7_200_009)).toBe(false);
  expect(viewerPromptDue(settings, false, 10, 7_200_010)).toBe(true);
  expect(viewerPromptDue(settings, true, 0, 100_000_000)).toBe(false);
  expect(viewerPromptDue(settings, false, Number.NaN, 100_000_000)).toBe(false);
  expect(viewerPromptSettings('{"awayHours":-1}').awayHours).toBe(0);
});
