// Procedural sky: atmospheric light (air-mass gradient, forward-scattering glow, self-shadowed
// perspective clouds) graded to rich, saturated colour, everything soft, twisted by a domain warp
// into coloured streams. Rain streaks, snow, stars and a lightning bolt on top. Pure ES module:
// skyview.js calls paint(); Node runs it in sky.test.mjs. The first sky (a blob mesh) is kept in
// .sky-v1.js: copy it over this file to use it again.

const DEG = Math.PI / 180;
// The picture's height in points (the host's SKY_HEIGHT).
const PT_H = 250;
// Light appearance: sky brightness, and how much of the dark picture's colour survives.
const LIGHT_BASE = 0.74;
const LIGHT_RANGE = 0.16;
const LIGHT_CHROMA = 0.42;
const LIGHT_CHROMA_MAX = 0.3;

// ---------- noise ----------

const lattice = (() => {
  const t = new Float32Array(256 * 256);
  let s = 0x9e3779b9 | 0;
  for (let i = 0; i < t.length; i++) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    t[i] = (s >>> 0) / 4294967296;
  }
  return t;
})();

function vnoise(x, y) {
  const xf = Math.floor(x), yf = Math.floor(y);
  let fx = x - xf, fy = y - yf;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const x0 = xf & 255, y0 = (yf & 255) << 8, x1 = (x0 + 1) & 255, y1 = ((yf + 1) & 255) << 8;
  const a = lattice[y0 + x0], b = lattice[y0 + x1], c = lattice[y1 + x0], d = lattice[y1 + x1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

function fbm(x, y, oct) {
  let sum = 0, amp = 0.5, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * vnoise(x, y);
    norm += amp;
    const nx = 1.28 * x - 0.96 * y + 17.3;
    y = 0.96 * x + 1.28 * y + 9.1;
    x = nx;
    amp *= 0.5;
  }
  return sum / norm;
}

function mulberry32(a) {
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- helpers ----------

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const desat = (c, k) => {
  const y = lum(c);
  return [mix(c[0], y, k), mix(c[1], y, k), mix(c[2], y, k)];
};
const scale3 = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const toLin = (x) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));
const hexLin = (h) => [1, 3, 5].map((i) => toLin(parseInt(h.slice(i, i + 2), 16) / 255));

function hg(cosT, g) {
  const g2 = g * g;
  const d = 1 + g2 - 2 * g * cosT;
  return (1 - g2) / (12.566 * d * Math.sqrt(d));
}

// ---------- colour keyframes ----------
// Per sun elevation: zenith, mid sky, horizon away from the sun, horizon under the sun,
// glow colour and strength, sunlit cloud colour, cloud shadow colour. sRGB hex.

const KEYS = ["zen", "mid", "hor", "horSun", "glow", "lit", "shade"];
const NIGHT = ["#0a0f3e", "#151a62", "#262a80", "#2a2c84", "#000000", 0, "#3c3e8e", "#1c2060"];
const NOON = ["#0b44c8", "#1c6ee6", "#2c9af8", "#50b0fa", "#fff6e0", 0.55, "#f4f8ff", "#7088bc"];
const DAY = ["#0f48c2", "#2670e0", "#3c9cf4", "#7cb8f4", "#fff0d0", 0.6, "#f6f4f0", "#7486b4"];

const EVENING = [
  [-90, ...NIGHT], [-20, ...NIGHT],
  [-14, "#0c1250", "#1a1c6c", "#2e2a86", "#3a2c88", "#4a3490", 0.08, "#2c2c76", "#16184c"],
  [-9, "#10165a", "#262274", "#4a2e8a", "#6e2e86", "#7a3a8e", 0.2, "#4a3486", "#1e1c52"],
  [-5, "#181c66", "#3c2884", "#8a3690", "#d23a6a", "#e2486a", 0.45, "#b04a8e", "#2e245e"],
  [-2, "#1e2678", "#5a2e98", "#c24480", "#ff5232", "#ff6034", 0.75, "#f2687e", "#46306e"],
  [1, "#26348a", "#6a44aa", "#e06486", "#ff7426", "#ff8a30", 1.0, "#ff9468", "#5a407a"],
  [4, "#2a46a6", "#5c64c4", "#e2869c", "#ff8448", "#ffa050", 0.95, "#ffb47a", "#6a5488"],
  [11, "#1e54b8", "#3e82d8", "#a8b4e0", "#ffb49a", "#ffd090", 0.8, "#ffe2c0", "#7478a8"],
  [25, ...DAY], [55, ...NOON], [90, ...NOON],
];

const MORNING = [
  [-90, ...NIGHT], [-20, ...NIGHT],
  [-14, "#0c1452", "#152070", "#22308c", "#283490", "#36409a", 0.08, "#283676", "#141c4e"],
  [-9, "#0e1e62", "#1a3288", "#2e4eaa", "#4a54ac", "#6264b8", 0.2, "#4250a0", "#1a2658"],
  [-5, "#16286c", "#2a4398", "#5a6ab8", "#c4769e", "#d88aa6", 0.45, "#a080bc", "#2c346a"],
  [-2, "#1a3680", "#3a5cb0", "#9a8cc8", "#ff9a86", "#ffac90", 0.7, "#f8a6b4", "#464f90"],
  [1, "#1e4492", "#4676c8", "#c0a2cc", "#ffae6a", "#ffbe7c", 0.9, "#ffc2a2", "#5a64a0"],
  [4, "#2050a8", "#4c88d4", "#c0bcdc", "#ffb08c", "#ffd090", 0.85, "#ffd8b4", "#6a74a6"],
  [11, "#1a5ac0", "#3c92e0", "#94cbee", "#ffd2c4", "#fff0d0", 0.7, "#fff2e2", "#7488b4"],
  [25, ...DAY], [55, ...NOON], [90, ...NOON],
];

