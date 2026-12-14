// Unified diffs, side by side or in one column: a header per file, hunks with their own actions
// (stage, unstage, revert) when the diff comes from Git, and the changed part of each line marked.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { readTextFile, settings } from "herdr";
import { fmtBytes, chip, toggle, message, sep, pref, setPref } from "./util.js";
import { innerChange, parseDiff } from "./gitparse.js";
import { highlightLines, grammarFor } from "./syntax.js";
import { segmented } from "./motion.js";
export { parseDiff };

// Up to this many rows draw as plain elements (hunk buttons in the rows); longer diffs use a virtual
// list. Every element in the window is laid out and painted again on each frame, and a diff row with
// syntax colours is 30-50 elements, so the plain list stays short.
const PLAIN_ROWS = 120;
const CHUNK = 200;
const WIDEST = 200, NARROWEST = 80;
// Below this pane width (px) side by side shows as unified, VS Code's breakpoint. Each side then holds about
// 47 columns at 13px; without wrapping it still scrolls sideways to NARROWEST.
const SPLIT_MIN_WIDTH = 900;
const tint = (c, alpha) => `${c.slice(0, 7)}${alpha}`;
const untab = s => s.replace(/\t/g, "    ");

// [start, end) offsets of each visual line when `text` is wrapped to `cols` columns: after the last
// space that keeps at least half a line, else mid-word. Rows are sized from this, so drawing must use it too.
const breaks = (text, cols) => {
  const out = [];
  let at = 0;
  while (text.length - at > cols) {
    let end = at + cols;
    const space = text.lastIndexOf(" ", end - 1);
    if (space >= at + (cols >> 1)) end = space + 1;
    out.push([at, end]);
    at = end;
  }
  out.push([at, text.length]);
  return out;
};

// Text columns in a side `w` px wide, one spare so a font a little wider than 0.6em still fits.
const colsFor = (w, m) => Math.max(8, Math.floor((w - m.gutter - 12) / m.cw) - 1);

// The parts of `segs` between offsets a and b.
const cut = (segs, a, b) => {
  const out = [];
  let at = 0;
  for (const g of segs) {
    const end = at + g.text.length;
    if (end > a && at < b) out.push({ ...g, text: g.text.slice(Math.max(0, a - at), Math.min(g.text.length, b - at)) });
    at = end;
  }
  return out;
};

// Draws parsed rows. `actions(hunk)` gives a hunk's buttons: [{ id, label, run(cx) }].
// Long lines wrap by default; with wrapping off the diff scrolls sideways instead.
// `scroll` (a ScrollHandle made by the owner) lets step() bring the next or previous hunk into view.
export class DiffView {
  // `path` names the language when a diff has no file header of its own.
  // `review` makes lines pickable for comments: { mark(key) → "thread" | "pending" | "resolved" | null,
  // selected: key | null, onLine(anchor, cx) }, where an anchor is { file, side: "LEFT" | "RIGHT", n, key }
  // as GitHub places a review comment (context lines count on the new side).
  constructor({ rows, files }, { split = true, actions = null, header = true, wrap = wrapPreference(), scroll = null, vscroll = null, path = null, review = null } = {}) {
    this.review = review;
    this.fileOf = new Map();
    this.newOf = new Map();
    let at = null;
    for (const r of rows) {
      if (r.file) { at = r.file.name; continue; }
      if (r.a) this.fileOf.set(r.a, at);
      if (r.b) this.fileOf.set(r.b, at);
      if (r.a?.kind === "ctx" && r.b) this.newOf.set(r.a, r.b);
    }
    this.vscroll = vscroll;
    this.path = path;
    this.rows = rows;
    this.files = files;
    this.split = split;
    this.actions = actions;
    this.header = header;
    this.wrap = wrap;
    this.scroll = scroll;
    this.flat = null;
    this.wraps = new Map();
    this.pairs = new Map();
    this.hunkAt = -1;
    // Everything that walks the whole diff happens here, when it loads: a render that walks a big
    // commit runs past Herdr's time limit (about 50 ms), so a render only draws the visible rows.
    this.splitRows = header ? rows : rows.filter(r => !r.file);
    this.sideBySide = split;
    this.wrapping = wrap;
    this.unified();
    this.longest();
    this.chunks();
  }

