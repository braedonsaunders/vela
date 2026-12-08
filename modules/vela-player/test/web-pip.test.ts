import { expect, test } from 'bun:test';
import { pipCapabilities, pipHostSupport } from '../web/engine/host/platform';

test('standard PiP keeps its capability while starting and after the media ends', () => {
  const video = {
    requestPictureInPicture: async () => {},
    readyState: 0,
    videoWidth: 0,
    disablePictureInPicture: false,
  } as unknown as HTMLVideoElement;
  expect(pipCapabilities(video, false, true)).toEqual({ pip: true, pipReady: false });
  Object.assign(video, { readyState: 2, videoWidth: 1920 });
  expect(pipCapabilities(video, false, true)).toEqual({ pip: true, pipReady: true });
  expect(pipCapabilities(video, true, true)).toEqual({ pip: true, pipReady: false });
  expect(pipCapabilities(video, false, false)).toEqual({ pip: false, pipReady: false });
  video.disablePictureInPicture = true;
  expect(pipCapabilities(video, false, true)).toEqual({ pip: true, pipReady: false });
});

test('WebKit PiP reserves its control before the loaded media supports the mode', () => {
  let supportsMode = false;
  const video = {
    webkitSetPresentationMode() {},
    webkitSupportsPresentationMode: () => supportsMode,
    readyState: 0,
    videoWidth: 0,
  } as unknown as HTMLVideoElement;
  expect(pipHostSupport(video, false)).toBe(true);
  expect(pipCapabilities(video, false, false)).toEqual({ pip: true, pipReady: false });
  Object.assign(video, { readyState: 2, videoWidth: 1280 });
  expect(pipCapabilities(video, false, false)).toEqual({ pip: true, pipReady: false });
  supportsMode = true;
  expect(pipCapabilities(video, false, false)).toEqual({ pip: true, pipReady: true });
});
