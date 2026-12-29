import { afterEach, beforeEach, expect, test } from 'bun:test';
import { maxArtworkBytes, readSurfaceArtwork } from '../src/artwork-download';

const mime = 'image/jpeg';
const uri = 'http://localhost/poster';
const response = (size: number) => ({ size, type: mime, close: () => { closed++; } });
let closed: number;
let reads: number;
let request: ArtworkXHR;

class ArtworkXHR {
  readyState = 1;
  status = 200;
  length: string | null = null;
  response: ReturnType<typeof response> | null = null;
  readonly headers = new Map<string, string>();
  aborted = false;
  onreadystatechange: (() => void) | null = null;
  onprogress: ((event: { loaded: number }) => void) | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() { request = this; }
  open() {}
  send() {}
  setRequestHeader(name: string, value: string) { this.headers.set(name, value); }
  getResponseHeader() { return this.length; }
  abort() { this.aborted = true; this.onabort?.(); }
  receiveHeaders(length?: number) {
    this.length = length === undefined ? null : String(length);
    this.readyState = 2;
    this.onreadystatechange?.();
  }
  receive(size: number) {
    this.response = response(size);
    this.onload?.();
  }
}

class ArtworkReader {
  result = 'data:image/jpeg;base64,AAAA';
  onload: (() => void) | null = null;
  readAsDataURL() { reads++; this.onload?.(); }
}

const OriginalXHR = globalThis.XMLHttpRequest;
const OriginalReader = globalThis.FileReader;
beforeEach(() => {
  reads = closed = 0;
  globalThis.XMLHttpRequest = ArtworkXHR as unknown as typeof XMLHttpRequest;
  globalThis.FileReader = ArtworkReader as unknown as typeof FileReader;
});
afterEach(() => {
  globalThis.XMLHttpRequest = OriginalXHR;
  globalThis.FileReader = OriginalReader;
});

test('aborts an oversized artwork stream without a Content-Length before materializing it', async () => {
  const artwork = readSurfaceArtwork(uri, undefined, new AbortController().signal);
  request.receiveHeaders();
  request.onprogress?.({ loaded: maxArtworkBytes });
  expect(request.aborted).toBe(false);
  request.onprogress?.({ loaded: maxArtworkBytes + 8192 });
  expect(request.aborted).toBe(true);
  expect(await artwork).toBe('');
  expect(reads).toBe(0);
});

test('rejects an oversized final Blob when the transport omits progress', async () => {
  const artwork = readSurfaceArtwork(uri, undefined, new AbortController().signal);
  request.receiveHeaders();
  request.receive(maxArtworkBytes + 1);
  expect(await artwork).toBe('');
  expect(closed).toBe(1);
  expect(reads).toBe(0);
});

test('rejects an oversized advertised length at headers', async () => {
  const artwork = readSurfaceArtwork(uri, undefined, new AbortController().signal);
  request.receiveHeaders(maxArtworkBytes + 1);
  expect(await artwork).toBe('');
  expect(request.aborted).toBe(true);
  expect(reads).toBe(0);
});

test('transfers an authenticated in-budget poster and frees its native Blob', async () => {
  const artwork = readSurfaceArtwork(uri, { Authorization: 'Bearer fixture' }, new AbortController().signal);
  expect(request.headers.get('Authorization')).toBe('Bearer fixture');
  request.receiveHeaders(3);
  request.receive(3);
  expect(await artwork).toBe('AAAA');
  expect(reads).toBe(1);
  expect(closed).toBe(1);
});

test('aborts an artwork download when its surface leaves', async () => {
  const controller = new AbortController();
  const artwork = readSurfaceArtwork(uri, undefined, controller.signal);
  controller.abort();
  expect(request.aborted).toBe(true);
  expect(await artwork).toBe('');
});