  // Unified view: the same rows, one column, deletions above additions.
  unified() {
    if (this.flat) return this.flat;
    const out = [];
    let dels = [], adds = [];
    const flush = () => {
      // Pairs up a run's lines so each knows its counterpart for the inner change.
      dels.forEach((d, i) => { if (adds[i]) { this.pairs.set(d, adds[i]); this.pairs.set(adds[i], d); } });
      for (const d of dels) out.push({ one: d }); for (const a of adds) out.push({ one: a }); dels = []; adds = [];
    };
    for (const r of this.rows) {
      if (r.file || r.hunk !== undefined) { flush(); if (r.hunk !== undefined || this.header) out.push(r); continue; }
      if (r.a?.kind === "ctx") { flush(); out.push({ one: r.a }); continue; }
      if (r.a) dels.push(r.a);
      if (r.b) adds.push(r.b);
    }
    flush();
    return (this.flat = out);
  }

  // Syntax colours per line object. Each file's old side and new side are tokenized as one text, in
  // order, so the shown lines of a hunk read as code (a hunk starting inside a comment can't know it).
  // Highlighting a whole commit at once runs past Herdr's render time limit, so each side is cut into
  // chunks of CHUNK lines, highlighted the first time one of their lines is drawn.
  chunks() {
    this.chunkOf = new Map();
    this.colored = new Map();
    let lang = null, old = [], now = [];
    const flush = () => {
      for (const side of [old, now]) {
        for (let at = 0; lang && at < side.length; at += CHUNK) {
          const chunk = { lang, lines: side.slice(at, at + CHUNK), key: null };
          for (const s of chunk.lines) this.chunkOf.set(s, chunk);
        }
      }
      old = []; now = [];
    };
    for (const r of this.rows) {
      if (r.file) { flush(); lang = grammarFor(r.file.name || this.path); continue; }
      if (r.a) old.push(r.a);
      if (r.b) now.push(r.b);
    }
    flush();
  }

  // A theme change recolours each chunk as it's next drawn.
  colorize(t) {
    this.colorKey = `${t.ansi5}${t.ansi2}${t.dim}`;
  }

  colorsOf(t, s) {
    const chunk = this.chunkOf.get(s);
    if (chunk && chunk.key !== this.colorKey) {
      chunk.key = this.colorKey;
      const lines = highlightLines(chunk.lines.map(l => l.text).join("\n"), chunk.lang, t);
      if (lines) chunk.lines.forEach((l, i) => this.colored.set(l, lines[i] ?? []));
    }
    return this.colored.get(s);
  }

  // A line's coloured pieces ({ text, color, marked }, tabs expanded), with `range` (UTF-16 offsets) marked.
  segments(t, s, range) {
    const parts = s.text.length > 2000 ? [{ text: s.text, color: null }] : this.colorsOf(t, s) ?? [{ text: s.text, color: null }];
    const out = [];
    let at = 0;
    for (const p of parts) {
      const end = at + p.text.length;
      const cuts = range ? [at, ...[range[0], range[1]].filter(c => c > at && c < end), end] : [at, end];
      for (let i = 0; i < cuts.length - 1; i++) {
        const piece = p.text.slice(cuts[i] - at, cuts[i + 1] - at);
        const marked = Boolean(range) && cuts[i] >= range[0] && cuts[i + 1] <= range[1];
        out.push({ text: untab(piece), color: p.color, marked });
      }
      at = end;
    }
    return out;
  }

  // A line's visual lines at `cols` columns, kept until the width changes.
  wrapOf(s, cols) {
    let w = this.wraps.get(s);
    if (w?.cols !== cols) this.wraps.set(s, w = { cols, at: breaks(untab(s.text), cols) });
    return w.at;
  }

  // How many visual lines a row takes.
  lineCount(r, cols) {
    if (!this.wrapping || r.file || r.hunk !== undefined) return 1;
    if (r.one) return this.wrapOf(r.one, cols.one).length;
    return Math.max(r.a ? this.wrapOf(r.a, cols.half).length : 1, r.b ? this.wrapOf(r.b, cols.half).length : 1);
  }

  shown() {
    return this.sideBySide ? this.splitRows : this.unified();
  }

  metrics() {
    const size = Math.min(13, settings().font_size ?? 13);
    return { size, row: Math.ceil(size * 1.65), cw: size * 0.6, gutter: 58 };
  }

