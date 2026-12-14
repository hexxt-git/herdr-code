// The sky at the window's top-left: which scene to paint (sun, weather) and painting it to a PNG.
// The sidebar's "top" copy owns the painting and publishes the picture in shared state; sky-layer.js
// draws it behind the sidebar's top, the spaces list and the tab bar (hexxt-tabs).

import { appHome, setShared, shared, settings } from "herdr";
import * as fs from "fs/promises";
import { paint } from "./sky.js";
import { encodePNG } from "./png.js";

const WEATHERS = ["clear", "partly", "cloudy", "fog", "rain", "storm", "snow"];

const SKY_HEIGHT = 250;
// How far the picture runs past the sidebar, behind the tab bar, fading out sideways.
const SKY_BEYOND = 220;
const KEY = "hexxt-sidebar.sky";
const DIR = "mods/hexxt-sidebar/.sky";
const FADE_MS = 2600;
const WEATHER_EVERY = 20 * 60e3;
const TICK = 5 * 60e3;
const PAINT_LOCK_MS = 60e3;

// Fades the picture out toward its right edge, from `from` to `to` (fractions of its width), so it
// dissolves behind the tab bar instead of stopping at the sidebar's edge.
function fadeSideways(px, w, h, from, to) {
  const keep = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const t = Math.min(1, Math.max(0, (x / w - from) / (to - from)));
    keep[x] = (1 - t * t * (3 - 2 * t)) ** 1.4;
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) { const o = (y * w + x) * 4 + 3; px[o] = Math.max(0, Math.min(255, Math.round(px[o] * keep[x] + Math.random() - 0.5))); }
}

// Deletes every painted picture but `keep`.
async function pruneExcept(keep) {
  const dir = `${appHome()}/${DIR}`;
  for (const name of await fs.readdir(dir).catch(() => []))
    if (name !== keep && name.endsWith(".png")) await fs.unlink(`${dir}/${name}`).catch(() => {});
}

// ---- the sun ----

// The sun's elevation in degrees at a time and place, and whether it is past noon there.
export function sun(date, lat, lon) {
  const rad = Math.PI / 180;
  const d = date.getTime() / 86400000 - 10957.5; // days since J2000
  const g = (357.529 + 0.98560028 * d) * rad;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / rad;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) * 15;
  const ha = ((((gmst + lon - ra) % 360) + 540) % 360) - 180; // -180..180, positive after noon
  const elev = Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha * rad)) / rad;
  return { elev, evening: ha > 0 };
}

// ---- the weather ----

// WWO codes, as wttr.in reports them. 176, 179, 182, 185 and 200 are "patchy ... nearby": somewhere
// around, not here, so they count as cloudy.
const CODES = {
  partly: [116],
  cloudy: [119, 122, 176, 179, 182, 185, 200],
  fog: [143, 248, 260],
  rain: [263, 266, 281, 284, 293, 296, 299, 302, 305, 308, 311, 314, 353, 356, 359],
  storm: [386, 389, 392, 395],
  snow: [227, 230, 317, 320, 323, 326, 329, 332, 335, 338, 350, 362, 365, 368, 371, 374, 377],
};
// Rain, snow or a storm only with some actual precipitation; a trace (under 0.2 mm) reads as cloudy.
export function weatherOf(code, precipMM = null) {
  const name = Object.entries(CODES).find(([, list]) => list.includes(Number(code)))?.[0] ?? "clear";
  const wet = name === "rain" || name === "snow" || name === "storm";
  return wet && precipMM !== null && Number(precipMM) < 0.2 ? "cloudy" : name;
}

// wttr.in finds the place from the request's address: no location is sent.
async function fetchWeather() {
  const r = await fetch("https://wttr.in/?format=j1");
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const body = await r.json();
  const area = body?.nearest_area?.[0];
  return {
    weather: weatherOf(body?.current_condition?.[0]?.weatherCode, body?.current_condition?.[0]?.precipMM ?? null),
    lat: Number(area?.latitude), lon: Number(area?.longitude),
    at: Date.now(),
  };
}

// Without a fix yet: the time zone's longitude, a middling latitude.
const guessPlace = () => ({ lat: 35, lon: -new Date().getTimezoneOffset() / 4 });

// The tour: a day of clear sky, each weather at noon, sunset and night, then the night's phases.
export const TOUR = [
  ...[[40, false], [8, false], [-2, false], [2, true], [-5, true], [-25, false]].map(([elev, evening]) => ({ elev, evening, weather: "clear", seed: 7 })),
  ...WEATHERS.filter(w => w !== "clear").flatMap(weather =>
    [[40, false], [2, true], [-25, false]].map(([elev, evening]) => ({ elev, evening, weather, seed: 7 }))),
  ...[19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 6].map(hour => ({ elev: -35, evening: false, weather: "clear", seed: 100 + hour * 37, hour })),
];

