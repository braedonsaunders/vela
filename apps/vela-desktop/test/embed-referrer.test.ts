import { expect, test } from 'bun:test';
const { APP_REFERRER, attachRequestHeaders, withEmbedReferrer } = require('../embed-referrer');

test('the trailer embed frame names the app when the page sends no referrer', () => {
  expect(withEmbedReferrer({ resourceType: 'subFrame', requestHeaders: { Accept: 'text/html' } })).toEqual({ Accept: 'text/html', Referer: APP_REFERRER });
  expect(withEmbedReferrer({ resourceType: 'subFrame', requestHeaders: { referer: 'http://vela.localhost/' } })).toEqual({ referer: 'http://vela.localhost/' });
  expect(withEmbedReferrer({ resourceType: 'xhr', requestHeaders: {} })).toEqual({});
});

test('only the trailer and launch request paths are filtered', () => {
  let filter: { urls: string[] } | undefined;
  attachRequestHeaders({ webRequest: { onBeforeSendHeaders: (value: { urls: string[] }) => { filter = value; } } });
  expect(filter).toEqual({ urls: ['https://www.youtube-nocookie.com/embed/*',
    'http://*/vela/v0/titles/*/launch', 'https://*/vela/v0/titles/*/launch'] });
});

test('only an authenticated launch from the main app frame gains the exact Electron origin', () => {
  const launch = { url: 'http://ether.local:32550/vela/v0/titles/12/launch', method: 'POST', resourceType: 'xhr',
    frame: { url: 'vela-app://app/vela/play/app/12', parent: null as object | null },
    requestHeaders: { Authorization: 'Bearer test' } as Record<string, string> };
  let headers: Record<string, string> | undefined;
  let listener!: (details: typeof launch, respond: (result: { requestHeaders: Record<string, string> }) => void) => void;
  attachRequestHeaders({ webRequest: { onBeforeSendHeaders: (_: unknown, fn: typeof listener) => { listener = fn; } } });
  const send = (details: typeof launch) => { listener(details, result => { headers = result.requestHeaders; }); return headers; };
  expect(send(launch)).toEqual({ ...launch.requestHeaders, Origin: 'vela-app://app' });
  expect(send({ ...launch, frame: { ...launch.frame, parent: {} } })).toEqual(launch.requestHeaders);
  expect(send({ ...launch, frame: { ...launch.frame, url: 'vela-app://other/vela/' } })).toEqual(launch.requestHeaders);
  expect(send({ ...launch, url: 'http://ether.local:32550/vela/v0/titles/12' })).toEqual(launch.requestHeaders);
  expect(send({ ...launch, requestHeaders: {} })).toEqual({});
  const existing = { Authorization: 'Bearer test', origin: 'null' };
  expect(send({ ...launch, requestHeaders: existing })).toEqual(existing);
});