  // The width of the sideways-scrolling view, in columns: enough for 99% of lines, at most WIDEST.
  // One minified or generated line shouldn't make every row thousands of columns wide; longer lines
  // are cut off at their column's edge.
  longest() {
    if (this.longestCols !== undefined) return this.longestCols;
    const lengths = [];
    for (const r of this.rows) for (const s of [r.a, r.b]) if (s) lengths.push(s.text.length + (s.text.includes("\t") ? untab(s.text).length - s.text.length : 0));
    lengths.sort((a, b) => a - b);
    const p99 = lengths[Math.floor((lengths.length - 1) * 0.99)] ?? 0;
    return (this.longestCols = Math.min(p99, WIDEST));
  }

  // A line's text with the changed part marked, when its counterpart shares a start or an end.
  // Wrapping breaks it into visual lines of `cols` columns, each one row high.
  text(t, s, other, cols, m) {
    if (!s.text) return div().flex_1().h(m.row);
    let range = null;
    if (other && s.kind !== "ctx" && s.text.length <= 2000) {
      const change = s.kind === "del" ? innerChange(s.text, other.text) : innerChange(other.text, s.text);
      range = change && (s.kind === "del" ? change.a : change.b);
      if (range && range[1] <= range[0]) range = null;
    }
    const segs = this.segments(t, s, range);
    const bg = tint(s.kind === "del" ? t.ansi1 : t.ansi2, "48");
    const draw = list => list.map(g => div().flex_none().text_color(g.color ?? t.foreground).when(g.marked, el => el.bg(bg)).child(g.text));
    const line = list => h_flex().h(m.row).flex_none().items_center().whitespace_nowrap().children(draw(list));
    if (!this.wrapping) return line(s.text.length > 2000 ? cut(segs, 0, 1000) : segs).flex_1().min_w(0).pr(12).overflow_hidden();
    return v_flex().flex_1().min_w(0).overflow_hidden().children(this.wrapOf(s, cols).map(([a, b]) => line(cut(segs, a, b))));
  }

  anchor(s) {
    const side = s.kind === "del" ? "LEFT" : "RIGHT";
    const n = s.kind === "ctx" ? (this.newOf.get(s) ?? s).n : s.n;
    const file = this.fileOf.get(s) ?? this.path ?? "";
    return { file, side, n, key: `${file}|${side}|${n}` };
  }

  // Brings a review anchor's line into view.
  reveal(key) {
    const rows = this.shown(), has = s => s && s.kind !== undefined && this.anchor(s).key === key;
    const i = rows.findIndex(r => has(r.a) || has(r.b) || has(r.one));
    const handle = this.long ? this.vscroll : this.scroll;
    if (i >= 0) handle?.scroll_to_item(Math.max(0, i - 3));
  }

  // A click on a long diff's row (virtual rows can't hold handlers): the side under the press.
  pickRow(r, width, cx) {
    if (!this.review || !r || r.file || r.hunk !== undefined) return;
    const left = (this.pressX ?? 0) < Math.floor((width - 1) / 2);
    const s = r.one ?? (left ? r.a ?? r.b : r.b ?? r.a);
    if (s) this.review.onLine(this.anchor(s), cx);
  }

  gutter(t, s, live, m) {
    const rv = this.review;
    if (!rv || !s) return h_flex().w(44).h(m.row).flex_none().pr(8).justify_end().items_center().text_color(t.dim).child(s ? String(s.n) : "");
    const a = this.anchor(s), mark = rv.mark(a.key);
    const tone = mark === "pending" ? t.ansi3 : mark === "resolved" ? t.dim : t.accent;
    return h_flex().id(`ln-${a.key}`).w(44).h(m.row).flex_none().pr(8).gap(3).justify_end().items_center().text_color(mark ? tone : t.dim)
      .when(live, el => el.cursor_pointer().hover(st => st.text_color(t.foreground)).tooltip("Comment on this line")
        .on_click((_e, cx) => { cx.stop_propagation(); rv.onLine(a, cx); }))
      .when(Boolean(mark), el => el.child(svg("mods/hexxt-files/i/message-square.svg").size(10).flex_none()))
      .child(String(s.n));
  }

