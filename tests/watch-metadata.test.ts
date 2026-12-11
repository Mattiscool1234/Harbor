import assert from "node:assert/strict";
import { test } from "node:test";
import { youtubePublicMetadata } from "../src/server/sources/youtube-metadata.js";
import { preserveWatchMetadata, hasKnownCreator } from "../src/shared/watch-metadata.js";
import type { VideoDetails, VideoItem } from "../src/shared/types.js";

const fallback: VideoDetails = {
  source: "youtube", id: "AbcdefGh123", title: "YouTube video", channel: { source: "youtube", id: "youtube", name: "YouTube" },
  streams: [], related: [], playbackBlocked: true,
};
const feed: VideoItem = { source: "youtube", id: fallback.id, title: "A short film", channel: { source: "youtube", id: "@creator", name: "The creator" }, durationSec: 60 };

test("a fallback uses known feed metadata without changing how the video can play", () => {
  const next = preserveWatchMetadata(fallback, feed);
  assert.equal(next.title, feed.title);
  assert.equal(next.channel.id, feed.channel.id);
  assert.equal(next.durationSec, 60);
  assert.equal(next.playbackBlocked, true);
  assert.deepEqual(next.streams, []);
  assert.equal(hasKnownCreator(fallback), false);
  assert.equal(preserveWatchMetadata(fallback, { ...feed, id: "other" }), fallback);
  assert.equal(preserveWatchMetadata({ ...fallback, title: "Confirmed title" }, feed).title, "Confirmed title");
});

test("YouTube preview metadata uses public oEmbed, without trusting returned HTML or arbitrary URLs", async () => {
  let count = 0;
  const mock: typeof fetch = async (input) => {
    count++;
    const url = new URL(String(input));
    assert.equal(url.origin + url.pathname, "https://www.youtube.com/oembed");
    assert.equal(url.searchParams.get("url"), "https://www.youtube.com/watch?v=AbcdefGh123");
    return Response.json({ title: "An example", html: "<iframe src=example></iframe>", author_name: "Creator", author_url: "https://www.youtube.com/@creator", thumbnail_url: "http://elsewhere.test/a.png" });
  };
  assert.equal(await youtubePublicMetadata("invalid", mock), null);
  const metadata = await youtubePublicMetadata(fallback.id, mock);
  assert.deepEqual(metadata, { title: "An example", channel: { source: "youtube", id: "@creator", name: "Creator" } });
  assert.equal(count, 1);
  const denied: typeof fetch = async () => new Response(null, { status: 403 });
  assert.equal(await youtubePublicMetadata(fallback.id, denied), null);
});
