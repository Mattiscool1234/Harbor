import assert from "node:assert/strict";
import { test } from "node:test";
import { prefersNativeHls } from "../src/client/pip.js";

const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const crios = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1";
const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const macSafari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

test("iPhone and iPad play HLS in the video element so picture-in-picture can use it", () => {
  assert.equal(prefersNativeHls(iphone, "iPhone", 5), true);
  assert.equal(prefersNativeHls(crios, "iPhone", 5), true);
  assert.equal(prefersNativeHls(macSafari, "MacIntel", 5), true);
  assert.equal(prefersNativeHls(macSafari, "MacIntel", 0), true);
  assert.equal(prefersNativeHls(chrome, "Win32", 0), false);
});