  side(t, s, w, other, m, live = false) {
    const bg = s?.kind === "del" ? t.ansi1 : s?.kind === "add" ? t.ansi2 : null;
    const picked = this.review?.selected && s && this.anchor(s).key === this.review.selected;
    return h_flex().w(w).flex_none().self_stretch().items_start().overflow_hidden()
      .when(Boolean(bg), el => el.bg(tint(bg, "1c")))
      .when(!s, el => el.bg(tint(t.foreground, "05")))
      .when(Boolean(picked), el => el.bg(tint(t.accent, "30")))
      .child(this.gutter(t, s, live, m))
      .child(h_flex().w(14).h(m.row).flex_none().items_center().text_color(bg ?? t.dim).child(s?.kind === "del" ? "−" : s?.kind === "add" ? "+" : ""))
      .child(s ? this.text(t, s, other, colsFor(w, m), m) : div().flex_1());
  }

  hunkRow(t, r, live, m, width) {
    const actions = live && r.ref && this.actions ? this.actions(r.ref) : [];
    return h_flex().h(m.head).w(width).flex_none().px(12).gap(6).items_center().bg(tint(t.foreground, "0a")).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().child(`@@ ${r.ref ? `-${r.ref.oldStart} +${r.ref.newStart}` : ""} @@ ${r.hunk}`))
      .children(actions.map(a => h_flex().id(a.id).h(18).px(7).flex_none().items_center().rounded(5).cursor_pointer()
        .font_family(settings().ui_font ?? "Geist").text_size(11).text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(a.tooltip ?? a.label)
        .on_click((_e, cx) => a.run(cx)).child(a.label)));
  }

  row(t, r, width, live, m) {
    const half = Math.floor((width - 1) / 2);
    // A wrapped line makes its row a whole number of lines taller.
    const line = el => this.wrapping ? el.items_start() : el.h(m.row);
    if (r.file) return h_flex().h(m.head).w(width).flex_none().px(12).gap(10).items_center().bg(t.raised)
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.file.name || "(unnamed)"))
      .child(div().text_color(t.ansi2).child(`+${r.file.adds}`))
      .child(div().text_color(t.ansi1).child(`−${r.file.dels}`));
    if (r.hunk !== undefined) return this.hunkRow(t, r, live, m, width);
    if (r.one) return line(h_flex().w(width).flex_none()).child(this.side(t, r.one, width, this.pairs.get(r.one), m, live));
    const pair = r.a?.kind === "del" && r.b?.kind === "add";
    return line(h_flex().w(width).flex_none())
      .child(this.side(t, r.a, half, pair ? r.b : null, m, live))
      .child(div().w(1).flex_none().self_stretch().bg(t.border))
      .child(this.side(t, r.b, half, pair ? r.a : null, m, live));
  }

  // Moves to the next or previous hunk (dir 1 or -1), wrapping around.
  step(dir) {
    const rows = this.shown(), at = rows.map((r, i) => r.hunk !== undefined ? i : -1).filter(i => i >= 0);
    const handle = this.long ? this.vscroll : this.scroll;
    if (!at.length || !handle) return;
    const pos = at.indexOf(this.hunkAt);
    this.hunkAt = at[pos < 0 ? (dir > 0 ? 0 : at.length - 1) : (pos + dir + at.length) % at.length];
    handle.scroll_to_item(this.hunkAt);
  }

  // The hunk last stepped to, for actions drawn outside the list (long diffs).
  currentHunk() {
    return this.shown()[this.hunkAt]?.ref ?? null;
  }

  // Up to PLAIN_ROWS rows draw as a plain list, where hunk buttons can take clicks; virtual-list
  // rows can't hold handlers, so in longer diffs the stepped-to hunk's buttons go to the status bar.
  body(t, size) {
    const m = { ...this.metrics() };
    this.sideBySide = this.split && size.width >= SPLIT_MIN_WIDTH;
    const s = settings(), rows = this.shown();
    this.colorize(t);
    const plain = rows.length <= PLAIN_ROWS;
    // Herdr takes at most 10,000 per-row heights: past that, headers get the line height and one size fits all.
    const sized = rows.length <= 10000;
    m.head = sized ? m.row + 4 : m.row;
    const wrap = this.wrap;
    // Past Herdr's per-row height limit every row is one line high: lines are cut at the edge instead.
    this.wrapping = wrap && sized;
    const columns = this.sideBySide ? 2 : 1;
    // Each column fits the pane unless most lines need more, and is never cut below NARROWEST.
    const fit = Math.floor((size.width / columns - m.gutter - 24) / m.cw);
    const cols = Math.min(this.longest(), Math.max(fit, NARROWEST));
    const width = wrap ? Math.floor(size.width) : Math.max(size.width, columns * (cols * m.cw + m.gutter + 24) + columns - 1);
    const wrapCols = { one: colsFor(width, m), half: colsFor(Math.floor((width - 1) / 2), m) };
    const frame = div().relative().size_full().font_family(s.font_family).text_size(m.size);
    const list = plain
      ? v_flex().id("diff-rows").size_full().overflow_y_scroll().when(Boolean(this.scroll), el => el.track_scroll(this.scroll))
        .children(rows.map(r => this.row(t, r, width, true, m)))
      : v_virtual_list("diff-rows", rows.length, sized ? this.heights(rows, m, wrapCols) : m.row, i => String(i),
        range => rows.slice(range.start, range.end).map(r => this.row(t, r, width, false, m)))
        .when(Boolean(this.vscroll), el => el.track_scroll(this.vscroll))
        .when(Boolean(this.review), el => el.on_item_click((key, cx) => this.pickRow(rows[Number(key)], width, cx)))
        .h(Math.max(0, size.height)).w(width);
    this.long = !plain;
    const body = wrap ? div().absolute().inset_0().child(list)
      : div().id("diff-x").absolute().inset_0().overflow_x_scroll().child(div().id("diff-content").w(width).h_full()
        .when(Boolean(this.review) && !plain, el => el.on_mouse_down("left", e => { this.pressX = (e.local_position?.x ?? 0) / (settings().zoom || 1); }))
        .child(list));
    return frame.child(body).child(Scrollbar.vertical("diff-rows").absolute().inset_0());
  }

  // Per-row heights for the virtual list, worked out once per layout rather than on every render.
  heights(rows, m, cols) {
    const c = this.heightCache, key = `${m.row}|${m.head}|${this.wrapping}|${cols.one}|${cols.half}`;
    if (c?.rows === rows && c.key === key) return c.sizes;
    const sizes = rows.map(r => r.file || r.hunk !== undefined ? m.head : m.row * this.lineCount(r, cols));
    this.heightCache = { rows, key, sizes };
    return sizes;
  }

  totals() {
    return { adds: this.files.reduce((n, f) => n + f.adds, 0), dels: this.files.reduce((n, f) => n + f.dels, 0) };
  }

  layoutChips(t, onChange) {
    return h_flex().gap(2).items_center()
      .child(toggle(t, "diff-wrap", "mods/viewer/wrap.svg", "Word wrap", this.wrap, cx => { this.wrap = !this.wrap; setPref("diff.wrap", this.wrap); onChange?.(); cx.notify(); }))
      .child(sep(t).mx(4))
      .child(segmented(this, t, {
        id: "diff-layout", size: "bar", current: this.split ? "split" : "unified",
        items: [{ key: "split", label: "Side by side" }, { key: "unified", label: "Unified" }],
        onSelect: (key, cx) => { this.split = key === "split"; setPref("diff.split", this.split); onChange?.(); cx.notify(); },
      }));
  }
}

