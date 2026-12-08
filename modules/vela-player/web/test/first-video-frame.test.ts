import { expect, test } from 'bun:test';
import { decodedVideoFrame } from '../engine/first-video-frame';

const video = { readyState: 2, videoWidth: 1920, currentTime: 0, seeking: false };

test('loaded video data proves a first decoded frame even on a paused opening', () => {
  const decoded = decodedVideoFrame();
  expect(decoded('loadeddata', { ...video, readyState: 1 })).toBe(false);
  expect(decoded('loadeddata', { ...video, videoWidth: 0 })).toBe(false);
  expect(decoded('loadeddata', video)).toBe(true);
});

test('video time must advance with a decoded picture and outside a seek', () => {
  const decoded = decodedVideoFrame();
  expect(decoded('timeupdate', video)).toBe(false);
  expect(decoded('timeupdate', video)).toBe(false);
  expect(decoded('timeupdate', { ...video, currentTime: 0.25 })).toBe(true);
  expect(decoded('seeking', { ...video, seeking: true, currentTime: 45 })).toBe(false);
  expect(decoded('timeupdate', { ...video, currentTime: 45, seeking: true })).toBe(false);
  expect(decoded('seeked', { ...video, currentTime: 45, readyState: 1 })).toBe(false);
  expect(decoded('timeupdate', { ...video, currentTime: 45 })).toBe(false);
  expect(decoded('timeupdate', { ...video, currentTime: 45.25 })).toBe(true);
});

test('a paused resume presents its decoded frame when the seek lands', () => {
  const decoded = decodedVideoFrame();
  expect(decoded('loadeddata', { ...video, seeking: true, currentTime: 45 })).toBe(false);
  expect(decoded('seeked', { ...video, currentTime: 45 })).toBe(true);
});

test('a paused seek can present on the first timeupdate after an early seeked event', () => {
  const decoded = decodedVideoFrame();
  expect(decoded('loadeddata', video, 45)).toBe(false);
  expect(decoded('seeked', video, 45)).toBe(false);
  expect(decoded('timeupdate', { ...video, currentTime: 45, seeking: true }, 45)).toBe(false);
  expect(decoded('timeupdate', { ...video, currentTime: 45 }, 45)).toBe(true);
});