function parseKeys(tab) {
  return tab.map((row) => {
    const o = { e: row[0] };
    const cols = row.slice(1);
    let ci = 0;
    for (const k of KEYS) {
      const h = cols[ci++];
      o[k] = [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
      if (k === "glow") o.glowAmt = cols[ci++];
    }
    return o;
  });
}
const PAL_E = parseKeys(EVENING), PAL_M = parseKeys(MORNING);

// Deep night by the local clock: `e` here is the hour. Each phase also carries its two stream
// colours (linear light). Between anchors the colours blend; the table wraps round midnight.
const NIGHTS = [
  [6.5, "#050a16", "#0a1424", "#121e34", "#16243a", "#000000", 0, "#202c44", "#0a101e"],
  [19.5, "#080c2a", "#10163e", "#1a2052", "#1e2456", "#000000", 0, "#2c3062", "#141838"],
  [21, "#060c24", "#0c1636", "#14224a", "#18284e", "#000000", 0, "#26345a", "#0c1430"],
  [22.5, "#160a34", "#2a1250", "#421c6a", "#4c2272", "#000000", 0, "#4e2e7a", "#1e103c"],
  [23.25, "#12082a", "#220e40", "#341656", "#3a1a5c", "#000000", 0, "#3e2864", "#180c30"],
  [24.5, "#04101a", "#06201e", "#0e3a2a", "#1c4428", "#000000", 0, "#1e3c34", "#06141a"],
  [25.5, "#030c14", "#051a18", "#0a2e22", "#163624", "#000000", 0, "#182e2a", "#040e12"],
  [26.75, "#020205", "#05060c", "#0b0d18", "#0d0f1c", "#000000", 0, "#1a1c28", "#06070c"],
  [28, "#020306", "#05070e", "#0b0f1c", "#0d1120", "#000000", 0, "#1a1e2c", "#06080e"],
  [29.5, "#050a16", "#0a1424", "#121e34", "#16243a", "#000000", 0, "#202c44", "#0a101e"],
];
// Kept close to each phase's own hue: the swirls should read as soft shading, not a second colour.
const NIGHT_STREAMS = [
  [[0.015, 0.04, 0.1], [0.01, 0.03, 0.07]],
  [[0.04, 0.03, 0.13], [0.02, 0.03, 0.09]],
  [[0.015, 0.04, 0.12], [0.01, 0.03, 0.08]],
  [[0.12, 0.03, 0.24], [0.06, 0.02, 0.15]],
  [[0.09, 0.02, 0.18], [0.05, 0.01, 0.11]],
  [[0.008, 0.12, 0.07], [0.005, 0.03, 0.06]],
  [[0.006, 0.08, 0.05], [0.004, 0.02, 0.045]],
  [[0.03, 0.03, 0.07], [0.01, 0.02, 0.05]],
  [[0.03, 0.04, 0.08], [0.01, 0.02, 0.05]],
  [[0.015, 0.04, 0.1], [0.01, 0.03, 0.07]],
];
const PAL_N = parseKeys(NIGHTS);
PAL_N.forEach((row, i) => (row.streams = NIGHT_STREAMS[i]));

// The night palette (sRGB rows, like parseKeys gives) and stream colours for a local hour.
function nightAt(hour) {
  let h = ((hour % 24) + 24) % 24;
  if (h < PAL_N[0].e) h += 24;
  let i = 1;
  while (i < PAL_N.length - 1 && h > PAL_N[i].e) i++;
  const a = PAL_N[i - 1], b = PAL_N[i];
  const t = smooth(a.e, b.e, h);
  const row = { e: -20, glowAmt: 0 };
  for (const k of KEYS) row[k] = mix3(a[k], b[k], t);
  const streams = [mix3(a.streams[0], b.streams[0], t), mix3(a.streams[1], b.streams[1], t)];
  return { row, streams };
}

// Interpolates in sRGB (perceptually even), returns linear-light colours. `night` stands in for
// the table's deep-night rows.
function palette(tab, e, night) {
  let i = 1;
  while (i < tab.length - 1 && e > tab[i].e) i++;
  let a = tab[i - 1], b = tab[i];
  if (night && a.e <= -20) a = night;
  if (night && b.e <= -20) b = night;
  let t = clamp01((e - a.e) / (b.e - a.e));
  t = t * t * (3 - 2 * t);
  const out = { glowAmt: mix(a.glowAmt, b.glowAmt, t) };
  for (const k of KEYS) out[k] = mix3(a[k], b[k], t).map(toLin);
  return out;
}

// ---------- weather ----------
// tint: the hue the whole sky leans to (luminance kept), with its strength by day and by night.

const WX = {
  clear:  { cover: 0.0,  desat: 0,    bright: 1.0,  dark: 0.0,  fog: 0,   soft: 0.07, glow: 0,   tint: null },
  partly: { cover: 0.44, desat: 0.0,  bright: 1.0,  dark: 0.05, fog: 0,   soft: 0.14, glow: 0.3, tint: null },
  cloudy: { cover: 0.82, desat: 0.3,  bright: 1.0,  dark: 0.15, fog: 0,   soft: 0.13, glow: 0.8, tint: ["#5c7cc8", 0.45, 0.4] },
  fog:    { cover: 0.25, desat: 0.3,  bright: 1.15, dark: 0.0,  fog: 1,   soft: 0.2,  glow: 1.0, tint: ["#f4cca8", 0.7, 0.6, "#9a78d0"] },
  rain:   { cover: 0.94, desat: 0.25, bright: 1.05, dark: 0.3,  fog: 0.2, soft: 0.14, glow: 0.9, tint: ["#2a90c0", 0.6, 0.45] },
  storm:  { cover: 0.99, desat: 0.15, bright: 0.75, dark: 0.75, fog: 0.1, soft: 0.12, glow: 0.7, tint: ["#5a50d8", 0.55, 0.55, "#7040e0"] },
  snow:   { cover: 0.9,  desat: 0.25, bright: 1.1,  dark: 0.05, fog: 0.3, soft: 0.18, glow: 1.3, tint: ["#7ab4ff", 0.55, 0.45] },
};

export const WEATHERS = { clear: {}, partly: {}, cloudy: {}, fog: {}, rain: {}, storm: {}, snow: {} };

// ---------- stars ----------

const STAR_N = 420;
const STARS = (() => {
  const r = mulberry32(0x51a7);
  const s = new Float32Array(STAR_N * 6);
  for (let i = 0; i < STAR_N; i++) {
    let u = r(), v = r() * 0.6;
    // A share of the stars crowd into the Milky Way band.
    if (i % 3 === 0) {
      const t = r();
      u = 0.02 + t * 0.6 + (r() - 0.5) * 0.08;
      v = -0.05 + t * 0.6 + (r() - 0.5) * 0.1;
    }
    const m = Math.pow(r(), 7);
    const k = r();
    s[i * 6] = u; s[i * 6 + 1] = v;
    s[i * 6 + 2] = 0.05 + 0.95 * m;
    let c;
    if (k < 0.3) c = [0.78, 0.87, 1.0];
    else if (k < 0.75) c = [0.95, 0.96, 1.0];
    else if (k < 0.93) c = [1.0, 0.93, 0.8];
    else c = [1.0, 0.8, 0.62];
    s[i * 6 + 3] = c[0]; s[i * 6 + 4] = c[1]; s[i * 6 + 5] = c[2];
  }
  return s;
})();

// In-place separable box blur (radius r) with clamped edges; repeated runs approximate a Gaussian.
function boxBlur(a, w, h, r, tmp) {
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    for (let k = -r; k <= r; k++) s += a[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s / n;
      s += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      a[y * w + x] = s / n;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
}

const SRGB = (() => {
  const t = new Float32Array(4097);
  for (let i = 0; i <= 4096; i++) {
    const x = i / 4096;
    t[i] = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  }
  return t;
})();
const toSrgb = (x) => SRGB[(clamp01(x) * 4096 + 0.5) | 0];

// A lightning bolt: a jagged path from the top of the picture down through the sky, with a branch.
// Two channels per pixel: a thin bright core and a wide soft glow. It stays right of the search
// field's text and moves with the half-hourly seed. k = pixels per point.
function boltField(w, h, seed, k) {
  const core = new Float32Array(w * h);
  // The glow is wide and soft: drawn on a grid a quarter the size, read back smoothly. Full size,
  // it takes long enough that Herdr's script engine stops the paint.
  const G = 4, gw = Math.ceil(w / G) + 2, gh = Math.ceil(h / G) + 2;
  const glowGrid = new Float32Array(gw * gh);
  const rand = mulberry32(seed * 7 + 911);
  // Midpoint displacement: each pass splits every segment and nudges the new point sideways.
  const path = (x0, y0, x1, y1, rough, depth) => {
    let pts = [[x0, y0], [x1, y1]];
    for (let d = 0; d < depth; d++) {
      const next = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const len = Math.hypot(bx - ax, by - ay);
        next.push([(ax + bx) / 2 + (rand() - 0.5) * len * rough, (ay + by) / 2 + (rand() - 0.5) * len * rough * 0.25], [bx, by]);
      }
      pts = next;
    }
    return pts;
  };
  const stroke = (pts, coreAmp, glowAmp) => {
    const cr = 1.3 * k, gr = (15 * k) / G;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const len = Math.hypot(bx - ax, by - ay), fade = 1 - 0.55 * (i / pts.length);
      for (let n = 0, s = 0; s <= len; n++, s += 0.6) {
        const x = ax + (bx - ax) * s / len, y = ay + (by - ay) * s / len;
        dab(core, w, h, x, y, cr, coreAmp * fade * 0.6 / (cr * 1.4));
        if (n % 6 === 0) dab(glowGrid, gw, gh, x / G, y / G, gr, glowAmp * fade * (3.6 / G) / (gr * 1.4));
      }
    }
  };
  const x0 = (175 + rand() * 80) * k, x1 = x0 + (rand() - 0.6) * 80 * k;
  const main = path(x0, -4 * k, x1, (150 + rand() * 30) * k, 0.5, 7);
  stroke(main, 0.42, 0.13);
  const at = main[Math.floor(main.length * (0.3 + rand() * 0.25))];
  const side = rand() < 0.5 ? -1 : 1;
  stroke(path(at[0], at[1], at[0] + side * (40 + rand() * 40) * k, at[1] + (50 + rand() * 30) * k, 0.55, 6), 0.24, 0.07);
  const glow = (x, y) => {
    const fx = x / G, fy = y / G, x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, o = y0 * gw + x0;
    return (glowGrid[o] * (1 - tx) + glowGrid[o + 1] * tx) * (1 - ty) + (glowGrid[o + gw] * (1 - tx) + glowGrid[o + gw + 1] * tx) * ty;
  };
  return { core, glow };
}

