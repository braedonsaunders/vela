import { expect, test } from 'bun:test';
import { nextProfilePin, profilePinInput, profileGridColumns, profileInitials, profileNameLines, tvProfileGrid, tvProfileNeighbor } from '../src/widgets/auth/connect/plex-profile';

test('Plex Home profile grids grow from two to four columns with the viewport', () => {
  expect(profileGridColumns(390)).toBe(2);
  expect(profileGridColumns(768)).toBe(3);
  expect(profileGridColumns(1440)).toBe(4);
});

test('profile initials are bounded and useful for missing avatars', () => {
  expect(profileInitials('Demo Owner')).toBe('DO');
  expect(profileInitials(' Kids ')).toBe('K');
  expect(profileInitials('')).toBe('?');
});

test('the PIN pad accepts four digits and deletes without exposing the value', () => {
  expect(['1', '2', '3', '4', '5'].reduce(nextProfilePin, '')).toBe('1234');
  expect(nextProfilePin('1234', 'delete')).toBe('123');
  expect(nextProfilePin('12', 'x')).toBe('12');
});

test('TV profile cards fit the usable width at each density', () => {
  for (const width of [320, 640, 960, 1280, 1920]) {
    const { columns, cardWidth, gap, avatarSize } = tvProfileGrid(width);
    expect(columns).toBeGreaterThan(0);
    expect(columns * cardWidth + (columns - 1) * gap).toBeLessThanOrEqual(width - 64);
    expect(cardWidth - avatarSize).toBeGreaterThanOrEqual(16);
  }
  expect(tvProfileGrid(1920).columns).toBe(6);
  expect(tvProfileGrid(1920).avatarSize).toBeGreaterThan(tvProfileGrid(960).avatarSize);
});

test('TV preview arrows stay in a row and reach a short last row', () => {
  expect(tvProfileNeighbor(0, 4, 1, 'ArrowRight')).toBeUndefined();
  expect(tvProfileNeighbor(3, 4, 14, 'ArrowRight')).toBeUndefined();
  expect(tvProfileNeighbor(4, 4, 14, 'ArrowLeft')).toBeUndefined();
  expect(tvProfileNeighbor(4, 4, 14, 'ArrowRight')).toBe(5);
  expect(tvProfileNeighbor(11, 4, 14, 'ArrowDown')).toBe(13);
  expect(tvProfileNeighbor(13, 4, 14, 'ArrowUp')).toBe(10);
  expect(tvProfileNeighbor(13, 4, 14, 'ArrowDown')).toBeUndefined();
});

test('profile labels fit or ellipsize long handles on one line and split names at word boundaries', () => {
  expect(profileNameLines('averylongunbrokenhandle', 110, 25)).toEqual(['averylongunbrokenhandle']);
  expect(profileNameLines('Avery Long Profile Name', 125, 25)).toEqual(['Avery Long', 'Profile Name']);
  expect(profileNameLines('Avery Lee', 230, 25)).toEqual(['Avery Lee']);
});

test('only a new fourth digit triggers PIN submission and busy input is ignored', () => {
  expect(profilePinInput('12', '3', false)).toEqual({ pin: '123', submit: false });
  expect(profilePinInput('123', '4', false)).toEqual({ pin: '1234', submit: true });
  expect(profilePinInput('1234', '5', false)).toEqual({ pin: '1234', submit: false });
  expect(profilePinInput('123', '4', true)).toEqual({ pin: '123', submit: false });
  expect(profilePinInput('1234', 'delete', true)).toEqual({ pin: '1234', submit: false });
  expect(profilePinInput('123', 'delete', false)).toEqual({ pin: '12', submit: false });
  expect(profilePinInput('123', 'Enter', false)).toEqual({ pin: '123', submit: false });
});
