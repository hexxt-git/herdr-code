import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, appHome, shared, setShared, checking, settings } from "herdr";
import { createHash } from "crypto";
import { mkdir } from "fs/promises";
import { stat } from "./sys.js";

// The viewer's localStorage is scoped to one file, so a choice meant for every tab (wrap, diff layout,
// image diff mode, Markdown mode) lives in shared "viewer.prefs", which Herdr keeps across restarts.
export function pref(key, fallback) {
  return shared("viewer.prefs")?.[key] ?? fallback;
}

export function setPref(key, value) {
  if (checking()) return;
  setShared("viewer.prefs", { ...(shared("viewer.prefs") ?? {}), [key]: value });
}

const KINDS = {
  image: ["png", "apng", "jpg", "jpeg", "jfif", "pjpeg", "gif", "webp", "bmp", "svg", "ico", "cur", "icns", "heic", "heif", "tif", "tiff", "avif", "jxl",
    "jp2", "j2k", "qoi", "tga", "psd", "exr", "hdr", "dds", "pbm", "pgm", "ppm", "pnm", "pcx", "xbm",
    "raw", "dng", "cr2", "cr3", "nef", "nrw", "arw", "srf", "orf", "rw2", "raf", "pef", "srw", "x3f"],
  video: ["mp4", "m4v", "mov", "qt", "webm", "mkv", "avi", "mpg", "mpeg", "m2v", "m2ts", "mts", "3gp", "3g2", "ogv", "flv", "f4v", "wmv", "asf",
    "vob", "mxf", "hevc", "h264", "h265", "divx", "rm", "rmvb", "y4m"],
  audio: ["mp3", "mp2", "wav", "wave", "m4a", "m4b", "aac", "flac", "alac", "ogg", "oga", "opus", "spx", "aiff", "aif", "aifc", "caf", "wma", "amr",
    "ape", "mka", "au", "snd", "ac3", "eac3", "dts", "weba", "dsf", "dff", "wv", "tta"],
  pdf: ["pdf"],
  csv: ["csv", "tsv"],
  markdown: ["md", "markdown", "mdx", "mdown"],
  sqlite: ["sqlite", "sqlite3", "db", "db3", "s3db", "sl3"],
  archive: ["zip", "jar", "war", "apk", "ipa", "tar", "tgz", "tbz", "tbz2", "txz", "tzst", "gz", "bz2", "xz", "zst", "7z", "rar", "cpio", "xar", "pkg", "iso", "dmg"],
  font: ["ttf", "otf", "ttc", "otc", "woff", "woff2", "dfont"],
  diff: ["diff", "patch"],
  office: ["docx", "doc", "rtf", "rtfd", "odt", "wordml", "webarchive", "xlsx", "xlsm", "pptx", "pages", "numbers", "key"],
  tree: ["plist"],
  hex: ["bin", "exe", "dll", "so", "dylib", "o", "a", "class", "wasm", "dat", "img", "pyc", "dex"],
};
// Opened as text first, with a Tree view one click away.
export const TREEABLE = ["json", "jsonc", "json5", "geojson", "webmanifest", "har", "yaml", "yml", "plist"];

export const extOf = path => {
  const name = path.split("/").pop();
  return name.includes(".") ? name.split(".").pop().toLowerCase() : "";
};
export const baseName = path => path.split("/").pop();

export function kindOf(path) {
  const ext = extOf(path);
  for (const [kind, exts] of Object.entries(KINDS)) if (exts.includes(ext)) return kind;
  return "text";
}

const CACHE = "mods/viewer/.cache";

// One cache folder per file version: a new mtime or size gets a fresh folder.
export async function cacheFor(path) {
  const st = await stat("%m %z", [path]);
  if (st.code !== 0) throw new Error("This file is no longer available");
  const [mtime, size] = st.stdout.trim().split(" ").map(Number);
  const id = createHash("sha1").update(`${path}|${mtime}|${size}`).digest("hex").slice(0, 16);
  await mkdir(`${appHome()}/${CACHE}/${id}`, { recursive: true });
  // Marks it used now, so pruning goes by last use rather than creation.
  exec("touch", [`${appHome()}/${CACHE}/${id}`]).catch(() => {});
  return { abs: `${appHome()}/${CACHE}/${id}`, rel: `${CACHE}/${id}`, size, mtime };
}

const CACHE_LIMIT_KB = 1024 * 1024;