// Short, faint, slanted rain streaks, brighter at their lower end. k = pixels per point.
function streakField(w, h, seed, k, density) {
  const f = new Float32Array(w * h);
  const rand = mulberry32(seed + 303);
  const n = Math.round(((w * h) / 540 / k / k) * density);
  const D = 1.7;
  for (let i = 0; i < n; i++) {
    const x0 = rand() * w, y0 = rand() * h * 0.8;
    const near = rand() ** 2;
    const len = (7 + near * 16) * k * D;
    const amp = (0.035 + near * 0.06) * 0.65 * (1 - y0 / h);
    const rad = (0.45 * k + near * 0.3) * D;
    for (let s = 0; s <= len; s += 0.7) dab(f, w, h, x0 - s * 0.22, y0 + s, rad, amp * (s / len) * 0.7);
  }
  return f;
}

function dab(f, w, h, cx, cy, rad, amp) {
  const R = Math.ceil(rad * 1.8);
  const inv = 1.6 / (rad * rad);
  const y1 = Math.min(h - 1, Math.ceil(cy + R)), x1 = Math.min(w - 1, Math.ceil(cx + R));
  for (let y = Math.max(0, Math.floor(cy - R)); y <= y1; y++) {
    const dy = y - cy;
    for (let x = Math.max(0, Math.floor(cx - R)); x <= x1; x++) {
      const dx = x - cx;
      f[y * w + x] += amp * Math.exp(-(dx * dx + dy * dy) * inv);
    }
  }
}

// ---------- paint ----------

