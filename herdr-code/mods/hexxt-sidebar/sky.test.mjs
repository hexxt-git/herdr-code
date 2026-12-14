// Tests for the sidebar sky: node ~/.config/herdr-app/mods/hexxt-sidebar/sky.test.mjs
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { paint, WEATHERS } from "./sky.js";
import { encodePNG } from "./png.js";

// Every scene paints without NaNs and fades to transparent at the bottom.
for (const weather of Object.keys(WEATHERS))
  for (const elev of [-40, -8, -2, 3, 20, 60])
    for (const evening of [false, true]) {
      const px = await paint({ elev, evening, weather, seed: 1 }, 40, 50);
      assert.equal(px.length, 40 * 50 * 4);
      assert.ok(px[3] > 250, `${weather} ${elev}: opaque at the top`);
      assert.ok(px[px.length - 1] < 8, `${weather} ${elev}: clear at the bottom`);
    }

// The PNG decodes back to the same pixels.
const rgba = new Uint8Array(3 * 2 * 4).map((_, i) => i * 7);
const png = encodePNG(3, 2, rgba);
assert.deepEqual([...png.slice(1, 4)].map(c => String.fromCharCode(c)).join(""), "PNG");
const idat = png.slice(8 + 25 + 8, png.length - 12 - 4);
const raw = inflateSync(idat);
assert.deepEqual([...raw], [0, ...rgba.slice(0, 12), 0, ...rgba.slice(12)]);

console.log("sky: ok");
