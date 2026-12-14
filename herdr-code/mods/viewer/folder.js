// A folder in a tab, as a list or a grid, with previews of pictures and videos.
// Click selects, double-click (or Enter) opens: a folder in this same tab (with Back / Forward), a file in a
// tab of its own. Space opens the file as a temporary tab. ⌘↑ goes to the enclosing folder.
// Folder tabs are recorded in viewer.tabs like file tabs, with `dir: true`.
import { div, svg, image, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, run, spaces, panes, shared, setShared, settings, appHome, home, notify, focused, theme, openOverlay, window } from "herdr";
import { exists } from "fs/promises";
import { kindOf, extOf, baseName, fmtBytes, cacheFor, message, iconButton, searchBox, toggle, pref, setPref, pin } from "./util.js";
import { segmented } from "./motion.js";
import { openPath, revealPath, copyText, trashPaths, imageSize } from "./sys.js";
import ICONS from "./icons.js";

const ROW = 30, HEAD = 28, BAR = 40;
const PAD = 14, GAP = 8, MIN_TILE = 124, TILE_H = 148, THUMB_H = 92;
const GRID_ROW = TILE_H + GAP;
const WORKERS = 3;
const PASS_THROUGH = /\.(html?|xhtml|webloc|url|app)$/i;
// Pictures that can't be see-through get no checkerboard behind them.
const OPAQUE = ["jpg", "jpeg", "jfif", "pjpeg", "bmp", "heic", "heif", "raw", "dng", "cr2", "cr3", "nef", "nrw", "arw", "srf", "orf", "rw2", "raf", "pef", "srw", "x3f"];
const rect = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();

// name, type, size, mtime per entry, following links. BSD stat on macOS, GNU elsewhere.
const LIST = `cd "$1" || exit 1
if stat -f %z / >/dev/null 2>&1; then f=-f; s='%HT	%z	%m	%N'; else f=-c; s='%F	%s	%Y	%n'; fi
find . -mindepth 1 -maxdepth 1 -exec stat -L $f "$s" {} + 2>/dev/null
find . -mindepth 1 -maxdepth 1 -type l ! -exec test -e {} \\; -print 2>/dev/null | sed 's/^/broken	0	0	/'
true`;

// A preview at most 360px on its longer side, never enlarged: sips on macOS, else ffmpeg. Videos: a frame
// one second in, or the first one for shorter clips.
const THUMB = `src=$1; out=$2; kind=$3
scale="scale='min(360,iw)':-2"
if [ "$kind" = video ]; then
  ffmpeg -v error -y -ss 1 -i "$src" -frames:v 1 -vf "$scale" "$out" 2>/dev/null
  [ -s "$out" ] || ffmpeg -v error -y -i "$src" -frames:v 1 -vf "$scale" "$out"
elif command -v sips >/dev/null && dims=$(sips -g pixelWidth -g pixelHeight "$src" 2>/dev/null | awk '/pixel/ { print $2 }' | sort -n | tail -1) && [ -n "$dims" ]; then
  if [ "$dims" -gt 360 ]; then sips -Z 360 -s format png "$src" --out "$out" >/dev/null; else sips -s format png "$src" --out "$out" >/dev/null; fi
else
  ffmpeg -v error -y -i "$src" -frames:v 1 -vf "$scale" "$out"
fi
[ -s "$out" ]`;

// "name copy.ext", then "name copy 2.ext", …; prints the new path.
const DUPLICATE = `src=$1; dir=$(dirname "$src"); base=$(basename "$src")
case "$base" in .*.*|[!.]*.*) stem="\${base%.*}"; ext=".\${base##*.}";; *) stem="$base"; ext="";; esac
[ -d "$src" ] && { stem="$base"; ext=""; }
n=""; i=1; while [ -e "$dir/$stem copy$n$ext" ]; do i=$((i+1)); n=" $i"; done
cp -Rp "$src" "$dir/$stem copy$n$ext" && printf '%s' "$dir/$stem copy$n$ext"`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = n => String(n).padStart(2, "0");
function fmtDate(seconds) {
  if (!seconds) return "";
  const d = new Date(seconds * 1000), now = new Date();
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86400000), hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (days === 0) return `Today, ${hm}`;
  if (days === 1) return `Yesterday, ${hm}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${hm}`;
}

const NOUN = { image: "image", video: "video", audio: "audio", archive: "archive", font: "font", sqlite: "database", csv: "table", office: "document" };
function kindLabel(e) {
  if (e.dir) return "Folder";
  if (e.broken) return "Broken link";
  const ext = extOf(e.name).toUpperCase(), k = kindOf(e.name);
  if (k === "pdf") return "PDF document";
  if (k === "markdown") return "Markdown";
  if (NOUN[k]) return ext ? `${ext} ${NOUN[k]}` : NOUN[k];
  return ext ? `${ext} file` : "File";
}

