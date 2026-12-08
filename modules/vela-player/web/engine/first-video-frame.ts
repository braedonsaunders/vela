type FrameEvent = 'loadeddata' | 'timeupdate' | 'seeking' | 'seeked';

/** Fallback for element hosts whose compositor callback is missing or deferred. */
export function decodedVideoFrame() {
  let previousTime: number | undefined;
  return (event: FrameEvent, video: {
    readyState: number;
    videoWidth: number;
    currentTime: number;
    seeking: boolean;
  }, seekTarget: number | null = null): boolean => {
    // Some hosts report seeked early and supply the landed position on timeupdate.
    if (seekTarget !== null && Math.abs(video.currentTime - seekTarget) > 1) return false;
    const advanced = previousTime !== undefined && video.currentTime > previousTime;
    previousTime = event === 'seeking' || video.seeking ? undefined : video.currentTime;
    if (previousTime === undefined || video.readyState < 2 || video.videoWidth <= 0) return false;
    return event === 'loadeddata' || event === 'seeked' || (event === 'timeupdate' && (advanced || seekTarget !== null));
  };
}
