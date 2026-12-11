import assert from "node:assert/strict";
import { test } from "node:test";
import { feedPlatforms, togglePlatform } from "../src/client/feed.js";
import type { PlatformId } from "../src/shared/types.js";

const sources: PlatformId[] = ["youtube", "twitch", "rumble"];

test("source chips narrow from All and make it easy to return to All", () => {
  assert.deepEqual(feedPlatforms([], sources), sources);
  assert.deepEqual(togglePlatform([], "youtube", sources), ["youtube"]);
  assert.deepEqual(togglePlatform(["youtube"], "youtube", sources), []);
  assert.deepEqual(togglePlatform(["youtube"], "twitch", sources), ["youtube", "twitch"]);
  assert.deepEqual(togglePlatform(["youtube", "twitch"], "rumble", sources), []);
});

test("a saved filter never requests a disabled source", () => {
  assert.deepEqual(feedPlatforms(["youtube", "kick"], sources), ["youtube"]);
  assert.deepEqual(feedPlatforms(["kick"], sources), sources);
  assert.deepEqual(feedPlatforms(["youtube"], []), []);
  assert.deepEqual(togglePlatform(["youtube"], "kick", sources), ["youtube"]);
});