export async function paint(state, width, height, opts = {}) {
  const W = width | 0, H = height | 0;
  const pause = opts.pause;
  const elev = Math.max(-90, Math.min(90, +state.elev || 0));
  const evening = !!state.evening;
  const wname = WX[state.weather] ? state.weather : "clear";
  const wx = WX[wname];
  const seed = state.seed | 0;
  const light = !!state.light;
  const rnd = mulberry32((seed * 2654435761) ^ 0x5bd1e995);

  // Geometry in points: the picture is PT_H tall (the sky sits in its top 210pt, the rest is a long
  // fade), the sidebar's 278pt on the left carries it.
  const K = H / PT_H;
  const horY = 108;
  const DPP = 0.4; // degrees of sky per point
  const XC = 140;
  const altAt = (yp) => (horY - yp) * DPP;
  const azAt = (xp) => (xp - XC) * DPP;

  const sunX = (evening ? 150 : 205) + (rnd() - 0.5) * 24;
  const sunAz = azAt(sunX);
  const se = Math.sin(elev * DEG), ce = Math.cos(elev * DEG);

  const night = smooth(-6, -14, elev);
  const twi = smooth(12, 0, elev) * (1 - smooth(-6, -12, elev));
  const moonX = 206 + (rnd() - 0.5) * 30;
  const moonAlt = 34 + (rnd() - 0.5) * 6;
  const moonAz = azAt(moonX);
  const sm = Math.sin(moonAlt * DEG), cm = Math.cos(moonAlt * DEG);
  const moonOn = night;

  // Palette for this moment, then weather grading.
  const NP = nightAt(Number.isFinite(+state.hour) ? +state.hour : 21);
  const P = palette(evening ? PAL_E : PAL_M, elev, NP.row);
  const ds = wx.desat, br = wx.bright;
  for (const k of ["zen", "mid", "hor", "horSun"]) P[k] = scale3(desat(P[k], ds), br);
  P.lit = scale3(desat(P.lit, ds * 0.8), br);
  P.shade = scale3(desat(P.shade, ds * 0.6), br * (1 - 0.3 * wx.dark));
  if (wx.tint) {
    const tc = mix3(hexLin(wx.tint[0]), hexLin(wx.tint[3] || wx.tint[0]), night);
    const tl = lum(tc);
    const ta = mix(wx.tint[1], wx.tint[2], night);
    for (const k of ["zen", "mid", "hor", "horSun", "shade", "lit"]) {
      const y = lum(P[k]);
      const amt = k === "horSun" || k === "lit" ? ta * (1 - 0.6 * twi) : ta;
      P[k] = mix3(P[k], [tc[0] / tl * y, tc[1] / tl * y, tc[2] / tl * y], amt);
    }
  }
  // Sunsets a little calmer: some colour taken out while the evening light is low.
  const calm = evening ? 0.22 * twi : 0;
  if (calm) for (const k of ["zen", "mid", "hor", "horSun", "lit", "glow"]) P[k] = scale3(desat(P[k], calm), 1 - calm * 0.35);
  const glowAmt = P.glowAmt * (1 - 0.35 * Math.min(1, wx.cover)) * (wname === "fog" ? 0.6 : 1);
  const sideSharp = 2.5 + 3 * twi;
  // A high sun's broad scattering lobe would bleach the whole sky; keep it for low light.
  const broadK = 0.45 * (1 - 0.75 * smooth(12, 40, elev));

  const S = 2;
  const lw = Math.ceil(W / S) + 2, lh = Math.ceil(H / S) + 2;
  const n = lw * lh;
  const Dn = new Float32Array(n);
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  const CA = new Float32Array(n);

  const ox = seed * 0.137 + rnd() * 40, oy = rnd() * 40;
  const cover = wx.cover;
  const thr = 0.66 - cover * 0.36;
  const overcast = cover > 0.75;
  const cscale = overcast ? 1.3 : 1.15;
  const beerK = overcast ? 2.0 : 4.5;

  // Pass 1: cloud density on a perspective cloud plane.
  if (cover > 0) {
    for (let j = 0; j < lh; j++) {
      const alt = altAt((j * S) / K);
      const ac = alt < 3 ? 3 : alt;
      const dist = 1 / (Math.sin(ac * DEG) + 0.08);
      const oct = alt > 20 ? 4 : 3;
      for (let i = 0; i < lw; i++) {
        const az = azAt((i * S) / K) * DEG;
        const px = az * dist * cscale + ox, pz = dist * cscale + oy;
        const qx = fbm(px * 0.4, pz * 0.4, 2), qy = fbm(px * 0.4 + 5.2, pz * 0.4 + 1.3, 2);
        Dn[j * lw + i] = fbm(px + 0.9 * qx, pz * 1.2 + 0.9 * qy, oct);
      }
      if (pause && j % 12 === 11) await pause();
    }
  }

  const sunKey = night < 0.5;
  const keyX = (sunKey ? sunX : moonX) * K;
  const keyY = (horY - (sunKey ? Math.max(elev, -4) : moonAlt) / DPP) * K;
  const lStrength = wname === "storm" ? (seed % 3 === 0 ? 1.0 : 0.5) : 0;
  const lx = 70 + rnd() * 140, ly = horY - (10 + rnd() * 14) / DPP;
  const cityGlow = night * (wx.glow || 0);
  const mwOn = (wname === "clear" ? 1 : wname === "partly" ? 0.4 : 0) * night;
  // A sun sitting on the horizon reads as a hard dome; let the glow carry it until it clears.
  const sunVis = smooth(4, 16, elev);
  const sunUp = smooth(-3, 0.5, elev);
  const moonC = [0.78, 0.84, 1.0];
  const fogLevel = wx.fog;
  const discK = 1.3 * (1 - 0.5 * twi * smooth(2, -1, elev)) * (1 - 0.95 * smooth(0.5, 0.85, cover));

  // Twist strength (in points) and frequency; the offsets move with the half-hourly seed.
  const TW = { a1: 150, f1: 1.25, a2: 60, f2: 2.7 };
  const tox = 13.7 + seed * 0.31 + rnd() * 20, toy = 7.1 + rnd() * 20;
  // Two stream colours, in linear light: cyan and indigo by day, the horizon's fire and plum in
  // twilight, the night phase's pair after dark. Weather greys them like the rest of the sky.
  const day = (1 - twi) * (1 - night);
  const streamC = (d, t, n) => scale3(desat(mix3(mix3(d, t, twi / Math.max(1e-6, twi + day) || 0), n, night), Math.min(1, ds + calm)), br * (1 - calm * 0.35));
  const STREAM = {
    c1: streamC([0.03, 0.42, 0.85], P.horSun, NP.streams[0]),
    c2: streamC([0.1, 0.06, 0.6], [0.42, 0.03, 0.32], NP.streams[1]),
    amt: 0.5 * (1 - 0.55 * Math.min(1, cover)) * (1 - 0.3 * night),
    rib: 0.3 * (1 - 0.6 * Math.min(1, cover)) * (1 - 0.5 * night),
  };

  // Pass 2: shade sky, glow, clouds and atmosphere in linear light.
  for (let j = 0; j < lh; j++) {
    const yp = (j * S) / K;
    // Less twist low down, where the picture fades out and the land would swirl up into the sky.
    const twist = 1 - 0.6 * smooth(90, 170, yp);
    for (let i = 0; i < lw; i++) {
      const k = j * lw + i;
      const x = i * S, y = j * S;
      // The twist: a two-level domain warp bends the sky's bands and glows into ribbons. The
      // clouds, stars and rain keep their own places.
      const u0 = x / K / 210, v0 = yp / 210;
      const q1x = fbm(u0 * TW.f1 + tox, v0 * TW.f1 + toy, 2) - 0.5;
      const q1y = fbm(u0 * TW.f1 + tox + 4.7, v0 * TW.f1 + toy + 2.3, 2) - 0.5;
      const q2 = fbm((u0 + q1x * 0.6) * TW.f2 + tox + 9.1, (v0 + q1y * 0.6) * TW.f2 + toy + 1.7, 2) - 0.5;
      const xp = x / K + (q1x * TW.a1 + q2 * TW.a2 * 0.6) * twist;
      const ywp = yp + (q1y * TW.a1 + q2 * TW.a2) * twist;
      const alt = altAt(ywp);
      const altP = alt > 0 ? alt : 0;
      const sa = Math.sin(alt * DEG), ca = Math.cos(alt * DEG);
      const tv = Math.exp(-altP / 13);
      const az = azAt(xp);
      const cosAz = Math.cos((az - sunAz) * DEG);
      const cosS = sa * se + ca * ce * cosAz;

      // Sky gradient: zenith -> mid -> horizon, warmer on the sun's side.
      const side = Math.pow(0.5 + 0.5 * cosAz, sideSharp);
      const hz0 = P.hor, hz1 = P.horSun;
      const hr = mix(hz0[0], hz1[0], side), hgc = mix(hz0[1], hz1[1], side), hb = mix(hz0[2], hz1[2], side);
      const ms = side * 0.35 * twi;
      const mr = mix(P.mid[0], hz1[0], ms), mg = mix(P.mid[1], hz1[1], ms), mb = mix(P.mid[2], hz1[2], ms);
      let r, g, b;
      if (tv < 0.5) {
        const t = tv * 2;
        r = mix(P.zen[0], mr, t); g = mix(P.zen[1], mg, t); b = mix(P.zen[2], mb, t);
      } else {
        const t = (tv - 0.5) * 2;
        r = mix(mr, hr, t); g = mix(mg, hgc, t); b = mix(mb, hb, t);
      }

      // Colour streams: a warped field that swirls a second hue through the sky, with a soft bright
      // ribbon along its edge.
      {
        // Sheared, so the streams run diagonally like ribbons rather than sitting as blobs.
        const su = u0 + q1x * 1.8, sv = v0 + q1y * 1.8;
        const f = fbm((su * 0.9 + sv * 0.55) * 2.5 + tox * 0.5, (sv * 1.3 - su * 0.35) * 2.9 + toy * 0.5, 2);
        const f2 = fbm((su * 0.7 - sv * 0.6) * 1.7 + toy, (sv * 1.1 + su * 0.5) * 2 + tox, 2);
        const k1 = smooth(0.34, 0.74, f) * STREAM.amt * twist;
        const k2 = smooth(0.38, 0.8, f2) * STREAM.amt * 0.7 * twist;
        r = mix(r, STREAM.c1[0], k1); g = mix(g, STREAM.c1[1], k1); b = mix(b, STREAM.c1[2], k1);
        r = mix(r, STREAM.c2[0], k2); g = mix(g, STREAM.c2[1], k2); b = mix(b, STREAM.c2[2], k2);
        // Glossy ridges along the folds.
        const e = (f - 0.55) / 0.045;
        const rib = Math.exp(-e * e) * STREAM.rib * twist;
        r += STREAM.c1[0] * rib * 0.7 + 0.015 * rib;
        g += STREAM.c1[1] * rib * 0.7 + 0.015 * rib;
        b += STREAM.c1[2] * rib * 0.7 + 0.015 * rib;
      }

      // Forward-scattering glow around the sun (tight aureole + broad Mie lobe).
      const glow = glowAmt * (hg(cosS, 0.8) * 0.08 + hg(cosS, 0.45) * broadK) * (0.35 + 0.65 * smooth(-2, 1, alt));
      r += P.glow[0] * glow; g += P.glow[1] * glow; b += P.glow[2] * glow;

      let disc = 0;
      if (sunVis > 0) {
        const th = Math.acos(Math.max(-1, Math.min(1, cosS))) / DEG;
        disc = (Math.exp(-(th * th) / 16) * 0.7 + Math.exp(-(th * th) / 70) * 0.25) * discK * sunVis * smooth(-3.5, 1.5, alt);
      }

      // Night: Milky Way and moon.
      if (mwOn > 0 && alt > 0) {
        const u = xp / 300, v = yp / 210;
        const dl = (u - 0.05) * 0.76 - (v + 0.05) * 0.65;
        const band = Math.exp(-(dl * dl) / 0.008);
        if (band > 0.01) {
          const mt = fbm(u * 9 + 3.1, v * 9 + 7.7, 3);
          const mw = band * smooth(0.3, 0.75, mt) * 0.012 * mwOn * smooth(0, 15, alt);
          r += mw * 0.8; g += mw * 0.85; b += mw * 1.2;
        }
      }
      let moon = 0, cosM = 0;
      if (moonOn > 0) {
        cosM = sa * sm + ca * cm * Math.cos((az - moonAz) * DEG);
        const th = Math.acos(Math.max(-1, Math.min(1, cosM))) / DEG;
        const halo = (Math.exp(-(th * th) / 40) * 0.012 + Math.exp(-(th * th) / 500) * 0.008) * moonOn;
        r += moonC[0] * halo; g += moonC[1] * halo; b += moonC[2] * halo;
        moon = Math.exp(-(th * th) / 1.6) * 0.4 * moonOn;
      }

      // Below the horizon: hazy distance that darkens with depth.
      // Below the horizon the land sinks into the sky's own deep hue, never grey or brown.
      if (alt < 2) {
        const da = 2 - alt;
        const gd = Math.exp(-(da * da) / 260);
        const sk = 1 - gd;
        const dr = mix(P.zen[0], P.mid[0], 0.5) * 0.5, dg = mix(P.zen[1], P.mid[1], 0.5) * 0.5, db = mix(P.zen[2], P.mid[2], 0.5) * 0.5;
        r = mix(r, dr, sk); g = mix(g, dg, sk); b = mix(b, db, sk);
      }

      // Clouds.
      let a = 0;
      const d = Dn[k];
      if (cover > 0) {
        const soft = wx.soft * (1 + 2.5 * Math.exp(-altP / 8));
        a = smooth(thr - soft, thr + soft * 2.4, d);
        if (overcast) a = Math.max(a, (cover - 0.75) * 4 * (0.55 + 0.45 * smooth(0.3, 0.6, d)));
        a *= smooth(-1, 6, alt) * (wname === "fog" ? 0.5 : 1);
        if (a > 0.001) {
          // Beer-law self-shadowing: march a few cells toward the key light.
          let dx = keyX - x, dy = keyY - y;
          const dl = Math.sqrt(dx * dx + dy * dy) || 1;
          dx /= dl; dy /= dl;
          let od = 0;
          for (let st = 0; st < 3; st++) {
            const step = 1.5 + st * 3;
            const si = Math.min(lw - 1, Math.max(0, Math.round(i + dx * step)));
            const sj = Math.min(lh - 1, Math.max(0, Math.round(j + dy * step)));
            const dd = Dn[sj * lw + si] - thr + soft;
            if (dd > 0) od += dd;
          }
          const beer = Math.exp(-od * beerK);
          const thick = smooth(thr, thr + 0.3, d);
          const cosK = sunKey ? cosS : cosM;
          const fwd = Math.pow(0.5 + 0.5 * cosK, 4);
          const lowWarm = tv * 0.6 * twi;
          const lr = mix(P.lit[0], P.horSun[0], lowWarm), lg = mix(P.lit[1], P.horSun[1], lowWarm), lb = mix(P.lit[2], P.horSun[2], lowWarm);
          let cr, cg, cb;
          if (overcast) {
            // Thin patches of the deck glow with transmitted light; direct light slips in low on the sun's side.
            const thin = Math.pow(1 - smooth(0.4, 0.64, d), 1.3) * (1 - 0.4 * wx.dark);
            const gap = Math.pow(tv, 1.6) * (0.25 + 0.75 * side) * (1 - 0.4 * wx.dark);
            const tw = 0.35 + 0.35 * (1 - twi);
            const dr = mix(P.shade[0] * 1.6, P.lit[0], tw), dg = mix(P.shade[1] * 1.6, P.lit[1], tw), db = mix(P.shade[2] * 1.6, P.lit[2], tw);
            const lt = clamp01(0.12 + 0.9 * thin * (0.6 + 0.4 * fwd));
            cr = mix(P.shade[0], dr, lt); cg = mix(P.shade[1], dg, lt); cb = mix(P.shade[2], db, lt);
            const gl = clamp01(gap * (0.4 + 0.6 * beer)) * 0.85;
            cr = mix(cr, lr, gl); cg = mix(cg, lg, gl); cb = mix(cb, lb, gl);
          } else {
            const lt = clamp01((0.35 + 0.65 * beer) * (0.55 + 0.6 * fwd)) * (1 - wx.dark * 0.5 * thick);
            cr = mix(P.shade[0], lr, lt); cg = mix(P.shade[1], lg, lt); cb = mix(P.shade[2], lb, lt);
          }
          const sil = a * (1 - thick) * fwd * (overcast ? 0.12 : 0.8) * glowAmt;
          cr += P.glow[0] * sil; cg += P.glow[1] * sil; cb += P.glow[2] * sil;
          const cgk = cityGlow * 0.05 * Math.exp(-altP / 16) * (0.5 + 0.5 * thick);
          cr += cgk * 1.0; cg += cgk * 0.5; cb += cgk * 0.3;
          if (wname === "snow") { cr += cityGlow * 0.02; cg += cityGlow * 0.014; cb += cityGlow * 0.02; }
          if (moonOn > 0) {
            const mh = moonOn * Math.exp(-(1 - cosM) * 60) * 0.06 * (1 - thick * 0.6);
            cr += moonC[0] * mh; cg += moonC[1] * mh; cb += moonC[2] * mh;
          }
          r = mix(r, cr, a); g = mix(g, cg, a); b = mix(b, cb, a);
          const tt = 1 - a * (0.8 + 0.2 * thick);
          disc *= tt * tt;
          moon *= tt * tt;
        }
      }
      CA[k] = a;
      // Storm decks hang in heavy, dark lumps with brighter rifts between them.
      if (wname === "storm") {
        const lump = mix(0.85, Math.min(1.25, Math.max(0.45, 0.85 - 1.6 * (d - 0.5))), smooth(0, 6, alt));
        r *= lump; g *= lump; b *= lump;
      }

      // Overcast / fog: the hidden sun's diffuse bloom.
      const veil = Math.max(overcast ? 1 : 0, fogLevel);
      if (veil > 0 && sunUp > 0) {
        const bloom = hg(cosS, 0.4) * 0.2 * veil * P.glowAmt * (1 - 0.6 * wx.dark) * sunUp;
        r += P.glow[0] * bloom; g += P.glow[1] * bloom; b += P.glow[2] * bloom;
      }

      // Fog: a milky veil in drifting banks, densest near the horizon.
      if (fogLevel > 0) {
        const bank = wname === "fog" ? 0.8 + 0.9 * (d - 0.5) * smooth(0, 6, alt) : 1;
        const fa = clamp01(fogLevel * (0.5 + 0.45 * tv) * (wname === "fog" ? 1 : 0.6) * bank);
        const fr = mix(P.hor[0], P.lit[0], 0.3) * 0.95 + cityGlow * 0.01;
        const fg = mix(P.hor[1], P.lit[1], 0.3) * 0.95 + cityGlow * 0.006;
        const fb = mix(P.hor[2], P.lit[2], 0.3) * 0.95 + cityGlow * 0.004;
        r = mix(r, fr, fa); g = mix(g, fg, fa); b = mix(b, fb, fa);
        disc *= wname === "fog" ? 0.55 : 1;
        moon *= wname === "fog" ? 0.2 : 0.6;
      }

      if (disc > 0) {
        const wm = 0.55 * smooth(3, 20, elev);
        const wr = mix(P.glow[0], 1, wm), wg = mix(P.glow[1] * 0.85, 1, wm), wb = mix(P.glow[2] * 0.6, 1, wm);
        r += wr * disc; g += wg * disc; b += wb * disc;
      }
      if (moon > 0) {
        r += moonC[0] * moon; g += moonC[1] * moon; b += moonC[2] * moon;
      }

      // Lightning lighting the inside of the storm clouds.
      if (lStrength > 0) {
        const ddx = (xp - lx) / 210, ddy = (yp - ly) / 210;
        const r2 = ddx * ddx * 0.7 + ddy * ddy;
        const fl = Math.exp(-r2 / 0.015) * 0.8 + Math.exp(-r2 / 0.08) * 0.35;
        const lf = fl * lStrength * (0.3 + 1.2 * smooth(0.35, 0.7, d)) * 0.14 * smooth(-2, 8, alt);
        r += lf * 0.75; g += lf * 0.72; b += lf * 1.0;
      }

      R[k] = r; G[k] = g; B[k] = b;
    }
    if (pause && j % 12 === 11) await pause();
  }

  // A soft blur over the whole light field.
  {
    const tb = new Float32Array(n);
    for (const arr of [R, G, B]) {
      boxBlur(arr, lw, lh, 2, tb);
      boxBlur(arr, lw, lh, 3, tb);
    }
    boxBlur(CA, lw, lh, 2, tb);
  }
  if (pause) await pause();

  // Display transform: shoulder, sRGB, saturation, position-dependent legibility caps.
  const vivid = 1 + 0.55 * (1 - 0.6 * wx.desat) * (0.7 + 0.3 * twi);
  const exposure = light ? 1.0 : 1.12 + 0.3 * night * Math.min(1, cover + 0.3);
  const warmFix = 1 - night;
  for (let j = 0; j < lh; j++) {
    const yp = (j * S) / K;
    // Luma ceiling: brightest in the crown, lowest behind the search field and "Spaces".
    const dip = (yp - 94) / 20;
    const lumaCap = light ? 1 : 0.74 - 0.22 * smooth(14, 62, yp) - 0.16 * Math.exp(-dip * dip) + 0.12 * smooth(104, 140, yp);
    const lumaKnee = lumaCap * 0.5;
    const fade = 1 - 0.3 * smooth(40, 200, yp);
    for (let i = 0; i < lw; i++) {
      const k = j * lw + i;
      const xp = (i * S) / K;
      let r = R[k] * exposure, g = G[k] * exposure, b = B[k] * exposure;
      const m0 = Math.max(r, g, b);
      if (m0 > 0.5) {
        const s = (0.5 + 0.5 * (1 - Math.exp(-(m0 - 0.5) / 0.5))) / m0;
        r *= s; g *= s; b *= s;
      }
      r = toSrgb(r); g = toSrgb(g); b = toSrgb(b);
      {
        const y0 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = y0 + (r - y0) * vivid; g = y0 + (g - y0) * vivid; b = y0 + (b - y0) * vivid;
        if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0;
      }
      // Dim yellows read as olive and dim oranges as brown on a dark UI; lean them toward gold and ember red.
      // Off at night: it flips the night's yellow-greens to brown, with a hard edge where r crosses b.
      if (r > b && warmFix > 0) {
        const g0 = g, b0 = b;
        const gmax = 0.74 * r + 0.26 * b;
        if (g > gmax) g = gmax + (g - gmax) * 0.2;
        if (g > b) {
          const ly = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const dim = 1 - smooth(0.15, 0.6, ly);
          g = b + (g - b) * (1 - 0.6 * dim);
          b += (g - b) * 0.4 * dim;
        }
        g = mix(g0, g, warmFix); b = mix(b0, b, warmFix);
      }
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (luma > lumaKnee) {
        const ln = lumaKnee + (lumaCap - lumaKnee) * (1 - Math.exp(-(luma - lumaKnee) / (lumaCap - lumaKnee)));
        const s = ln / luma;
        // Darkened colour gets extra chroma so it stays rich instead of going grey or brown.
        const cb = 1 + 1.2 * (1 - s);
        r = ln + (r * s - ln) * cb; g = ln + (g * s - ln) * cb; b = ln + (b * s - ln) * cb;
        if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0;
      }
      const mx = Math.max(r, g, b);
      if (mx > 0.85) {
        const s = (0.85 + 0.15 * (1 - Math.exp(-(mx - 0.85) / 0.15))) / mx;
        r *= s; g *= s; b *= s;
      }
      // Keep the window-button corner calm.
      const gx = (xp - 40) / 70, gy = (yp - 19) / 26;
      const f = fade * (1 - 0.14 * Math.exp(-(gx * gx + gy * gy)));
      R[k] = r * f; G[k] = g * f; B[k] = b * f;
    }
  }

  // Full-resolution overlay: stars and snowflakes (screen-blended later).
  const needOV = night > 0.01 || wname === "snow";
  const OV = needOV ? new Float32Array(W * H * 3) : null;
  const splat = (px, py, rad, cr, cg, cb) => {
    const ext = Math.ceil(rad * 2.6);
    const x0 = Math.max(0, Math.floor(px - ext)), x1 = Math.min(W - 1, Math.ceil(px + ext));
    const y0 = Math.max(0, Math.floor(py - ext)), y1 = Math.min(H - 1, Math.ceil(py + ext));
    const inv = 1 / (2 * rad * rad);
    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy - py;
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - px;
        const w = Math.exp(-(dx * dx + dy * dy) * inv);
        if (w < 0.004) continue;
        const o = (yy * W + xx) * 3;
        OV[o] += cr * w; OV[o + 1] += cg * w; OV[o + 2] += cb * w;
      }
    }
  };
  const caAt = (px, py) => {
    const i = Math.min(lw - 1, Math.max(0, Math.round(px / S))), j = Math.min(lh - 1, Math.max(0, Math.round(py / S)));
    return CA[j * lw + i];
  };

  const starVis = night * (wname === "fog" ? 0 : 1) * (1 - 0.7 * smooth(0.5, 1, cover));
  if (starVis > 0.01) {
    const mxp = moonX * K, myp = (horY - moonAlt / DPP) * K;
    for (let s = 0; s < STAR_N; s++) {
      const px = STARS[s * 6] * W, py = STARS[s * 6 + 1] * H;
      const alt = altAt(py / K);
      if (alt < 1) continue;
      const mx = px - mxp, my = py - myp;
      const nearMoon = smooth(10 * K, 50 * K, Math.sqrt(mx * mx + my * my));
      const vis = starVis * smooth(1, 14, alt) * nearMoon * Math.pow(1 - caAt(px, py), 3);
      if (vis < 0.01) continue;
      const m = STARS[s * 6 + 2] * vis;
      const cr = STARS[s * 6 + 3], cg = STARS[s * 6 + 4], cb = STARS[s * 6 + 5];
      const core = 0.6 * Math.min(1, m * 1.6 + 0.2) * Math.min(1, m * 3 + 0.3);
      splat(px, py, 0.42 * K, cr * core, cg * core, cb * core);
      if (m > 0.35) splat(px, py, 1.8 * K, cr * 0.05 * m, cg * 0.05 * m, cb * 0.06 * m);
    }
  }

  const fx = mulberry32(seed * 7919 + 13);
  if (wname === "snow") {
    const lumS = night > 0.5 ? 0.22 : 0.28;
    const cnt = Math.round(150 * (W * H) / (417 * 450));
    for (let s = 0; s < cnt; s++) {
      const px = fx() * W, py = fx() * H * 0.8;
      const depth = Math.pow(fx(), 1.6);
      // Near flakes are big, soft and faint (out of focus); far ones small and crisp.
      const rad = (0.5 + depth * 2.2) * K;
      const a = lumS * (0.9 - 0.55 * depth) * (0.6 + 0.4 * fx()) * (1 - 0.6 * py / H);
      splat(px, py, rad, a, a, a * 1.03);
    }
  }

  const streaks = wname === "rain" || wname === "storm"
    ? streakField(W, H, seed, K, wname === "storm" ? 1.25 : 1)
    : null;
  const rainK = night > 0.5 ? 0.9 : 1.1;
  const bolt = wname === "storm" ? boltField(W, H, seed, K) : null;

  if (pause) await pause();

  // Final: bilinear upsample, overlay, rain, grain, dither, alpha fade.
  const buf = new ArrayBuffer(W * H * 4);
  const out = new Uint8ClampedArray(buf);
  let hs = (seed * 0x9e3779b1) ^ 0x2545f491 | 1;
  const inv = 1 / S;
  for (let y = 0; y < H; y++) {
    const v = y / H;
    // Alpha: solid through the header (88pt), then a long ease to zero just above the bottom.
    const t = clamp01((v * PT_H - 88) / (PT_H - 96));
    let alpha = 1 - t * t * (3 - 2 * t);
    alpha = alpha * alpha * (0.6 + 0.4 * alpha);
    if (light) alpha *= 0.85;
    const fy = y * inv, j0 = fy | 0, ty = fy - j0;
    const row0 = j0 * lw, row1 = row0 + lw;
    for (let x = 0; x < W; x++) {
      const fxp = x * inv, i0 = fxp | 0, tx = fxp - i0;
      const a00 = row0 + i0, a10 = a00 + 1, a01 = row1 + i0, a11 = a01 + 1;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      let r = R[a00] * w00 + R[a10] * w10 + R[a01] * w01 + R[a11] * w11;
      let g = G[a00] * w00 + G[a10] * w10 + G[a01] * w01 + G[a11] * w11;
      let b = B[a00] * w00 + B[a10] * w10 + B[a01] * w01 + B[a11] * w11;
      if (OV) {
        const o3 = (y * W + x) * 3;
        const orr = OV[o3], og = OV[o3 + 1], ob = OV[o3 + 2];
        if (orr + og + ob > 0) {
          r = 1 - (1 - r) * (1 - Math.min(1, orr));
          g = 1 - (1 - g) * (1 - Math.min(1, og));
          b = 1 - (1 - b) * (1 - Math.min(1, ob));
        }
      }
      if (streaks) {
        const s = streaks[y * W + x] * rainK;
        r += s * 0.8; g += s * 0.9; b += s;
      }
      if (bolt) {
        const core = bolt.core[y * W + x], glow = bolt.glow(x, y);
        r += core * 0.92 + glow * 0.62; g += core * 0.9 + glow * 0.55; b += core + glow;
      }
      if (light) {
        // Keep the hue, set the brightness: the dark picture's chroma, scaled by how dim it was, over a pastel base.
        const yy = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let dr = r - yy, dg = g - yy, db = b - yy;
        const k = LIGHT_CHROMA / Math.max(0.1, yy);
        dr *= k; dg *= k; db *= k;
        const mag = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));
        if (mag > LIGHT_CHROMA_MAX) { const s = LIGHT_CHROMA_MAX / mag; dr *= s; dg *= s; db *= s; }
        const base = LIGHT_BASE + LIGHT_RANGE * Math.min(1, yy / 0.45);
        r = clamp01(base + dr); g = clamp01(base + dg); b = clamp01(base + db);
      }
      // Two 32-bit draws give eight bytes: grain plus triangular dither on colour and alpha.
      hs ^= hs << 13; hs ^= hs >>> 17; hs ^= hs << 5;
      const h1 = hs;
      hs ^= hs << 13; hs ^= hs >>> 17; hs ^= hs << 5;
      const h2 = hs;
      const grain = (((h1 >>> 24) & 255) - 127.5) * 0.0000392 * 255;
      const o = (y * W + x) * 4;
      out[o] = r * 255 + grain + (((h1 >>> 16) & 255) - ((h1 >>> 8) & 255)) * 0.0039;
      out[o + 1] = g * 255 + grain + ((h1 & 255) - ((h2 >>> 24) & 255)) * 0.0039;
      out[o + 2] = b * 255 + grain + (((h2 >>> 16) & 255) - ((h2 >>> 8) & 255)) * 0.0039;
      out[o + 3] = alpha <= 0 ? 0 : alpha * 255 + ((h2 & 255) - ((h1 >>> 4) & 255)) * 0.0039;
    }
    if (pause && y % 24 === 23) await pause();
  }
  return new Uint8Array(buf);
}