// The Files panel's icons (material-icon-theme), looked up the same way as hexxt-files/repo.js does.
const bareName = name => name.replace(/^__(.+)__$/, "$1").replace(/^[._-]/, "");
const lookup = (table, key, dark) => (dark ? undefined : ICONS.light[table][key]) ?? ICONS[table][key];
export function fileIcon(name, dir, dark) {
  const lower = name.toLowerCase();
  if (dir) return `mods/hexxt-files/icons/${lookup("folderNames", lower, dark) ?? lookup("folderNames", bareName(lower), dark) ?? ICONS.folder}.svg`;
  let id = lookup("fileNames", lower, dark);
  for (let dot = lower.indexOf("."); !id && dot !== -1; dot = lower.indexOf(".", dot + 1)) id = lookup("fileExtensions", lower.slice(dot + 1), dark);
  return `mods/hexxt-files/icons/${id ?? ICONS.file}.svg`;
}
const isDark = t => parseInt(t.background.slice(1, 3), 16) < 128;
const previewable = e => !e.dir && !e.broken && (kindOf(e.name) === "image" || kindOf(e.name) === "video");
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

// The largest w × h inside a box, keeping the picture's shape and never enlarging it.
function contain([w, h], bw, bh) {
  const z = Math.min(1, bw / w, bh / h);
  return [Math.max(1, Math.round(w * z)), Math.max(1, Math.round(h * z))];
}

export class FolderKind {
  constructor(v) {
    this.v = v;
    this.back = [];
    this.forward = [];
    this.thumbs = new Map();   // `${path}|${mtime}|${size}` -> { src, dims } | "pending" | "failed"
    this.want = [];            // thumbnail keys the visible rows asked for, newest last
    this.working = 0;
    this.query = "";
    this.scroll = VirtualListScrollHandle.new();
    this.filter = InputState.new({ placeholder: "Filter" });
    this.filter.on("change", (_e, cx) => { this.query = this.filter.value().trim().toLowerCase(); this.memo = null; cx.notify(); });
    this.filter.on("focus", () => { this.filtering = true; });
    this.filter.on("blur", () => { this.filtering = false; });
    this.filter.on("submit", (_e, cx) => { const rows = this.rows(); if (!this.sel && rows[0]) this.select(rows[0].path, cx); if (this.sel) this.activate(this.entry(this.sel), true, cx); });
    // The right-click menu is the Files panel's popup; its choice and the name prompt's answer come back
    // through shared state, addressed to this copy.
    this.menuId = `folder-${Math.random().toString(36).slice(2)}`;
    this.requestSeen = shared("files.request")?.n ?? 0;
    this.nameSeen = shared("viewer.folder.name")?.n ?? 0;
  }

  close() {
    this.filter.release();
  }

  get view() { return pref("folder.view", "list"); }
  get sort() { return pref("folder.sort", { by: "name", desc: false }); }
  get hidden() { return pref("folder.hidden", false); }

  async load(cx) {
    const { path, on } = this.v;
    try {
      if (on) throw new Error("Folders on other machines can't be shown here yet");
      const r = await exec("sh", ["-c", LIST, "list", path], { timeout: 30000 });
      if (r.code !== 0) throw new Error((await exists(path).catch(() => false)) ? "Herdr isn't allowed to read this folder" : "This folder is no longer available");
      const entries = [];
      for (const line of r.stdout.split("\n")) {
        const [type, size, mtime, ...rest] = line.split("\t");
        const rel = rest.join("\t");
        if (!rel || !rel.startsWith("./")) continue;
        const name = rel.slice(2);
        const dir = /directory/i.test(type);
        entries.push({ name, path: `${path === "/" ? "" : path}/${name}`, dir, size: Number(size) || 0, mtime: Number(mtime) || 0, broken: type === "broken", hidden: name.startsWith(".") });
      }
      this.entries = entries;
      this.error = null;
      this.v.pictureAdded(8);
      this.memo = null;
      if (this.sel && !entries.some(e => e.path === this.sel)) this.sel = null;
    } catch (e) {
      this.error = String(e?.message ?? e);
      this.entries = null;
    } finally {
      cx.notify();
    }
    this.stamp = await this.mtime();
  }

  async mtime() {
    const r = await exec("sh", ["-c", 'stat -f %m "$1" 2>/dev/null || stat -c %Y "$1"', "mtime", this.v.path]).catch(() => null);
    return r?.stdout.trim() ?? null;
  }

  // Every two seconds while shown: a new mtime on the folder means something was added, removed or renamed.
  // Finished thumbnails are drawn on the next tick, together, rather than one redraw each.
  tick(cx, n, shown) {
    this.pump(cx);
    this.takeAnswers(cx);
    const fresh = this.freshThumbs;
    this.freshThumbs = false;
    if (!shown || n % 8 || this.checking || !this.entries) return fresh;
    this.checking = true;
    cx.spawn(async cx => {
      const now = await this.mtime();
      this.checking = false;
      if (now && this.stamp && now !== this.stamp) await this.load(cx);
      else if (now) this.stamp = now;
    });
    return fresh;
  }