export const splitPreference = () => pref("diff.split", true);
export const wrapPreference = () => pref("diff.wrap", true);

// A .diff or .patch file.
export class DiffKind {
  constructor(v) {
    this.v = v;
  }

  async load(cx) {
    try {
      const text = await readTextFile(this.v.path, { on: this.v.on });
      if (text === null) throw new Error("This file is no longer available");
      this.bytes = text.length;
      const parsed = parseDiff(text);
      if (!parsed.files.length) throw new Error("No changes found in this file");
      this.view = new DiffView(parsed, { split: splitPreference() });
    } catch (e) {
      this.error = String(e?.message ?? e);
    } finally {
      cx.notify();
    }
  }

  body(t) {
    if (this.error) return message(t, "Can't show this diff", this.error);
    if (!this.view) return message(t, "Loading…");
    return this.view.body(t, this.v.size);
  }

  status(t) {
    const left = [div().child("Diff")];
    if (this.view) {
      const { adds, dels } = this.view.totals(), n = this.view.files.length;
      left.push(div().child(`${n} file${n === 1 ? "" : "s"}`),
        h_flex().gap(6).child(div().text_color(t.ansi2).child(`+${adds}`)).child(div().text_color(t.ansi1).child(`−${dels}`)));
    }
    if (this.bytes != null) left.push(div().child(fmtBytes(this.bytes)));
    const right = [];
    if (this.view) right.push(this.view.layoutChips(t), sep(t));
    right.push(chip(t, "diff-text", "Edit as text", cx => this.v.switchKind("text", cx)), sep(t));
    return { left, right };
  }
}