// ---- the owner: picks the scene, paints, publishes ----

export class SkyPainter {
  constructor(cx) {
    try { this.fix = JSON.parse(localStorage.getItem("sky.fix2") ?? "null"); } catch { this.fix = null; }
    this.width = 0;
    this.painting = 0;
    // Per load: pictures are cached by path, so a reload (sky.js changed) must write new names.
    this.build = Date.now().toString(36);
    this.tour = null;
    cx.timer.every(TICK, cx => this.update(cx));
    cx.spawn(async cx => { await this.refreshWeather(); this.update(cx); });
  }

  async refreshWeather() {
    if (this.fix && Date.now() - this.fix.at < WEATHER_EVERY) return;
    try {
      this.fix = await fetchWeather();
      localStorage.setItem("sky.fix2", JSON.stringify(this.fix));
    } catch {
      if (this.fix) this.fix.at = Date.now() - WEATHER_EVERY / 2; // try again in ten minutes
    }
  }

  // The sidebar's width, from the copy's render: a new width repaints at that size.
  setWidth(width, cx) {
    width = Math.round(width);
    if (width === this.width) return;
    this.width = width;
    cx.timer.after(400, cx => { if (this.width === width) this.update(cx); });
  }

  wanted(now = new Date()) {
    if (this.tour) return this.tour.states[this.tour.at];
    const place = Number.isFinite(this.fix?.lat) ? this.fix : guessPlace();
    const { elev, evening } = sun(now, place.lat, place.lon);
    return {
      elev: Math.round(elev), evening,
      weather: this.fix?.weather ?? "clear",
      // The folds move on every half hour, so the sky keeps changing a little even when nothing else does.
      seed: Math.floor(now.getTime() / 1800e3) % 997,
      // Local clock to the half hour: picks the night's phase.
      hour: Math.floor((now.getHours() + now.getMinutes() / 60) * 2) / 2,
    };
  }

  update(cx) {
    if (!this.width) return;
    cx.spawn(async cx => {
      if (!this.tour) await this.refreshWeather();
      const state = { ...this.wanted(), light: !settings().dark };
      const scale = 1.5;
      const width = this.width + SKY_BEYOND;
      const w = Math.round(width * scale), h = Math.round(SKY_HEIGHT * scale);
      const hour = state.elev < -14 ? `_h${state.hour ?? 21}` : "";
      const id = `${this.build}_${state.elev}_${state.evening ? "pm" : "am"}${hour}_${state.weather}_${state.seed}_${state.light ? "l" : "d"}_${w}`;
      if (shared(KEY)?.id === id) return;
      // A paint the engine stops (or that sleep interrupts) never reaches `finally`: the lock expires.
      if (Date.now() - this.painting < PAINT_LOCK_MS) { this.again = true; return; }
      const mine = this.painting = Date.now();
      try {
        const started = Date.now();
        const px = await paint(state, w, h, { pause: () => cx.sleep(1) });
        fadeSideways(px, w, h, (this.width - 60) / width, 1);
        await fs.mkdir(`${appHome()}/${DIR}`, { recursive: true });
        await fs.writeFile(`${appHome()}/${DIR}/${id}.png`, encodePNG(w, h, px));
        setShared(KEY, { id, file: `${DIR}/${id}.png`, width, height: SKY_HEIGHT, state, ms: Date.now() - started, instant: Boolean(this.tour?.manual) });
        // Once the new picture has faded in, every other one can go (older builds and interrupted runs leave some).
        cx.timer.after(FADE_MS + 4000, () => { if (shared(KEY)?.id === id) pruneExcept(`${id}.png`); });
      } finally {
        if (this.painting !== mine) return;
        this.painting = 0;
        // A newer scene was asked for while this one painted.
        if (this.again) { this.again = false; this.update(cx); }
      }
    });
  }

  // Steps through a spread of scenes, a few seconds each, then back to the real sky.
  startTour(cx) {
    const tour = this.tour = { states: TOUR, at: 0 };
    this.update(cx);
    // Each scene takes a few seconds to paint and fade in, then shows for a moment.
    const next = cx => {
      if (this.tour !== tour) return;
      if (++tour.at >= tour.states.length) this.tour = null;
      this.update(cx);
      if (this.tour === tour) cx.timer.after(7000, next);
    };
    cx.timer.after(7000, next);
  }

  // Shows one scene of the tour, for screenshots (`herdr-app do hexxt-sidebar.sky-go-19`), until sky-stop.
  goto(index, cx) {
    if (!(index >= 0 && index < TOUR.length)) return;
    this.tour = { states: TOUR, at: index, manual: true };
    this.update(cx);
  }

  // Ends any tour: back to the real sky (`herdr-app do hexxt-sidebar.sky-stop`).
  stop(cx) {
    this.tour = null;
    this.update(cx);
  }
}