  revisit() {
    this.stamp = null;
  }

  // ---- Thumbnails: rows on screen ask for them while drawing, the clock makes them a few at a time ----

  thumbKey(e) {
    return `${e.path}|${e.mtime}|${e.size}`;
  }

  thumb(e) {
    if (!previewable(e) || this.v.on) return null;
    const key = this.thumbKey(e), got = this.thumbs.get(key);
    if (got === undefined) { this.thumbs.set(key, "pending"); this.want.push({ key, entry: e }); }
    return typeof got === "object" ? got : null;
  }

  pump(cx) {
    while (this.working < WORKERS && this.want.length) {
      const job = this.want.pop();
      if (!this.entries?.some(e => e.path === job.entry.path)) { this.thumbs.delete(job.key); continue; }
      this.working++;
      cx.spawn(async cx => {
        try { this.thumbs.set(job.key, await this.makeThumb(job.entry)); }
        catch { this.thumbs.set(job.key, "failed"); }
        this.working--;
        // A new picture paints a frame or two after first use: a short burst, not the viewer's 30 s.
        this.v.pictureAdded(8);
        this.freshThumbs = true;
      });
    }
  }

  async makeThumb(e) {
    const cache = await cacheFor(e.path);
    if (extOf(e.name) === "svg") {
      const dest = `${cache.abs}/thumb.svg`;
      if (!(await exists(dest))) await exec("cp", [e.path, dest]);
      return { src: `${cache.rel}/thumb.svg`, dims: null };
    }
    const dest = `${cache.abs}/thumb.png`;
    if (!(await exists(dest))) {
      const r = await exec("sh", ["-c", THUMB, "thumb", e.path, dest, kindOf(e.name)], { timeout: 60000 });
      if (r.code !== 0) throw new Error("no preview");
    }
    return { src: `${cache.rel}/thumb.png`, dims: await imageSize(dest) };
  }

  // ---- What's listed ----

  rows() {
    const key = [this.entries, this.query, this.hidden, this.sort.by, this.sort.desc];
    if (this.memo && key.every((k, i) => k === this.memoKey[i])) return this.memo;
    const { by, desc } = this.sort, q = this.query;
    const list = (this.entries ?? []).filter(e => (this.hidden || !e.hidden) && (!q || e.name.toLowerCase().includes(q)));
    const cmp = {
      name: byName,
      size: (a, b) => a.size - b.size || byName(a, b),
      modified: (a, b) => a.mtime - b.mtime || byName(a, b),
      kind: (a, b) => kindLabel(a).localeCompare(kindLabel(b)) || byName(a, b),
    }[by] ?? byName;
    list.sort((a, b) => (Number(b.dir) - Number(a.dir)) || (desc ? -cmp(a, b) : cmp(a, b)));
    this.memoKey = key;
    return (this.memo = list);
  }

  entry(path) {
    return this.entries?.find(e => e.path === path) ?? null;
  }

  setSort(by, cx) {
    const s = this.sort;
    setPref("folder.sort", { by, desc: s.by === by ? !s.desc : by === "modified" || by === "size" });
    this.memo = null;
    cx.notify();
  }

  // ---- Moving around ----

  select(path, cx, reveal = false) {
    this.sel = path;
    if (reveal) {
      const at = this.rows().findIndex(e => e.path === path);
      if (at >= 0) this.scroll.scroll_to_item(this.view === "grid" ? Math.floor(at / this.cols()) : at);
    }
    cx.notify();
  }

  go(path, cx, { record = true, select = null } = {}) {
    if (path === this.v.path) return;
    if (record) { this.back.push(this.v.path); this.forward = []; }
    pin(this.v.path);
    this.v.retarget(path, { icon: fileIcon(baseName(path) || "/", true, isDark(theme())) });
    this.entries = null;
    this.sel = select;
    this.memo = null;
    if (this.query) { this.filter.set_value(""); this.query = ""; }
    this.scroll.scroll_to_item(0);
    cx.spawn(async cx => {
      await this.load(cx);
      if (select) this.select(select, cx, true);
    });
    cx.notify();
  }

  up(cx) {
    const p = this.v.path;
    if (p === "/") return;
    const parent = p.slice(0, p.lastIndexOf("/")) || "/";
    this.go(parent, cx, { select: p });
  }

  history(by, cx) {
    const from = by < 0 ? this.back : this.forward, to = by < 0 ? this.forward : this.back;
    const next = from.pop();
    if (!next) return;
    to.push(this.v.path);
    this.go(next, cx, { record: false });
  }

  // Double-click / Enter: folders open here, files in their own tab. `keep` false gives a temporary tab.
  activate(e, keep, cx) {
    if (!e || e.broken) return;
    if (e.dir && !PASS_THROUGH.test(e.name)) return this.go(e.path, cx);
    if (PASS_THROUGH.test(e.name)) { openPath(e.path).catch(() => {}); return; }
    pin(this.v.path);
    cx.spawn(async () => {
      try { await openTab(this.v, e.path, keep); }
      catch (err) { notify({ title: `Couldn't open ${e.name}`, body: String(err?.message ?? err), level: "error" }); }
    });
  }

