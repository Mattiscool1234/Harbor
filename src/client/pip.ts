export type PipVideo = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
  autoPictureInPicture?: boolean;
};

/** iPhone, iPad, and desktop Safari play HLS in the video element. Other desktops use hls.js. */
export function prefersNativeHls(ua = "", platform = "", touchPoints = 0) {
  const iOS = /iPad|iPhone|iPod/.test(ua) || (platform === "MacIntel" && touchPoints > 1);
  const desktopSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Android/.test(ua);
  return iOS || desktopSafari;
}

export function pipAvailable(video: PipVideo | null) {
  if (!video) return false;
  if (video.webkitSupportsPresentationMode?.("picture-in-picture")) return true;
  return typeof video.requestPictureInPicture === "function" && document.pictureInPictureEnabled !== false;
}

export function pipActive(video: PipVideo | null) {
  if (!video) return false;
  if (video.webkitPresentationMode === "picture-in-picture") return true;
  return document.pictureInPictureElement === video;
}

/** Keep the browser from blocking picture-in-picture, and float playback when the app is backgrounded. */
export function allowPip(video: PipVideo) {
  video.disablePictureInPicture = false;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  video.setAttribute("webkit-playsinline", "");
  if ("autoPictureInPicture" in video) video.autoPictureInPicture = true;
}

/**
 * iOS/WebKit uses presentation mode when the element offers it.
 * Other browsers use the standard picture-in-picture call.
 * Call this from the button tap.
 */
export async function togglePip(video: PipVideo): Promise<void> {
  if (video.webkitSupportsPresentationMode?.("picture-in-picture") && video.webkitSetPresentationMode) {
    const next = video.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture";
    video.webkitSetPresentationMode(next);
    return;
  }
  if (document.pictureInPictureElement) {
    await document.exitPictureInPicture();
    return;
  }
  await video.requestPictureInPicture();
}
