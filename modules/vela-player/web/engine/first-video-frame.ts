type FrameEvent = 'loadeddata' | 'timeupdate' | 'seeking' | 'seeked';

/** Fallback for element hosts whose compositor callback is missing or deferred. */
export function decodedVideoFrame() {
  let previousTime: number | undefined;
  return (event: FrameEvent, video: {
    readyState: number;
    videoWidth: number;
    currentTime: number;
    seeking: boolean;
  }): boolean => {
    const advanced = previousTime !== undefined && video.currentTime > previousTime;
    previousTime = event === 'seeking' || video.seeking ? undefined : video.currentTime;
    if (previousTime === undefined || video.readyState < 2 || video.videoWidth <= 0) return false;
    return event === 'loadeddata' || event === 'seeked' || (event === 'timeupdate' && advanced);
  };
}