  // ---- Keys ----

  key(e, cx) {
    const k = e.keystroke;
    if (k === "cmd-f") return this.filter.focus();
    if (k === "escape") {
      if (this.query) { this.filter.set_value(""); this.query = ""; this.memo = null; this.filter.blur(); }
      else this.sel = null;
      return cx.notify();
    }
    if (k === "cmd-up") return this.up(cx);
    if (k === "cmd-[" || k === "cmd-left") return this.history(-1, cx);
    if (k === "cmd-]" || k === "cmd-right") return this.history(1, cx);
    const rows = this.rows();
    if (!rows.length) return;
    if (k === "enter" || k === "cmd-down") return this.sel && this.activate(this.entry(this.sel), true, cx);
    if (this.filtering) { if (k !== "up" && k !== "down") return; }
    if (k === "space") return this.sel && this.activate(this.entry(this.sel), false, cx);
    const grid = this.view === "grid", cols = grid ? this.cols() : 1;
    const step = { up: -cols, down: cols, left: grid ? -1 : 0, right: grid ? 1 : 0, home: -Infinity, end: Infinity }[k];
    if (step === undefined || step === 0) return;
    const at = rows.findIndex(r => r.path === this.sel);
    const next = at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + step));
    this.select(rows[next].path, cx, true);
  }

  // ---- Pointer: the list's wrapper finds the item under it (rows can't hold handlers) ----

  cols() {
    const w = this.v.size.width - PAD * 2;
    return Math.max(1, Math.floor((w + GAP) / (MIN_TILE + GAP)));
  }

  tileWidth(cols) {
    return Math.max(MIN_TILE, (this.v.size.width - PAD * 2 - GAP * (cols - 1)) / cols);
  }

  hit(e) {
    const z = settings().zoom || 1;
    const x = (e.local_position?.x ?? -1) / z, y = (e.local_position?.y ?? -1) / z + (this.scroll.offset().y ?? 0);
    if (x < 0 || y < 0) return null;
    const rows = this.rows();
    if (this.view !== "grid") return rows[Math.floor(y / ROW)] ?? null;
    const cols = this.cols(), tw = this.tileWidth(cols);
    const row = Math.floor(y / GRID_ROW), inRow = y - row * GRID_ROW;
    const col = Math.floor((x - PAD) / (tw + GAP)), inCol = x - PAD - col * (tw + GAP);
    if (inRow < GAP || col < 0 || col >= cols || inCol > tw) return null;
    return rows[row * cols + col] ?? null;
  }

  // ---- Drawing ----

  body(t) {
    const content = this.error ? message(t, "Can't show this folder", this.error)
      : !this.entries ? message(t, "Loading…")
      : this.view === "grid" ? this.grid(t) : this.list(t);
    return v_flex().size_full().min_h(0).text_size(12.5).child(this.toolbar(t)).child(content);
  }

  toolbar(t) {
    const nav = (id, icon, label, on, action) => iconButton(t, id, icon, label, action, 26).when(!on, el => el.opacity(0.35));
    return h_flex().h(BAR).flex_none().pl(8).pr(10).gap(4).items_center().border_b(1).border_color(t.border)
      .child(nav("folder-back", "mods/viewer/icons/arrow-left.svg", "Back (⌘[)", this.back.length > 0, cx => this.history(-1, cx)))
      .child(nav("folder-forward", "mods/viewer/icons/arrow-right.svg", "Forward (⌘])", this.forward.length > 0, cx => this.history(1, cx)))
      .child(nav("folder-up", "mods/viewer/icons/arrow-up.svg", "Enclosing folder (⌘↑)", this.v.path !== "/", cx => this.up(cx)))
      .child(div().w(6).flex_none())
      .child(this.crumbs(t))
      .child(div().flex_1().min_w(8))
      .child(searchBox(t, "folder-filter", "Filter (⌘F)", this.filter, Input.new(this.filter), Boolean(this.query), 180))
      .child(div().w(6).flex_none())
      .child(segmented(this, t, {
        id: "folder-view",
        items: [{ key: "list", label: "List", tooltip: "List" }, { key: "grid", label: "Grid", tooltip: "Grid" }],
        current: this.view,
        onSelect: (next, cx) => { setPref("folder.view", next); this.scroll.scroll_to_item(0); cx.notify(); },
      }));
  }

  // The path as buttons, home as ~; a deep path keeps its first and last three parts.
  crumbs(t) {
    const p = this.v.path, h = home();
    const atHome = h && (p === h || p.startsWith(h + "/"));
    const names = (atHome ? p.slice(h.length) : p).split("/").filter(Boolean);
    const first = atHome ? { label: "~", path: h } : { label: "/", path: "/" };
    let parts = [first, ...names.map((name, i) => ({ label: name, path: (atHome ? h : "") + "/" + names.slice(0, i + 1).join("/") }))];
    let folded = null;
    if (parts.length > 5) { folded = parts[parts.length - 4]; parts = [parts[0], { fold: true, path: folded.path }, ...parts.slice(-3)]; }
    const chevron = () => svg("mods/viewer/icons/chevron-right.svg").size(11).flex_none().text_color(t.dim);
    const items = [];
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      if (i) items.push(chevron());
      if (part.fold) {
        items.push(div().id("crumb-fold").h(24).px(5).flex_none().flex().items_center().rounded(6).cursor_pointer().text_color(t.dim)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(folded.path).on_click((_e, cx) => this.go(part.path, cx))
          .child(svg("mods/hexxt-files/i/ellipsis.svg").size(13)));
        return;
      }
      items.push(div().id(`crumb-${i}`).h(24).px(6).min_w(0).flex().items_center().rounded(6).cursor_pointer()
        .when(last, el => el.flex_shrink(1).text_color(t.foreground).font_medium())
        .when(!last, el => el.flex_none().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
        .tooltip(part.path)
        .on_click((_e, cx) => { if (!last) this.go(part.path, cx); })
        .child(div().min_w(0).truncate().child(part.label)));
    });
    return h_flex().min_w(0).flex_shrink(1).gap(1).items_center().overflow_hidden().children(items);
  }

  // Wraps a virtual list: selection, double-click, the empty-space click and the right-click menu.
  pointer(el) {
    return div().id("folder-hit").relative().flex_1().min_h(0)
      .on_mouse_down("left", (e, cx) => {
        const hit = this.hit(e);
        if (!hit) { if (this.sel) { this.sel = null; cx.notify(); } return; }
        this.select(hit.path, cx);
        if (e.click_count === 2) this.activate(hit, true, cx);
      })
      .on_mouse_down("right", (e, cx) => {
        const hit = this.hit(e);
        if (hit) this.select(hit.path, cx);
        else if (this.sel) { this.sel = null; cx.notify(); }
        this.openMenu(hit);
      })
      .child(el);
  }

  // ---- The right-click menu ----

  // Rows of [action, icon, label, enabled, hint, danger], "-" between groups (hexxt-files/menu.js draws them).
  menuItems(e) {
    const local = !this.v.on, here = !e;
    const reveal = window()?.platform === "macos" ? "Reveal in Finder" : "Show in folder";
    return [
      ...(here ? [] : [
        ["open", "file-symlink", e.dir ? "Open" : "Open in tab", !e.broken, "↩"],
        e.dir ? ["open-folder", "folder-open", "Open in new tab"] : ["preview", "file", "Open as preview", !e.broken, "Space"],
        ["open-app", "external-link", "Open with default app", local && !e.broken],
        ...(e.dir ? [] : [["quicklook", "eye", "Quick Look", local && !e.broken]]),
        "-",
      ]),
      ["new-file", "file-plus", "New file…", local],
      ["new-folder", "folder-plus", "New folder…", local],
      ...(here ? [] : [["rename", "pencil", "Rename…", local], ["duplicate", "copy", "Duplicate", local && !e.broken], ["delete", "trash-2", "Move to Trash", local, null, true]]),
      "-",
      ["copy-path", "copy", "Copy path"],
      ["copy-name", "copy", "Copy name"],
      ["reveal", "folder-open", reveal, local],
      ["terminal", "terminal", "Open in terminal"],
      ...(here ? ["-", ["toggle-hidden", this.hidden ? "eye-off" : "eye", this.hidden ? "Hide hidden files" : "Show hidden files"], ["refresh", "refresh-cw", "Refresh"]] : []),
    ];
  }

  openMenu(e) {
    const items = this.menuItems(e);
    const height = 12 + items.reduce((h, it) => h + (it === "-" ? 9 : 30), 0);
    const target = e ? { path: e.path, dir: e.dir } : { path: this.v.path, dir: true, here: true };
    openOverlay({ mod: "hexxt-files", kind: "popup", frame: "none", width: 232, height,
      props: { kind: "menu", spec: { kind: "items", items, panel: this.menuId, root: this.v.path, target } } });
  }

  ask(op, path, title, value, label) {
    openOverlay({ mod: "hexxt-prompt", kind: "dialog", frame: "none", width: 380, height: 150,
      props: { title, value, label, share: "viewer.folder.name", args: { id: this.menuId, op, path } } });
  }

  takeAnswers(cx) {
    const req = shared("files.request");
    if (req && req.n !== this.requestSeen) {
      this.requestSeen = req.n;
      if (req.panel === this.menuId) this.act(req.action, req.target ?? {}, cx);
    }
    const name = shared("viewer.folder.name");
    if (name && name.n !== this.nameSeen) {
      this.nameSeen = name.n;
      if (name.id === this.menuId) this.named(name, cx);
    }
  }

  act(action, target, cx) {
    const path = target.path, e = target.here ? null : this.entry(path) ?? { path, name: baseName(path), dir: Boolean(target.dir) };
    const folder = this.v.path, name = baseName(path) || "/";
    const fail = what => err => notify({ title: what, body: String(err?.message ?? err), level: "error" });
    switch (action) {
      case "open": return this.activate(e, true, cx);
      case "preview": return this.activate(e, false, cx);
      case "open-folder": return void cx.spawn(async () => { await openTab(this.v, path, true, true).catch(fail(`Couldn't open ${name}`)); });
      case "open-app": return void openPath(path).catch(() => {});
      case "quicklook": return void exec("qlmanage", ["-p", path], { timeout: 600000 }).catch(() => {});
      case "new-file": return this.ask("new-file", folder, "New file", "", "Create");
      case "new-folder": return this.ask("new-folder", folder, "New folder", "", "Create");
      case "rename": return this.ask("rename", path, `Rename “${name}”`, name, "Rename");
      case "duplicate": return void cx.spawn(async cx => {
        const r = await exec("sh", ["-c", DUPLICATE, "duplicate", path]);
        if (r.code !== 0) return fail(`Couldn't duplicate ${name}`)(r.stderr.trim());
        await this.load(cx);
        if (r.stdout.trim()) this.select(r.stdout.trim(), cx, true);
      });
      case "delete": return this.v.confirmThen({
        title: `Move “${name}” to the Trash?`,
        detail: e?.dir ? "The folder and everything in it go to the Trash." : "It goes to the Trash.",
        label: "Move to Trash",
      }, cx => cx.spawn(async cx => {
        const r = await trashPaths([path]);
        if (r.code !== 0) fail(`Couldn't move ${name} to the Trash`)(r.stderr.trim());
        await this.load(cx);
      }));
      case "copy-path": return void copyText(path).catch(fail("Couldn't copy"));
      case "copy-name": return void copyText(name).catch(fail("Couldn't copy"));
      case "reveal": return void revealPath(path).catch(() => {});
      case "terminal": return run("tab.new", { folder: target.dir ? path : this.v.path });
      case "toggle-hidden": setPref("folder.hidden", !this.hidden); this.memo = null; return cx.notify();
      case "refresh": return void cx.spawn(async cx => { await this.load(cx); });
    }
  }

  // The name prompt's answer: make the file or folder, or rename, then show it selected.
  named({ op, path, name }, cx) {
    if (name.includes("/") || name === "." || name === "..") {
      return notify({ title: `“${name}” can't be a name`, body: "Names can't contain “/”.", level: "error" });
    }
    const dest = op === "rename" ? `${path.slice(0, path.lastIndexOf("/")) || ""}/${name}` : `${path === "/" ? "" : path}/${name}`;
    if (op === "rename" && dest === path) return;
    const script = { "new-file": 'set -C; : > "$1"', "new-folder": 'mkdir -- "$1"', rename: '[ -e "$1" ] && { echo "Something named that is already there." >&2; exit 1; }; mv -- "$2" "$1"' }[op];
    cx.spawn(async cx => {
      const r = await exec("sh", ["-c", script, op, dest, path]);
      if (r.code !== 0) {
        const why = r.stderr.trim().replace(/^.*: /, "") || "It failed.";
        return notify({ title: op === "rename" ? `Couldn't rename ${baseName(path)}` : `Couldn't create ${name}`, body: /exist/i.test(why) ? "Something named that is already there." : why, level: "error" });
      }
      await this.load(cx);
      this.select(dest, cx, true);
    });
  }

  empty(t, rows) {
    if (rows.length) return null;
    const text = this.query ? "Nothing matches" : (this.entries ?? []).length ? "Only hidden files" : "Empty folder";
    return v_flex().absolute().top(0).left(0).right(0).pt(48).items_center().gap(8).text_color(t.dim)
      .child(image(fileIcon("folder", true, isDark(t))).size(40).opacity(0.5))
      .child(div().text_size(12.5).child(text));
  }

  list(t) {
    const rows = this.rows(), dark = isDark(t), w = this.v.size.width;
    const showKind = w >= 620, showDate = w >= 460;
    const height = Math.max(0, this.v.size.height - BAR - HEAD - 1);
    const sortHead = (by, label, width, right = false) => {
      const on = this.sort.by === by;
      return h_flex().id(`folder-sort-${by}`).h(HEAD).gap(4).items_center().cursor_pointer()
        .when(width === null, el => el.flex_1().min_w(0)).when(width !== null, el => el.w(width).flex_none())
        .when(right, el => el.justify_end())
        .text_color(on ? t.foreground : t.dim).hover(s => s.text_color(t.foreground))
        .accessibility_label(`Sort by ${label}`)
        .on_click((_e, cx) => this.setSort(by, cx))
        .child(label)
        .when(on, el => el.child(svg(`mods/viewer/icons/arrow-${this.sort.desc ? "down" : "up"}.svg`).size(11)));
    };
    const header = h_flex().h(HEAD).flex_none().px(18).gap(12).items_center().text_size(11.5).font_medium().border_b(1).border_color(t.border)
      .child(div().w(18).flex_none())
      .child(sortHead("name", "Name", null))
      .child(sortHead("size", "Size", 76, true))
      .when(showDate, el => el.child(sortHead("modified", "Modified", 150)))
      .when(showKind, el => el.child(sortHead("kind", "Kind", 120)));
    const list = v_virtual_list("folder-rows", rows.length, ROW, i => rows[i].path, range => {
      const out = [];
      for (let i = range.start; i < range.end; i++) {
        const e = rows[i], on = e.path === this.sel, th = this.thumb(e);
        const icon = th
          ? th.dims ? (() => { const [iw, ih] = contain(th.dims, 18, 18); return div().size(18).flex_none().flex().items_center().justify_center().child(image(th.src).w(iw).h(ih).rounded(3)); })()
            : image(th.src).size(18).flex_none()
          : div().size(18).flex_none().flex().items_center().justify_center().child(image(fileIcon(e.name, e.dir, dark)).size(16));
        out.push(h_flex().h(ROW).w_full().px(6).child(h_flex().h(ROW).flex_1().min_w(0).px(12).gap(12).items_center().rounded(6)
          .when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover)))
          .when(e.hidden || e.broken, el => el.opacity(0.55))
          .child(icon)
          .child(div().flex_1().min_w(0).whitespace_nowrap().overflow_hidden().text_ellipsis_middle().text_color(t.foreground).child(e.name))
          .child(div().w(76).flex_none().text_right().text_color(t.dim).child(e.dir ? "" : fmtBytes(e.size)))
          .when(showDate, el => el.child(div().w(150).flex_none().truncate().text_color(t.dim).child(fmtDate(e.mtime))))
          .when(showKind, el => el.child(div().w(120).flex_none().truncate().text_color(t.dim).child(kindLabel(e))))));
      }
      return out;
    }).track_scroll(this.scroll).h(height).w_full().pt(4);
    return v_flex().flex_1().min_h(0)
      .child(header)
      .child(this.pointer(list)
        .child(Scrollbar.vertical("folder-rows").absolute().inset_0())
        .when(!rows.length, el => el.child(this.empty(t, rows))));
  }

  grid(t) {
    const rows = this.rows(), dark = isDark(t);
    const cols = this.cols(), tw = this.tileWidth(cols), count = Math.ceil(rows.length / cols);
    const height = Math.max(0, this.v.size.height - BAR);
    const boxW = tw - 16;
    // The tree's icons are drawn for 16px; large they blur and show seams. Big art is a folder shape or a page,
    // with the type's icon kept small on it.
    const shade = dark ? ["#1e2126", "#292d33"] : ["#b4bac3", "#ccd1d8"];
    const folderArt = e => {
      const icon = fileIcon(e.name, true, dark), plain = icon.endsWith(`/${ICONS.folder}.svg`);
      return div().relative().w(80).h(64)
        .child(svg("mods/viewer/icons/folder-back.svg").absolute().top(0).left(0).w(80).h(64).text_color(shade[0]))
        .child(svg("mods/viewer/icons/folder-front.svg").absolute().top(0).left(0).w(80).h(64).text_color(shade[1]))
        .when(!plain, el => el.child(image(icon).absolute().left(29).top(30).size(22)));
    };
    const fileArt = e => div().relative().w(56).h(68).when(previewable(e), el => el.opacity(0.7))
      .child(svg("mods/viewer/icons/page.svg").absolute().top(0).left(0).w(56).h(68).text_color(shade[1]))
      .child(svg("mods/viewer/icons/page-fold.svg").absolute().top(0).left(0).w(56).h(68).text_color(shade[0]))
      .child(image(fileIcon(e.name, false, dark)).absolute().left(17).top(28).size(22));
    const tile = e => {
      const on = e.path === this.sel, th = this.thumb(e);
      let art;
      if (th?.dims) {
        const [iw, ih] = contain(th.dims, boxW, THUMB_H);
        art = div().relative().w(iw).h(ih).rounded(6).overflow_hidden()
          .when(!OPAQUE.includes(extOf(e.name)) && kindOf(e.name) === "image", el => el.bg(t.background)
            .child(globalThis.window.paint_path(rect(), Background.checkerboard(`${t.foreground}14`, 6)).absolute().top(0).left(0).size_full()))
          .child(image(th.src).absolute().top(0).left(0).size_full())
          .when(kindOf(e.name) === "video", el => el.child(div().absolute().bottom(6).left(6).size(20).rounded(10).bg("#000000a0")
            .flex().items_center().justify_center().text_color("#ffffff").child(svg("mods/viewer/icons/play.svg").size(10))));
      } else if (th) art = image(th.src).size(Math.min(THUMB_H, boxW) - 12);
      else art = e.dir ? folderArt(e) : fileArt(e);
      const meta = e.dir ? "Folder" : e.broken ? "Broken link" : fmtBytes(e.size);
      return v_flex().w(tw).h(TILE_H).flex_none().px(8).pt(8).pb(6).gap(6).items_center().rounded(10)
        .when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover)))
        .when(e.hidden || e.broken, el => el.opacity(0.55))
        .child(div().w(boxW).h(THUMB_H).flex_none().flex().items_center().justify_center().child(art))
        .child(v_flex().w_full().min_w(0).items_center().gap(1)
          .child(div().w_full().text_center().whitespace_nowrap().overflow_hidden().text_ellipsis_middle().text_size(12).text_color(t.foreground).child(e.name))
          .child(div().text_size(10.5).text_color(t.dim).child(meta)));
    };
    const list = v_virtual_list("folder-grid", count, GRID_ROW, i => rows[i * cols]?.path ?? String(i), range => {
      const out = [];
      for (let r = range.start; r < range.end; r++)
        out.push(h_flex().h(GRID_ROW).w_full().pt(GAP).px(PAD).gap(GAP).items_start().children(rows.slice(r * cols, r * cols + cols).map(tile)));
      return out;
    }).track_scroll(this.scroll).h(height).w_full();
    return this.pointer(list)
      .child(Scrollbar.vertical("folder-grid").absolute().inset_0())
      .when(!rows.length, el => el.child(this.empty(t, rows)));
  }

  status(t) {
    const left = [];
    if (this.entries) {
      const rows = this.rows(), total = this.entries.filter(e => this.hidden || !e.hidden).length;
      left.push(div().child(this.query ? `${rows.length} of ${total} items` : `${total} item${total === 1 ? "" : "s"}`));
      const sel = this.sel && this.entry(this.sel);
      if (sel) left.push(div().min_w(0).truncate().text_color(t.muted).child(sel.dir ? sel.name : `${sel.name} · ${fmtBytes(sel.size)}`));
    }
    const right = [toggle(t, "folder-hidden", "mods/viewer/icons/eye.svg", "Hidden files", this.hidden, cx => { setPref("folder.hidden", !this.hidden); this.memo = null; cx.notify(); })];
    return { left, right };
  }
}

