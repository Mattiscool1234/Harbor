import { PLATFORM_LABEL, type VideoDetails, type VideoItem } from "./types.js";

export function hasKnownCreator(item: VideoItem) {
  return !!item.channel.id && item.channel.id !== item.source;
}

export function preserveWatchMetadata(details: VideoDetails, preview?: VideoItem): VideoDetails {
  if (!preview || preview.source !== details.source || preview.id !== details.id) return details;
  const genericTitle = !details.title || details.title === `${PLATFORM_LABEL[details.source]} video`;
  const channel = !hasKnownCreator(details) && hasKnownCreator(preview) ? preview.channel : details.channel;
  return {
    ...details,
    title: genericTitle && preview.title ? preview.title : details.title,
    thumbnail: details.thumbnail || preview.thumbnail,
    durationSec: details.durationSec || preview.durationSec,
    publishedAt: details.publishedAt || preview.publishedAt,
    publishedText: details.publishedText || preview.publishedText,
    viewCount: details.viewCount ?? preview.viewCount,
    viewText: details.viewText || preview.viewText,
    channel,
  };
}
