// The first sidebar sky, kept for reference: copy it over sky.js to use it again.
// The sky behind the top of the sidebar: a mesh gradient painted from the sun's height and the weather.
// Pure: no Herdr imports, so Node can render every state (sky.test.mjs, tools/sky-gallery.mjs).
//
// A scene is a base color and a handful of soft blobs. Each pixel is the blobs' colors averaged in
// OKLab, weighted by Gaussians around their centres, after a gentle sine warp of the coordinates (the
// silky folds). Keyframes along the sun's elevation (separate for morning and evening) are interpolated,
// then the weather recolors the scene and adds its own blobs and texture. The picture fades to
// transparent at the bottom; triangular dither keeps the long fades from banding.

// ---- color ----

const srgbToLinear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

export function hexToLab(hex) {
  const n = parseInt(hex.slice(1, 7), 16);
  const r = srgbToLinear(((n >> 16) & 255) / 255), g = srgbToLinear(((n >> 8) & 255) / 255), b = srgbToLinear((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

// OKLab to sRGB in 0..1 (unclamped).
function labToRgb(L, A, B, out) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  out[0] = toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  out[1] = toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  out[2] = toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
}
const toSrgb = c => (c <= 0 ? 0 : c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

const mix = (a, b, t) => a + (b - a) * t;
const mixLab = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---- scenes ----

// Blobs: [x, y, radius, color], x and y in 0..1 of the picture (y down), radius in picture widths.
// Every keyframe has the same number of blobs in the same roles, so neighbours interpolate cleanly:
// 0 top-left glow (behind the window buttons), 1 top-right, 2 middle accent, 3 low-left, 4 low-right.
const K = (elev, base, blobs) => ({ elev, base, blobs });

const MORNING = [
  K(-90, "#05071a", [[0.12, 0.02, 0.55, "#1c2266"], [0.9, 0.08, 0.5, "#2b1a5e"], [0.5, 0.42, 0.45, "#0e2f63"], [0.05, 0.62, 0.42, "#341b66"], [0.95, 0.7, 0.45, "#0b1f4d"]]),
  K(-14, "#080c26", [[0.1, 0.0, 0.58, "#25307e"], [0.92, 0.1, 0.5, "#4a2a86"], [0.48, 0.45, 0.45, "#163f80"], [0.04, 0.64, 0.42, "#5a2f86"], [0.96, 0.72, 0.45, "#122a62"]]),
  K(-6, "#151338", [[0.12, 0.0, 0.6, "#4b3fb0"], [0.9, 0.06, 0.52, "#b0559e"], [0.5, 0.44, 0.48, "#2f4fa6"], [0.06, 0.62, 0.42, "#e07a8a"], [0.95, 0.7, 0.45, "#3a2f8a"]]),
  K(-1, "#2a1a48", [[0.1, 0.0, 0.6, "#7a5fd0"], [0.88, 0.05, 0.55, "#ff8a7a"], [0.5, 0.42, 0.5, "#e86fa0"], [0.06, 0.62, 0.45, "#ffb38a"], [0.95, 0.7, 0.45, "#5a3fa6"]]),
  K(5, "#3a2a5a", [[0.12, 0.0, 0.62, "#ffc48a"], [0.88, 0.06, 0.55, "#ff9a8a"], [0.48, 0.42, 0.5, "#9a7ee0"], [0.06, 0.62, 0.45, "#ffd9a0"], [0.95, 0.7, 0.45, "#6f86e0"]]),
  K(14, "#1f4f96", [[0.12, 0.0, 0.62, "#ffe2b0"], [0.9, 0.06, 0.55, "#7fc8ff"], [0.5, 0.44, 0.5, "#4d8cf0"], [0.05, 0.62, 0.45, "#a9d8ff"], [0.95, 0.7, 0.45, "#3a6fd6"]]),
  K(32, "#1b5bc0", [[0.12, 0.0, 0.62, "#bfe8ff"], [0.9, 0.06, 0.55, "#4fb0ff"], [0.5, 0.44, 0.5, "#2f7df0"], [0.05, 0.62, 0.45, "#6fd0f5"], [0.95, 0.7, 0.45, "#2a62d0"]]),
  K(90, "#1a58c4", [[0.12, 0.0, 0.62, "#d6f1ff"], [0.9, 0.06, 0.55, "#3ea6ff"], [0.5, 0.44, 0.5, "#2a74ee"], [0.05, 0.62, 0.45, "#5cc8f2"], [0.95, 0.7, 0.45, "#2459c9"]]),
];

const EVENING = [
  K(-90, MORNING[0].base, MORNING[0].blobs),
  K(-14, "#0a0a28", [[0.1, 0.0, 0.58, "#2d2a80"], [0.92, 0.1, 0.5, "#5a2580"], [0.48, 0.45, 0.45, "#1a3478"], [0.04, 0.64, 0.42, "#6a2a78"], [0.96, 0.72, 0.45, "#16245e"]]),
  K(-6, "#1a0f36", [[0.12, 0.0, 0.6, "#5530b0"], [0.9, 0.06, 0.52, "#d0408a"], [0.5, 0.44, 0.48, "#7a2fa8"], [0.06, 0.62, 0.42, "#ff6a5a"], [0.95, 0.7, 0.45, "#3a1f86"]]),
  K(-1, "#2c0f3a", [[0.1, 0.0, 0.6, "#8a3fe0"], [0.88, 0.05, 0.55, "#ff4f6e"], [0.5, 0.42, 0.5, "#e0409a"], [0.06, 0.62, 0.45, "#ff8a3d"], [0.95, 0.7, 0.45, "#5a2fb0"]]),
  K(5, "#3a1838", [[0.12, 0.0, 0.62, "#ffb04a"], [0.88, 0.06, 0.55, "#ff5f5f"], [0.48, 0.42, 0.5, "#d9488f"], [0.06, 0.62, 0.45, "#ffcf6a"], [0.95, 0.7, 0.45, "#7a3fc0"]]),
  K(14, "#2a4a90", [[0.12, 0.0, 0.62, "#ffd08a"], [0.9, 0.06, 0.55, "#7ab8ff"], [0.5, 0.44, 0.5, "#5a7ee6"], [0.05, 0.62, 0.45, "#ffc0a0"], [0.95, 0.7, 0.45, "#3a62c6"]]),
  K(32, MORNING[6].base, MORNING[6].blobs),
  K(90, MORNING[7].base, MORNING[7].blobs),
];

function keyframe(frames, elev) {
  let i = 0;
  while (i < frames.length - 2 && elev > frames[i + 1].elev) i++;
  const a = frames[i], b = frames[i + 1];
  const t = smooth(0, 1, (elev - a.elev) / (b.elev - a.elev));
  return {
    base: mixLab(hexToLab(a.base), hexToLab(b.base), t),
    blobs: a.blobs.map((p, j) => {
      const q = b.blobs[j];
      return { x: mix(p[0], q[0], t), y: mix(p[1], q[1], t) * 0.62, r: mix(p[2], q[2], t) * 0.8, c: mixLab(hexToLab(p[3]), hexToLab(q[3]), t) };
    }),
  };
}

// What the weather does to a scene: chroma kept, lightness scale, a tint mixed in, extra blobs and a texture.
export const WEATHERS = {
  clear: { chroma: 1, light: 1 },
  partly: { chroma: 0.85, light: 1, clouds: 2 },
  cloudy: { chroma: 0.45, light: 0.85, tint: ["#5a6478", 0.35], clouds: 3 },
  fog: { chroma: 0.4, light: 0.8, tint: ["#6c7280", 0.4], soft: 1.4, haze: 0.55 },
  rain: { chroma: 0.55, light: 0.72, tint: ["#2f5a78", 0.35], texture: "rain" },
  storm: { chroma: 0.6, light: 0.5, tint: ["#2a2350", 0.45], glow: "#7a5cff", texture: "rain" },
  snow: { chroma: 0.55, light: 0.95, tint: ["#b8cbef", 0.3], clouds: 2, texture: "snow" },
};

// The scene for a sun elevation (degrees), half of day and weather.
export function scene({ elev, evening = false, weather = "clear", seed = 0, light = false }) {
  const w = WEATHERS[weather] ?? WEATHERS.clear;
  const k = keyframe(evening ? EVENING : MORNING, elev);
  const dark = 1 - smooth(-8, 4, elev); // 1 at night, 0 by day
  const tint = w.tint ? hexToLab(w.tint[0]) : null;
  const grade = (c) => {
    let [L, A, B] = c;
    // At night the weather mostly recolors: darkening an already dark sky would leave nothing to see.
    A *= mix(w.chroma, Math.max(w.chroma, 0.8), dark); B *= mix(w.chroma, Math.max(w.chroma, 0.8), dark);
    L *= mix(w.light, 1, dark * 0.8);
    if (tint) [L, A, B] = mixLab([L, A, B], [mix(tint[0], L, dark), tint[1], tint[2]], w.tint[1] * mix(1, 0.6, dark));
    L = Math.max(L, 0.26); // a floor, so a night sky still glows
    if (light) { L = mix(L, 0.93, 0.55); A *= 0.6; B *= 0.6; }
    return [Math.max(0, Math.min(1, L)), A, B];
  };
  const blobs = k.blobs.map(b => ({ ...b, r: b.r * (w.soft ?? 1), c: grade(b.c) }));
  // Clouds: pale, low-chroma blobs drifting across the top, lit by the scene's own top-left color.
  for (let i = 0; i < (w.clouds ?? 0); i++) {
    const lit = grade(k.blobs[0].c);
    const c = [mix(lit[0], mix(0.82, 0.3, dark), 0.6), lit[1] * 0.25, lit[2] * 0.25];
    blobs.push({ x: 0.2 + 0.62 * ((i * 0.618 + seed * 0.07) % 1), y: 0.08 + 0.18 * (i % 2), r: 0.32, c, flat: 0.6 });
  }
  if (w.glow) blobs.push({ x: 0.72, y: 0.18, r: 0.34, c: grade(hexToLab(w.glow)).map((v, i) => (i ? v / w.chroma * 1.2 : 0.62)), flat: 0 });
  const base = grade(k.base);
  // The deep color the bottom sinks into: the base, darkened, keeping some of its hue.
  const deep = [Math.min(base[0], 0.16 + (light ? 0.7 : 0)), base[1] * 0.7, base[2] * 0.7];
  return {
    base, deep, blobs, seed,
    haze: w.haze ?? 0,
    stars: weather === "clear" || weather === "partly" ? smooth(-4, -14, elev) * (weather === "partly" ? 0.5 : 1) : 0,
    texture: w.texture ?? null,
    light,
  };
}

// ---- painting ----

function rng(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

// Paints the scene into an RGBA byte array (straight alpha). `height` is the full picture; the
// fade to transparent starts at `fadeFrom` of it. `pause` (optional, async) is awaited between
// bands of rows so a long paint doesn't block its caller.
export const paint = (state, width, height, opts) => paintScene(scene(state), width, height, opts);

async function paintScene(sc, width, height, { fadeFrom = 0.3, pause } = {}) {
  const px = new Uint8Array(width * height * 4);
  const rand = rng(sc.seed * 7919 + 17);
  const ph = [0, 1, 2, 3, 4, 5].map(() => rand() * Math.PI * 2);
  const aspect = height / width;
  const blobs = sc.blobs.map(b => ({ ...b, k: 1 / (b.r * b.r) }));
  const rgb = [0, 0, 0];
  const scale = width / 278;
  const stars = sc.stars > 0 ? starField(width, height, sc.seed, sc.stars, scale) : null;
  const flakes = sc.texture === "snow" ? flakeField(width, height, sc.seed, scale) : null;
  const streaks = sc.texture === "rain" ? streakField(width, height, sc.seed, scale) : null;
  const band = 24;
  for (let y = 0; y < height; y++) {
    if (pause && y % band === 0 && y) await pause();
    const v = y / height;
    for (let x = 0; x < width; x++) {
      const u = x / width;
      // The warp, twice over: sines fold the plane, then sines of the folded plane swirl it into ribbons.
      const yy = v * aspect;
      const f = 1 / FOLD, a = FOLD;
      const u1 = u + a * 0.09 * Math.sin(yy * 3.3 * f + ph[0]) + a * 0.05 * Math.sin((u * 2.1 + yy * 1.6) * 2.4 * f + ph[1]);
      const v1 = yy + a * 0.08 * Math.sin(u * 3.9 * f + ph[2]) + a * 0.045 * Math.sin((u * 1.7 - yy * 2.4) * 2.2 * f + ph[3]);
      const wu = u1 + a * 0.05 * Math.sin((v1 * 6.1 + u1 * 2.0) * f + ph[4]);
      const wv = v1 + a * 0.05 * Math.sin((u1 * 5.3 - v1 * 1.5) * f + ph[5]);
      let L = sc.base[0] * 0.18, A = sc.base[1] * 0.18, B = sc.base[2] * 0.18, W = 0.18;
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        const dx = wu - b.x, dy = wv - b.y * aspect;
        const w = Math.exp(-(dx * dx + dy * dy) * b.k * 3);
        L += b.c[0] * w; A += b.c[1] * w; B += b.c[2] * w; W += w;
      }
      L /= W; A /= W; B /= W;
      // A soft sheen along the top edge; for fog, slow drifting banks of mist.
      L += 0.03 * (1 - smooth(0, 0.22, v));
      if (sc.haze) {
        const bank = 0.5 + 0.5 * Math.sin(yy * 11 + 1.6 * Math.sin(u * 4.2 + ph[4]) + ph[5]);
        L += sc.haze * (1 - smooth(0.05, 0.7, v)) * (0.2 + 0.8 * bank * bank) * (0.72 - L) * 0.7;
      }
      // Highlights roll off, so the top never glares behind the window buttons and the search field.
      if (L > 0.68) L = 0.68 + (L - 0.68) * 0.35;
      // As it falls it sinks into the scene's own deep color (not black, which turns warm colors to mud).
      const sink = smooth(0.12, 0.9, v);
      L = mix(L, sc.deep[0], sink); A = mix(A, sc.deep[1], sink * 0.85); B = mix(B, sc.deep[2], sink * 0.85);
      labToRgb(L, A, B, rgb);
      let r = rgb[0], g = rgb[1], bl = rgb[2];
      if (streaks) { const s = streaks[y * width + x]; r += s * 0.8; g += s * 0.9; bl += s; }
      if (stars) { const s = stars[y * width + x]; r += s; g += s; bl += s * 1.05; }
      if (flakes) { const s = flakes[y * width + x]; r += s; g += s; bl += s; }
      // Grain, then dither to 8 bits.
      const grain = (rand() - 0.5) * 0.018;
      const alpha = 1 - smooth(fadeFrom, 1, v) ** 0.9;
      const o = (y * width + x) * 4;
      px[o] = q8(r + grain, rand, rand);
      px[o + 1] = q8(g + grain, rand, rand);
      px[o + 2] = q8(bl + grain, rand, rand);
      px[o + 3] = q8(alpha, rand, rand);
    }
  }
  return px;
}

// How big drops, flakes and stars are, relative to one point at 1x.
const DETAIL = 1.3;
// How large the folds of the warp are.
const FOLD = 1.3;

const q8 = (c, r1, r2) => Math.max(0, Math.min(255, Math.round(c * 255 + r1() - r2())));

// Short, faint, slanted streaks, brighter at their lower end.
function streakField(w, h, seed, scale) {
  const f = new Float32Array(w * h);
  const rand = rng(seed + 303);
  const n = Math.round(w * h / 300 / scale / scale);
  for (let i = 0; i < n; i++) {
    const x0 = rand() * w, y0 = rand() * h * 0.8;
    const near = rand() ** 2;
    const len = (7 + near * 16) * scale * DETAIL;
    const amp = (0.035 + near * 0.06) * (1 - y0 / h);
    for (let s = 0; s <= len; s += 0.5) dab(f, w, h, x0 - s * 0.22, y0 + s, (0.45 * scale + near * 0.3) * DETAIL, amp * (s / len) * 0.5);
  }
  return f;
}

function starField(w, h, seed, strength, scale) {
  const f = new Float32Array(w * h);
  const rand = rng(seed + 101);
  const n = Math.round(w * h / 900 / scale / scale);
  for (let i = 0; i < n; i++) {
    const cx = rand() * w, cy = rand() * h * 0.75;
    const big = rand() ** 6;
    const rad = (0.6 + big * 1.4) * scale * DETAIL;
    const amp = (0.25 + rand() * 0.55 + big * 0.4) * strength * (1 - cy / (h * 0.8));
    dab(f, w, h, cx, cy, rad, amp);
  }
  return f;
}

function flakeField(w, h, seed, scale) {
  const f = new Float32Array(w * h);
  const rand = rng(seed + 202);
  const n = Math.round(w * h / 1400 / scale / scale);
  for (let i = 0; i < n; i++) {
    const cx = rand() * w, cy = rand() * h * 0.8;
    const near = rand() ** 3;
    dab(f, w, h, cx, cy, (0.9 + near * 2.6) * scale * DETAIL, (0.12 + near * 0.22) * (1 - cy / h));
  }
  return f;
}

function dab(f, w, h, cx, cy, rad, amp) {
  const R = Math.ceil(rad * 2.5);
  for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(h - 1, Math.ceil(cy + R)); y++)
    for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(w - 1, Math.ceil(cx + R)); x++) {
      const d2 = ((x - cx) ** 2 + (y - cy) ** 2) / (rad * rad);
      f[y * w + x] += amp * Math.exp(-d2 * 1.6);
    }
}
