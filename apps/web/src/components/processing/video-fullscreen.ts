type FullscreenVideo = {
  requestFullscreen?: () => Promise<void>;
  webkitEnterFullscreen?: () => void;
};

/** Keep the same player and playback position, including Safari's native video mode. */
export const enterVideoFullscreen = async (video: FullscreenVideo): Promise<void> => {
  if (video.requestFullscreen) {
    await video.requestFullscreen();
  } else if (video.webkitEnterFullscreen) {
    video.webkitEnterFullscreen();
  } else {
    throw new Error('fullscreen_unavailable');
  }
};
