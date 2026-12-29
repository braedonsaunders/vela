import { expect, test } from 'bun:test';
import { kitTemplates } from '../src/screen/kit';

test('a long line beside the LIVE badge never squeezes it', () => {
  const badge = kitTemplates({ ink: '#ffffff', inkInverse: '#000000', onAccent: '#000000', accent: '#ffcc00', live: '#ff3b30', control: '#222222' } as never)['vela:liveBadge'] as {
    style: Record<string, string>; states: { style: Record<string, string> }[];
    children: { type: string; style: Record<string, string>; states?: { style: Record<string, string> }[] }[];
  };
  for (const style of [badge.style, badge.states[0]!.style]) expect(style['flex-shrink']).toBe('0');
  const word = badge.children.find(child => child.type === 'text')!;
  for (const style of [word.style, word.states![0]!.style]) expect(style['white-space']).toBe('nowrap');
});
