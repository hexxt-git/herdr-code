// Project logos for the spaces list.
//
// Where a space's mark comes from, first match wins:
//   1. ~/.config/herdr-app/space-logos.json: { "<folder>": "<value>" }, longest
//      matching folder (the space's folder or one above it). Value: an image path
//      (absolute, ~/..., or relative to that folder) or "none" for the letter tile.
//      Anything else is an error. Keys starting with "_" are notes.
//      An entry for a folder ABOVE the space's git checkout yields to 2 and 3:
//      it only replaces the letter tile for projects without a logo.
//   2. .herdr/logo.svg|png in the space's git checkout.
//   3. The checkout's favicon, icon or logo (see score()).
//   4. The letter tile.
// The file is re-read every couple of seconds; a broken one keeps the last good
// version and writes why to space-logos.error next to it.
// Found images are copied into ~/.config/herdr-app/space-logos/ (SVG as is,
// anything else as a 64 px PNG) because image() reads from the app's home.

import { exec, appHome, home, readTextFile, writeTextFile, checking } from "herdr";

export const CONFIG = "space-logos.json";
const CACHE = "space-logos";
const EXTS = ["svg", "png", "webp", "jpg", "jpeg", "gif", "ico", "icns"];
const IMAGE = /\.(svg|png|webp|jpe?g|gif|ico|icns)$/i;
const PRUNE = ["node_modules", "dist", "build", "out", "coverage", "vendor", "Pods", "target",
  "storybook-static", "ios", "android", "__pycache__", "venv"];
const UNLIKELY = /(storybook|\/out\/|\/dist\/|unused|\/keep\/|admin|test|fixture|example|\/docs?\/|vendor|template|sample)/i;
const WIDE = /(wide|wordmark|word|text|full|banner|horizontal|social|og-)/i;
const OWN = /^(public|static|assets|resources|branding|images|img|icons|\.herdr)\//i;

const HELP = "Folder -> logo. Value: an image path (absolute, ~/..., or relative to the folder), "
  + "or \"none\" for the letter tile. The longest matching folder wins; "
  + "an entry for a folder above a repo only replaces the letter tile of repos without a logo. "
  + "Unlisted folders use .herdr/logo.svg|png in the repo, else the repo's favicon or logo.";

const CACHE_SCRIPT = `
src=$1; dir=$2
mkdir -p "$dir" || exit 1
m=$(stat -f %m "$src" 2>/dev/null || stat -c %Y "$src") || exit 1
if command -v sha1sum >/dev/null; then sum=sha1sum; else sum=shasum; fi
h=$(printf '%s:%s' "$src" "$m" | $sum | cut -c1-16)
small() {
  if command -v sips >/dev/null; then sips -s format png -Z 64 "$src" --out "$1" >/dev/null 2>&1
  else ffmpeg -v error -y -i "$src" -vf "scale=64:64:force_original_aspect_ratio=decrease" -frames:v 1 "$1"; fi
}
case "$src" in
  *.svg|*.SVG) out="$h.svg"; [ -f "$dir/$out" ] || cp "$src" "$dir/$out" || exit 1 ;;
  *) out="$h.png"; [ -f "$dir/$out" ] || small "$dir/$out" || exit 1 ;;
esac
printf '%s' "$out"
`;

const expand = (p) => p === "~" ? home() : p.startsWith("~/") ? home() + p.slice(1) : p;
const tilde = (p) => p === home() ? "~" : p.startsWith(home() + "/") ? "~" + p.slice(home().length) : p;
const trim = (p) => p.length > 1 ? p.replace(/\/+$/, "") : p;

// Lower is better; null: not a logo.
export function score(rel) {
  const lower = rel.toLowerCase();
  const file = lower.split("/").pop();
  const dot = file.lastIndexOf(".");
  if (dot <= 0) return null;
  const e = EXTS.indexOf(file.slice(dot + 1));
  if (e < 0) return null;
  const stem = file.slice(0, dot);
  if (lower.startsWith(".herdr/logo.")) return -100 + e;
  let s;
  if (/^favicon/.test(stem)) s = 0;
  else if (/^(apple-touch-icon|app-icon|icon)\b/.test(stem)) s = 10;
  else if (/^logo/.test(stem) && /(square|mark|icon|symbol|glyph)/.test(stem)) s = 15;
  else if (/^logo/.test(stem)) s = 20;
  else return null;
  if (WIDE.test(stem)) s += 40;
  if (UNLIKELY.test("/" + lower)) s += 50;
  return s + (rel.split("/").length - 1) * 3 + e;
}

export class Logos {
  constructor() {
    this.path = `${appHome()}/${CONFIG}`;
    this.text = undefined; // the file as last read (null: absent)
    this.config = [];      // [{ folder, value }], longest folder first
    this.error = null;
    this.readAt = 0;
    this.found = {};       // folder -> { root, src } from the project itself
    this.cached = {};      // source file -> path for image(), or null
    this.busy = new Set();
    this.wanted = new Map();
  }

  // A space's mark: { image } | null (the letter tile).
  // Anything missing is queued for start().
  of(space, cwd) {
    if (space.machine || !cwd || checking()) return null;
    const entry = this.match(cwd);
    const project = this.project(cwd);
    // An entry for a folder above the space's checkout (a folder of many projects)
    // only stands in for the letter tile: a project's own logo still wins.
    const above = entry && project && entry.folder !== project.root && project.root.startsWith(entry.folder === "/" ? "/" : entry.folder + "/");
    if (entry && !(above && project.src)) return this.value(entry);
    const image = project?.src ? this.image(project.src) : null;
    return image ? { image } : null;
  }

