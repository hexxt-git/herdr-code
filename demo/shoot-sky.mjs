// Screenshots the demo window's sidebar in every sky state.
// node demo/shoot-sky.mjs <out folder> [sky.js to try]
// With a sky.js, it is copied over the demo's hexxt-sidebar/sky.js first (any module exporting
// `paint(state, width, height, opts)`). Writes <out>/NN-<weather>-<elev>.png and <out>/shots.json.
// The demo window must be open: demo/start.sh.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { inflateSync } from "node:zlib";
import { join } from "node:path";

const [out = join(import.meta.dirname, "..", "screenshots", "sky"), skyFile] = process.argv.slice(2);
const app = join(process.env.HERDR_DEMO_HOME ?? join(homedir(), ".herdr-demo"), ".config/herdr-app");
const env = { ...process.env, HERDR_APP_HOME: app };
const mod = join(app, "mods/hexxt-sidebar");
const sky = join(mod, ".sky");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const herdr = (...args) => execFileSync("herdr-app", args, { env, encoding: "utf8" });
const painted = () => { try { return JSON.parse(readFileSync(join(app, "shared.json"), "utf8"))["hexxt-sidebar.sky"]; } catch { return null; } };

// Whether a crop shows the sky: the strip above the search field, left of the sidebar button, must
// be clearly lighter than the bare chrome (#0a0a0a) on average.
function skyShows(png) {
  const buf = readFileSync(png);
  let o = 8, w = 0, h = 0;
  const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString("ascii", o + 4, o + 8);
    if (type === "IHDR") { w = buf.readUInt32BE(o + 8); h = buf.readUInt32BE(o + 12); }
    if (type === "IDAT") idat.push(buf.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4, stride = w * bpp, rows = Math.min(h, 80);
  const px = new Uint8Array(stride * rows);
  for (let y = 0; y < rows; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0, b = y ? px[dst - stride + x] : 0, c = x >= bpp && y ? px[dst - stride + x - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
      px[dst + x] = (raw[src + x] + pred) & 255;
    }
  }
  let sum = 0, n = 0;
  for (let y = 4; y < rows; y++) for (let x = 40; x < 400; x++) {
    const i = y * stride + x * bpp;
    sum += px[i] + px[i + 1] + px[i + 2]; n += 3;
  }
  return sum / n > 22;
}

// Must match TOUR in herdr-code/mods/hexxt-sidebar/skyview.js.
const WEATHERS = ["partly", "cloudy", "fog", "rain", "storm", "snow"];
const tour = [
  ...[[40, false], [8, false], [-2, false], [2, true], [-5, true], [-25, false]].map(([elev, evening]) => ({ elev, evening, weather: "clear" })),
  ...WEATHERS.flatMap(weather => [[40, false], [2, true], [-25, false]].map(([elev, evening]) => ({ elev, evening, weather }))),
];

if (skyFile) {
  rmSync(sky, { recursive: true, force: true });
  copyFileSync(skyFile, join(mod, "sky.js"));
  await sleep(4000); // the mod reloads
}
mkdirSync(out, { recursive: true });
const shots = [];
// A covered window loads no pictures, so the demo window comes to the front for each shot.
const pid = readFileSync(join(app, "../../herdr.pid"), "utf8").trim();
const raise = () => execFileSync("osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`]);
// Optional: SKY_ONLY=0,3,17 shoots just those states of the tour.
const only = process.env.SKY_ONLY?.split(",").map(Number);
// Clear whatever an earlier, interrupted run left showing.
herdr("do", "hexxt-sidebar.sky-stop");
await sleep(500);
for (const [i, s] of tour.entries()) {
  if (only && !only.includes(i)) continue;
  raise();
  herdr("do", `hexxt-sidebar.sky-go-${i}`);
  const tag = `_${s.elev}_${s.evening ? "pm" : "am"}_${s.weather}_7_`;
  const ready = () => existsSync(sky) && readdirSync(sky).some(f => f.includes(tag));
  for (let t = 0; t < 300 && !ready(); t++) await sleep(100);
  if (!ready()) { console.log(`${i}: the ${tag} scene never painted, stopping`); process.exit(1); }
  const full = join(out, "full.png");
  const file = `${String(i).padStart(2, "0")}-${s.weather}-${s.elev}${s.evening ? "pm" : "am"}.png`;
  // Until the sky shows: a picture can take a few seconds to load in the window.
  let shown = false;
  for (let tries = 0; tries < 12 && !shown; tries++) {
    await sleep(tries ? 1500 : 2500);
    raise();
    herdr("shot", full);
    // The top-left corner: 518 x 260 points at 2x, sidebar and the start of the tab bar. The offset is
    // 1, not 0: sips ignores a zero offset.
    execFileSync("sips", ["-c", "520", "1036", "--cropOffset", "1", "1", full, "--out", join(out, file)], { stdio: "ignore" });
    shown = skyShows(join(out, file));
  }
  if (!shown) console.log(`${file}: the sky never showed`);
  const p = painted();
  shots.push({ ...s, file, ms: p?.id?.includes(tag) ? p.ms : null });
  console.log(file, p?.ms ?? "");
}
rmSync(join(out, "full.png"), { force: true });
herdr("do", "hexxt-sidebar.sky-stop"); // back to the real sky
// A partial run (SKY_ONLY) replaces just its own shots in an earlier full list.
const listFile = join(out, "shots.json");
let list = shots;
if (only && existsSync(listFile)) {
  const fresh = new Map(shots.map(s => [s.file, s]));
  list = JSON.parse(readFileSync(listFile, "utf8")).map(s => fresh.get(s.file) ?? s);
  for (const s of shots) if (!list.some(e => e.file === s.file)) list.push(s);
}
writeFileSync(listFile, JSON.stringify(list, null, 2));