// Opens a file in a tab of the shown space: an open tab for it is selected; otherwise a temporary tab
// replaces the space's temporary one (never this folder's own tab, nor one with unsaved edits).
// The same rules as the Files panel's openFile (hexxt-files/repo.js).
const VIDEO = /\.(mp4|m4v|mov|qt|webm|mkv|avi|mpe?g|m2v|m2ts|mts|3gp|3g2|ogv|flv|f4v|wmv|asf|vob|mxf|hevc|h26[45]|divx|rmvb?|y4m)$/i;
// `dir`: a folder tab.
export async function openTab(v, path, keep, dir = false) {
  const space = spaces().find(s => s.active);
  if (!space) return;
  const on = v.on ?? null, own = focused()?.tab;
  const all = shared("viewer.tabs") ?? {};
  const here = new Set(space.tabs.map(tab => tab.id));
  const mine = Object.entries(all).filter(([id]) => here.has(id));
  const same = mine.find(([id, e]) => !e.view && e.path === path && (e.on ?? null) === on && Boolean(e.dir) === dir && id !== own);
  if (same) {
    run("tab.select", { id: same[0] });
    if (keep && same[1].preview) setShared("viewer.tabs", { ...all, [same[0]]: { ...same[1], preview: false } });
    return;
  }
  const dirty = shared("viewer.dirty") ?? {};
  const old = keep ? null : mine.find(([id, e]) => id !== own && e.preview && (e.view || !dirty[e.path]));
  const root = all[own]?.root ?? v.root ?? null;
  const rel = root && path.startsWith(root + "/") ? path.slice(root.length + 1) : baseName(path);
  const what = !dir && !on && VIDEO.test(path)
    ? ["--folder", path.slice(0, path.lastIndexOf("/")), "--argv", JSON.stringify([`${appHome()}/mods/viewer/herdr-video`, path])]
    : ["--mod", "viewer", "--props", JSON.stringify({ path, on, root, ...(dir ? { dir: true } : {}) })];
  const r = await exec("herdr-app", ["do", "tab.new", "--space", space.id, "--name", baseName(path) || "/", ...what]);
  const made = JSON.parse(r.stdout || "{}");
  if (!made.tab) throw new Error(made.error || r.stderr.trim() || "Herdr didn't open the tab");
  const pane = made.pane ?? panes().find(p => p.terminal && p.terminal === made.terminal)?.pane;
  if (pane) run("pane.rename", { pane, name: rel.split("/").join("  ›  ") });
  const live = new Set(spaces().flatMap(s => s.tabs.map(tab => tab.id)));
  const next = Object.fromEntries(Object.entries(shared("viewer.tabs") ?? {}).filter(([id]) => live.has(id) && id !== old?.[0]));
  next[made.tab] = { path, on, root, preview: !keep, icon: fileIcon(baseName(path) || "/", dir, isDark(theme())), ...(dir ? { dir: true } : {}) };
  setShared("viewer.tabs", next);
  if (old) run("tab.close", { id: old[0], confirmed: true });
}