  value({ folder, value: v }) {
    if (v === "none") return null;
    const image = this.image(v.startsWith("/") || v.startsWith("~") ? expand(v) : `${folder}/${v}`);
    return image ? { image } : null;
  }

  // The home folder's entry is for the home space only, not every project under it.
  match(cwd) {
    return this.config.find(e => cwd === e.folder
      || (e.folder !== home() && cwd.startsWith(e.folder === "/" ? "/" : e.folder + "/"))) ?? null;
  }

  // The folder a space's logo setting is written under: its checkout, else its folder.
  async rootOf(cwd) {
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd });
    return top.code === 0 ? top.stdout.replace(/\n$/, "") : cwd;
  }

  project(cwd) {
    if (cwd in this.found) return this.found[cwd];
    if (cwd === home()) return (this.found[cwd] = null);
    this.want(`find:${cwd}`, async () => { this.found[cwd] = await this.find(cwd); });
    return null;
  }

  image(src) {
    if (src in this.cached) return this.cached[src];
    this.want(`copy:${src}`, async () => {
      const r = await exec("sh", ["-c", CACHE_SCRIPT, "sh", src, `${appHome()}/${CACHE}`], { timeout: 15000 });
      this.cached[src] = r.code === 0 && r.stdout ? `${CACHE}/${r.stdout}` : null;
    });
    return null;
  }

  want(id, work) {
    if (!this.busy.has(id)) this.wanted.set(id, work);
  }

  // Called from the sidebar's timer: re-read the settings now and then, and run
  // what drawing asked for. Each finished job redraws the list.
  start(cx) {
    const now = Date.now();
    if (now - this.readAt > 2000) {
      this.readAt = now;
      this.want("read", () => this.read());
    }
    for (const [id, work] of this.wanted) {
      this.busy.add(id);
      cx.spawn(async (cx) => {
        let changed = true;
        try { changed = (await work()) !== false; } catch {}
        this.busy.delete(id);
        if (changed) cx.notify();
      });
    }
    this.wanted.clear();
  }

  // false: nothing changed (no redraw).
  async read() {
    const text = await readTextFile(this.path);
    if (text === this.text) return false;
    this.text = text;
    let error = null;
    if (text !== null) {
      try {
        const data = JSON.parse(text);
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("the file must be one JSON object");
        const config = [];
        for (const [key, value] of Object.entries(data)) {
          if (key.startsWith("_")) continue;
          if (typeof value !== "string" || !(value.trim() === "none" || IMAGE.test(value.trim())))
            throw new Error(`"${key}": the value must be an image path (.svg, .png, .webp, .jpg, .gif, .ico, .icns) or "none"`);
          config.push({ folder: trim(expand(key)), value: value.trim() });
        }
        this.config = config.sort((a, b) => b.folder.length - a.folder.length);
      } catch (e) {
        error = String(e.message ?? e);
      }
    } else this.config = [];
    if (error !== this.error) {
      this.error = error;
      const file = `${this.path.replace(/\.json$/, "")}.error`;
      await exec("sh", ["-c", error === null ? 'rm -f "$1"' : 'printf "%s\\n" "$2" > "$1"', "sh", file, error ?? ""]);
    }
    return true;
  }

  // Set (or with value undefined, remove) one folder's entry. Keeps the other entries and notes.
  async set(folder, value) {
    const text = await readTextFile(this.path);
    const data = text === null ? { _help: HELP } : JSON.parse(text);
    const key = tilde(folder);
    for (const k of Object.keys(data)) if (!k.startsWith("_") && trim(expand(k)) === folder) delete data[k];
    if (value !== undefined) data[key] = value;
    await writeTextFile(this.path, JSON.stringify(data, null, 2) + "\n", text);
    this.text = undefined;
    await this.read();
  }

  // The settings file, made with its note when absent.
  async ensure() {
    if ((await readTextFile(this.path)) === null)
      await writeTextFile(this.path, JSON.stringify({ _help: HELP }, null, 2) + "\n", null);
    return this.path;
  }

  async find(cwd) {
    const root = await this.rootOf(cwd);
    const repo = root !== cwd || (await exec("git", ["rev-parse", "--show-toplevel"], { cwd })).code === 0;
    const prune = ["(", "-name", ".*", "!", "-name", ".herdr", ...PRUNE.flatMap(n => ["-o", "-name", n]), ")"];
    const names = ["(", ...["favicon*", "logo*", "icon*", "apple-touch-icon*", "app-icon*"]
      .flatMap((n, i) => [...(i ? ["-o"] : []), "-iname", n]), ")"];
    const r = await exec("find", [root, "-mindepth", "1", "-maxdepth", repo ? "5" : "2",
      "-type", "d", ...prune, "-prune", "-o", "-type", "f", ...names, "-print"], { timeout: 10000 });
    let best = null, bestScore = Infinity;
    for (const line of r.stdout.split("\n")) {
      if (!line.startsWith(root + "/")) continue;
      const rel = line.slice(root.length + 1);
      if (!repo && rel.includes("/") && !OWN.test(rel)) continue;
      const s = score(rel);
      if (s !== null && (s < bestScore || (s === bestScore && line < best))) { best = line; bestScore = s; }
    }
    return { root, src: best };
  }
}