// Once per app run: drops cache folders unused for a week, then the oldest until the rest fit in 1 GB.
export function pruneCache() {
  if (globalThis.__viewerPruned || checking()) return;
  globalThis.__viewerPruned = true;
  const dir = `${appHome()}/${CACHE}`;
  (async () => {
    await exec("find", [dir, "-mindepth", "1", "-maxdepth", "1", "-mtime", "+7", "-exec", "rm", "-rf", "{}", "+"]);
    const du = await exec("sh", ["-c", 'cd "$1" && for d in */; do [ -d "$d" ] && printf "%s %s %s\\n" "$(stat -f %m "$d")" "$(du -sk "$d" | cut -f1)" "$d"; done', "prune", dir]);
    const dirs = du.stdout.trim().split("\n").filter(Boolean).map(l => { const [m, kb, ...name] = l.split(" "); return { m: Number(m), kb: Number(kb), name: name.join(" ") }; });
    let total = dirs.reduce((a, d) => a + d.kb, 0);
    for (const d of dirs.sort((a, b) => a.m - b.m)) {
      if (total <= CACHE_LIMIT_KB) break;
      await exec("rm", ["-rf", `${dir}/${d.name}`]);
      total -= d.kb;
    }
  })().catch(() => {});
}

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return "";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i ? n.toFixed(n < 10 ? 1 : 0) : n} ${units[i]}`;
}

export function fmtTime(s) {
  if (!Number.isFinite(s)) return "0:00";
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

// Tabs the Files panel opened, by tab id: { path, on, root, preview, icon }.
export const viewerTabs = () => shared("viewer.tabs") ?? {};

export function markDirty(path, dirty) {
  const all = { ...(shared("viewer.dirty") ?? {}) };
  if (Boolean(all[path]) === dirty) return;
  if (dirty) all[path] = true; else delete all[path];
  setShared("viewer.dirty", all);
}

// An edit keeps a temporary tab.
export function pin(path) {
  const tabs = viewerTabs();
  if (!Object.values(tabs).some(e => e.path === path && e.preview)) return;
  setShared("viewer.tabs", Object.fromEntries(Object.entries(tabs).map(([id, e]) => [id, e.path === path ? { ...e, preview: false } : e])));
}

export function chip(t, id, label, action, on = false) {
  return h_flex().id(id).h(20).px(7).flex_none().items_center().rounded(5).cursor_pointer()
    .text_color(on ? t.foreground : t.muted).when(on, el => el.bg(t.selected))
    .hover(s => s.bg(t.hover).text_color(t.foreground))
    .accessibility_label(on ? `${label}, selected` : label)
    .on_click((_e, cx) => action(cx))
    .child(label);
}

// The quiet "Unsaved" mark for the status bar; the shortcut is in its tooltip, not on screen.
export function unsaved(t) {
  return h_flex().id("unsaved").gap(5).items_center().text_color(t.foreground)
    .tooltip("Unsaved changes. Save with ⌘S").accessibility_label("Unsaved changes, save with Command S")
    .child(div().size(6).rounded(3).bg(t.foreground)).child("Unsaved");
}

// A search field's frame: clicking anywhere in it focuses the input.
export function searchBox(t, id, label, state, input, active, width = 260) {
  return h_flex().id(id).w(width).h(24).px(8).gap(6).items_center().rounded(6).bg(active ? look(t).selected : look(t).hover)
    .cursor_text().accessibility_label(label).on_click(() => state.focus())
    .child(svg("mods/viewer/icons/search.svg").size(12).text_color(t.dim))
    .child(input.flex_1().h_full().text_size(12).text_color(t.foreground));
}

// A labelled on/off switch, for settings that are a state rather than an action.
export function toggle(t, id, icon, label, on, action) {
  return h_flex().id(id).h(20).pl(6).pr(4).gap(6).flex_none().items_center().rounded(5).cursor_pointer()
    .text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .tooltip(`${label}: ${on ? "on" : "off"}`).accessibility_label(`${label} ${on ? "on" : "off"}`)
    .on_click((_e, cx) => action(cx))
    .child(svg(icon).size(13))
    .child(label)
    .child(div().relative().w(22).h(12).flex_none().rounded(6).bg(on ? `${t.foreground}40` : t.raised).border_1().border_color(on ? "#00000000" : t.border)
      .child(div().absolute().top(1).size(8).rounded(4).bg(on ? t.foreground : t.muted).left(on ? 11 : 1)));
}

export function iconButton(t, id, icon, label, action, size = 22) {
  return div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
    .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .tooltip(label).accessibility_label(label)
    .on_click((_e, cx) => action(cx))
    .child(svg(icon).size(14));
}

export function message(t, title, detail) {
  return v_flex().size_full().items_center().justify_center().gap(6).p(24)
    .child(div().text_size(13).text_color(t.muted).child(title))
    .when(Boolean(detail), el => el.child(div().text_size(12).text_color(t.dim).max_w(420).text_center().child(detail)));
}

export const sep = t => div().w(1).h(12).flex_none().bg(t.border);

// The look of the personal menus (hexxt-menu, the hidden-tabs menu): near-black panel, hairline
// border, 31px rows. Light appearances take the theme's own colours instead.
export function look(t) {
  return settings().dark
    ? { panel: "#050505", line: "#ffffff12", divider: "#ffffff0d", selected: "#ffffff12", hover: "#ffffff0f", text: "#e5e5e5", icon: "#8b8b8b", hint: "#6b6b6b" }
    : { panel: t.popover, line: t.border, divider: t.border, selected: t.selected, hover: t.hover, text: t.foreground, icon: t.muted, hint: t.dim };
}

export function menuPanel(t, id, rows, width = 260) {
  const l = look(t);
  return v_flex().id(id).w(width).flex_none().p(5).rounded(14).bg(l.panel).border_1().border_color(l.line).shadow_lg()
    .text_size(12.8).children(rows);
}

export function menuRow(t, { id, icon, label, hint, selected, danger, onClick }) {
  const l = look(t);
  return h_flex().id(id).h(31).px(9).gap(10).flex_none().rounded(9).items_center().cursor_pointer()
    .text_color(danger ? t.blocked : l.text)
    .when(selected, el => el.bg(l.selected)).hover(s => s.bg(l.hover))
    .accessibility_label(hint ? `${label}, ${hint}` : label)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => onClick(cx))
    .when(Boolean(icon), el => el.child(svg(icon).size(14).flex_none().text_color(danger ? t.blocked : l.icon)))
    .child(div().flex_1().min_w(0).truncate().child(label))
    .when(Boolean(hint), el => el.child(div().flex_none().text_size(11).text_color(l.hint).child(hint)));
}

export const menuLabel = (t, text) => div().px(9).pt(6).pb(3).text_size(11).text_color(look(t).hint).child(text);
export const menuDivider = t => div().mx(7).my(4).h(1).flex_none().bg(look(t).divider);
