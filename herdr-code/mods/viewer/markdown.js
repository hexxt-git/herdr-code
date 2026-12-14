// Markdown, edited the way Notion does it: a column of blocks, each its own text field, so a click
// puts the caret where it lands. Blocks with inline markup (links, bold, `code`) show formatted until
// focused. "/" opens the block menu, Markdown prefixes ("# ", "- ", "[] ", "> ", "```", "---") convert
// a paragraph as you type, the gutter's + adds a block and its handle drags the block.
// "Source" shows the raw file in the code editor.
//
// A key reaches on_key_down without our knowing whether the field has acted on it yet, so changes are
// interpreted a tick later, once both the key (lastKey) and the field's new text are known: Enter
// splits at the newline the field inserted, Backspace merges only if the text stayed the same, and
// arrows leave the block only if the caret couldn't move.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, TextareaState, Textarea, InputState, Input, ScrollHandle, Popup } from "gpui-base";
import { exec, settings, theme, home, notify } from "herdr";
import { exists } from "fs/promises";
import { TextKind } from "./text.js";
import { sep, message, look, menuPanel, menuRow, cacheFor, extOf, pref, setPref } from "./util.js";
import { languageFor } from "./lang.js";
import { Entrance, popIn, segmented } from "./motion.js";
import { parse, serialize, block, LIST, TEXTUAL, numberOf, toMarkdown } from "./mdblocks.js";
import { copyText, imageSize, openPath } from "./sys.js";

const I = name => `mods/viewer/icons/${name}.svg`;
// hint: the Markdown that makes the same block as you type.
const TYPES = [
  { type: "p", label: "Text", icon: I("type"), words: "text paragraph plain" },
  { type: "h", level: 1, label: "Heading 1", hint: "#", icon: I("heading-1"), words: "h1 heading title" },
  { type: "h", level: 2, label: "Heading 2", hint: "##", icon: I("heading-2"), words: "h2 heading subtitle" },
  { type: "h", level: 3, label: "Heading 3", hint: "###", icon: I("heading-3"), words: "h3 heading" },
  { type: "bullet", label: "Bulleted list", hint: "-", icon: I("list"), words: "bullet list unordered ul" },
  { type: "number", label: "Numbered list", hint: "1.", icon: I("list-ordered"), words: "number numbered ordered ol list" },
  { type: "todo", label: "To-do", hint: "[]", icon: I("square-check"), words: "todo task checkbox check" },
  { type: "quote", label: "Quote", hint: ">", icon: I("quote"), words: "quote blockquote citation" },
  { type: "code", label: "Code", hint: "```", icon: I("code"), words: "code snippet fence" },
  { type: "divider", label: "Divider", hint: "---", icon: I("minus"), words: "divider rule line hr separator" },
];
const SHORTCUTS = [
  [/^#\s/, { type: "h", level: 1 }], [/^##\s/, { type: "h", level: 2 }], [/^###\s/, { type: "h", level: 3 }],
  [/^[-*+]\s\[\s?\]\s/, { type: "todo", checked: false }], [/^\[\s?\]\s/, { type: "todo", checked: false }], [/^\[x\]\s/i, { type: "todo", checked: true }],
  [/^[-*+]\s/, { type: "bullet" }], [/^1[.)]\s/, { type: "number" }], [/^>\s/, { type: "quote" }],
];
const GUTTER = 52;
const CODE_MARGIN = 4;
const EDITABLE = [...TEXTUAL, "raw"];
const MARKUP = /(\*\*|__|`|~~|!?\[[^\]]*\]\(|<\/?[a-z]|https?:\/\/|(^|[\s(])[*_][^\s*_][^*_]*[*_](?=[\s).,!?:;]|$))/i;

const style = b => b.type === "h"
  ? [{ size: 30, line: 40, weight: "bold", top: 22 }, { size: 23, line: 32, weight: "semibold", top: 18 }, { size: 19, line: 28, weight: "semibold", top: 12 }][Math.min(b.level, 4) - 1]
    ?? { size: 16, line: 26, weight: "semibold", top: 8 }
  : { size: 15, line: 25, weight: null, top: 0 };
const weigh = (el, w) => w === "bold" ? el.font_bold() : w === "semibold" ? el.font_semibold() : el;
const lines = s => s.match(/\n/g)?.length ?? 0;
const IMAGE = /^!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)$/;

// A GitHub pipe table: { rows: [header, ...body], align: ["", "right", "center", ...] }, or null.
const splitRow = line => {
  const cells = [];
  let cur = "";
  const s = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") { cur += "\\|"; i++; continue; }
    if (s[i] === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
};
export function parseTable(text) {
  const lines = text.split("\n").filter(l => l.trim());
  if (lines.length < 2 || !lines[0].includes("|") || !/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[1])) return null;
  const head = splitRow(lines[0]);
  const align = splitRow(lines[1]).map(s => s.startsWith(":") && s.endsWith(":") ? "center" : s.endsWith(":") ? "right" : s.startsWith(":") ? "left" : "");
  const rows = [head, ...lines.slice(2).map(splitRow)].map(r => head.map((_, c) => r[c] ?? ""));
  while (align.length < head.length) align.push("");
  return { rows, align: align.slice(0, head.length) };
}
export function writeTable({ rows, align }) {
  const esc = s => s.replace(/(?<!\\)\|/g, "\\|");
  const widths = rows[0].map((_, c) => Math.max(3, ...rows.map(r => esc(r[c] ?? "").length)));
  const line = r => `| ${r.map((x, c) => esc(x ?? "").padEnd(widths[c])).join(" | ")} |`;
  const rule = `| ${widths.map((w, c) => {
    const a = align[c];
    return a === "center" ? `:${"-".repeat(w - 2)}:` : a === "right" ? `${"-".repeat(w - 1)}:` : a === "left" ? `:${"-".repeat(w - 1)}` : "-".repeat(w);
  }).join(" | ")} |`;
  return [line(rows[0]), rule, ...rows.slice(1).map(line)].join("\n");
}

export class MarkdownKind extends TextKind {
  constructor(v) {
    super(v);
    this.wrap = true;
    this.mode = pref("markdown.mode", "write") === "source" ? "source" : "write";
    this.fields = new Map();
    this.codes = new Map();
    this.active = null;
    this.menu = null;
    this.hover = null;
    this.drag = null;
    this.lastKey = null;
    this.scroll = ScrollHandle.new();
    this.folded = new Set();
    this.outline = pref("markdown.outline", false);
  }

  // Blocks under a folded heading, up to the next heading of the same or a higher level.
  hidden() {
    const out = new Set();
    let fold = null;
    for (const b of this.blocks) {
      if (b.type === "h" && fold !== null && b.level <= fold) fold = null;
      if (fold !== null) out.add(b.id);
      if (b.type === "h" && fold === null && this.folded.has(b.id)) fold = b.level;
    }
    return out;
  }

  toggleFold(b, cx) {
    if (this.folded.has(b.id)) this.folded.delete(b.id); else this.folded.add(b.id);
    cx.notify();
  }

  // Shows the block at this index: unfolds what hides it and scrolls it into view.
  reveal(id, cx) {
    let i = this.index(id);
    while (this.hidden().has(id)) {
      for (let j = i - 1; j >= 0; j--) if (this.blocks[j].type === "h" && this.folded.has(this.blocks[j].id)) { this.folded.delete(this.blocks[j].id); break; }
    }
    i = this.visibleIndex(id);
    if (i >= 0) this.scroll.scroll_to_item(i);
    cx.notify();
  }

  visibleIndex(id) {
    const hidden = this.hidden();
    return this.blocks.filter(b => !hidden.has(b.id)).findIndex(b => b.id === id);
  }

  get menu() { return this._menu ?? null; }
  set menu(m) {
    if (!m) this.endQuery();
    this._menu = m;
  }

  // ---- document and per-block state ----

  makeState(text) {
    super.makeState(text);
    this.loadDoc(text);
  }

  loadDoc(text) {
    for (const s of [...this.fields.values(), ...this.codes.values()]) s.release();
    this.fields.clear();
    this.codes.clear();
    this.doc = parse(text);
    if (!this.doc.blocks.length) this.doc.blocks.push(block("p"));
    for (const b of this.doc.blocks) this.prepare(b);
    this.active = null;
    this.menu = null;
    // The first undo step must be the document as loaded, so base starts there, not at the first edit.
    if (!this.restoring) { this.undos = []; this.redos = []; this.base = { text: serialize(this.doc), active: -1, at: "end" }; this.burst = false; }
  }

  // Native state for a block: a text field, or the code editor for code. Created in handlers only.
  prepare(b) {
    if (b.type === "code") {
      this.fields.get(b.id)?.release();
      this.fields.delete(b.id);
      return this.codeState(b);
    }
    this.codes.get(b.id)?.release();
    this.codes.delete(b.id);
    if (!EDITABLE.includes(b.type)) {
      this.fields.get(b.id)?.release();
      this.fields.delete(b.id);
      return null;
    }
    let st = this.fields.get(b.id);
    if (st) return st;
    st = TextareaState.new({ value: b.text });
    st.set_auto_grow(1, 2000);
    st.set_soft_wrap(true);
    st.on("change", (_e, cx) => this.typed(b, st, cx));
    // A field taking the keyboard back (a click into text) ends any open menu.
    st.on("focus", (_e, cx) => {
      if (this.active === b.id && !this.menu) return;
      this.active = b.id;
      this.menu = null;
      cx.notify();
    });
    st.on("blur", (_e, cx) => this.later(cx, () => {
      if (this.active === b.id && this.fields.get(b.id) === st && this.menu?.id !== b.id) this.active = null;
    }));
    this.fields.set(b.id, st);
    return st;
  }

  codeState(b) {
    if (this.codes.has(b.id)) return this.codes.get(b.id);
    const t = theme(), s = settings();
    const lang = b.lang ? languageFor(`x.${b.lang}`)[0] : "txt";
    const st = EditorState.new({ language: lang === "txt" ? (b.lang || "txt") : lang, value: b.text, font_family: s.font_family, font_size: s.font_size,
      line_numbers: false, folding: false, soft_wrap: true,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, boolean: t.ansi1 } });
    st.on("change", (_e, cx) => { b.text = st.value(); this.touch(b, cx); });
    st.on("focus", (_e, cx) => { if (this.active !== b.id) { this.active = b.id; this.menu = null; cx.notify(); } });
    this.codes.set(b.id, st);
    return st;
  }

  forget(b) {
    this.fields.get(b.id)?.release();
    this.codes.get(b.id)?.release();
    this.fields.delete(b.id);
    this.codes.delete(b.id);
  }

  // Changes a block's text and its field together; the field's own change event then sees no difference.
  setText(b, text) {
    b.text = text;
    const st = this.fields.get(b.id);
    if (st && st.value() !== text) st.set_value(text);
  }

  currentText() {
    return this.mode === "write" && this.doc ? serialize(this.doc) : this.state.value();
  }

  replaceText(text) {
    super.replaceText(text);
    this.loadDoc(text);
  }

  focusTarget() {
    if (this.mode === "source") return this.state;
    return this.fields.get(this.active) ?? this.codes.get(this.active) ?? null;
  }

  close() {
    super.close();
    this.endQuery();
    for (const s of [...this.fields.values(), ...this.codes.values()]) s.release();
  }

  get blocks() { return this.doc.blocks; }
  find(id) { return this.blocks.find(b => b.id === id); }
  index(id) { return this.blocks.findIndex(b => b.id === id); }

  touch(b, cx) {
    if (b) b.edited = true;
    this.record(cx);
    this.changed(cx);
  }

  // ---- undo: whole-document steps; a burst of typing is one step, each structural change another ----

  snapshot() {
    const st = this.fields.get(this.active);
    return { text: serialize(this.doc), active: this.index(this.active), at: st ? st.selected_range().end : "end" };
  }

  record(cx) {
    if (this.restoring) return;
    this.base ??= this.snapshot();
    if (!this.burst) {
      this.undos.push(this.base);
      if (this.undos.length > 200) this.undos.shift();
      this.redos = [];
      this.burst = true;
    }
    this.burstAt = Date.now();
    cx.timer.after(700, () => {
      if (this.burst && Date.now() - this.burstAt >= 650) this.settle();
    });
  }

  // Ends the current burst; called before a structural change so it gets a step of its own.
  settle() {
    this.burst = false;
    this.base = this.snapshot();
  }

  undo(cx, redo = false) {
    if (this.burst) this.settle();
    const from = redo ? this.redos : this.undos, to = redo ? this.undos : this.redos;
    const snap = from.pop();
    if (!snap) return;
    to.push(this.snapshot());
    this.restoring = true;
    this.loadDoc(snap.text);
    this.base = snap;
    this.restoring = false;
    this.changed(cx);
    const b = this.blocks[Math.min(snap.active, this.blocks.length - 1)];
    if (b && snap.active >= 0) this.activate(b.id, snap.at, cx);
  }

  later(cx, fn) {
    cx.timer.after(1, cx => { fn(cx); cx.notify(); });
  }

  insertAfter(ref, b) {
    const i = ref ? this.index(ref.id) : this.blocks.length - 1;
    this.blocks.splice(i + 1, 0, b);
    this.prepare(b);
    return b;
  }

  activate(id, at, cx) {
    this.ensureKeys(cx);
    this.selbar = null;
    const b = this.find(id);
    if (this.menu && this.menu.id !== id) this.menu = null;
    this.active = b ? id : null;
    if (!b) { this.v.focus.focus(); cx.notify(); return; }
    const st = this.prepare(b);
    if (!st) { this.v.focus.focus(); cx.notify(); return; }
    st.focus();
    if (b.type !== "code") {
      const pos = at === "end" || at == null ? b.text.length : Math.max(0, Math.min(at, b.text.length));
      st.set_selected_range({ start: pos, end: pos });
    }
    cx.notify();
  }

  // ---- editing ----

  typed(b, st, cx) {
    this.selbar = null;
    const v = st.value();
    if (v === b.text || this.fields.get(b.id) !== st) return;
    const prev = b.text;
    b.text = v;
    this.touch(b, cx);
    this.later(cx, cx => this.interpret(b, prev, v, cx));
  }

  interpret(b, prev, v, cx) {
    const key = this.lastKey;
    if (!this.find(b.id)) return;
    // Keys typed faster than this tick: only the newest change is interpreted, the slash menu always.
    if (!b.text.startsWith("/") && this.dismissed === b.id) this.dismissed = null;
    if (b.text !== v) {
      if (b.type === "p" && !this.menu && this.dismissed !== b.id && /^\/[^\s/]*$/.test(b.text)) this.openMenu({ id: b.id, kind: "slash", query: b.text.slice(1).toLowerCase(), index: 0 });
      return;
    }
    // Enter: the field inserted one newline; split the block there (Shift+Enter keeps a line break).
    if (b.type !== "raw" && key !== "shift-enter" && v.length === prev.length + 1 && lines(v) === lines(prev) + 1) {
      let at = 0;
      while (at < prev.length && v[at] === prev[at]) at++;
      if (v[at] === "\n") {
        this.lastKey = null;
        this.setText(b, prev);
        if (this.menu?.id === b.id) return this.pickMenu(cx);
        return this.enter(b, at, cx);
      }
    }
    // A URL pasted over selected words links them: [words](url).
    {
      let p = 0, s = 0;
      while (p < prev.length && p < v.length && prev[p] === v[p]) p++;
      while (s < prev.length - p && s < v.length - p && prev[prev.length - 1 - s] === v[v.length - 1 - s]) s++;
      const removed = prev.slice(p, prev.length - s), inserted = v.slice(p, v.length - s);
      if (removed && !removed.includes("\n") && /^(https?:\/\/|mailto:)\S+$/.test(inserted)) {
        const link = `[${removed}](${inserted})`;
        this.setText(b, v.slice(0, p) + link + v.slice(v.length - s));
        this.touch(b, cx);
        const caret = p + link.length;
        this.fields.get(b.id)?.set_selected_range({ start: caret, end: caret });
        return;
      }
    }
    // Tab in a list indents (handled on the key); undo any whitespace the field typed for it.
    if ((key === "tab" || key === "shift-tab") && v.length > prev.length && /^[\t ]+$/.test(v.slice(this.diffStart(prev, v), this.diffStart(prev, v) + v.length - prev.length))) {
      const at = this.diffStart(prev, v);
      this.setText(b, prev);
      this.fields.get(b.id)?.set_selected_range({ start: at, end: at });
      return;
    }
    if (b.type === "p") {
      if (!this.menu && this.dismissed !== b.id && /^\/[^\s/]*$/.test(v)) return this.openMenu({ id: b.id, kind: "slash", query: v.slice(1).toLowerCase(), index: 0 });
      if (this.menu?.kind === "slash" && this.menu.id === b.id) this.menu = null;
      if (/^(```|~~~)\S*$/.test(v)) return this.convert(b, { type: "code", lang: v.slice(3).trim() }, cx, "");
      if (/^(---|\*\*\*|___)$/.test(v)) return this.convert(b, { type: "divider" }, cx, "");
      for (const [re, fields] of SHORTCUTS) if (re.test(v)) return this.convert(b, fields, cx, v.replace(re, ""), 0);
    } else if (b.type === "bullet" && /^\[\s?\]\s/.test(v)) {
      return this.convert(b, { type: "todo", checked: false }, cx, v.replace(/^\[\s?\]\s/, ""), 0);
    }
  }

  // ↑/↓ in a block's field (bound in ensureKeys, which takes them from the field). The caret moves
  // a line within the block, or to the neighbouring block from its first or last line. Wrapped
  // lines are estimated from the column width, since the field doesn't report its layout.
  arrow(dir, b, cx) {
    const st = this.fields.get(b.id);
    if (!st || this.menu) return;
    const text = st.value(), at = st.selected_range().end;
    const cols = Math.max(12, Math.floor(this.textWidth(b) / (style(b).size * 0.53)));
    // Visual rows as [start, end) offsets.
    const rows = [];
    let start = 0;
    for (const line of text.split("\n")) {
      for (let o = 0; o < Math.max(1, line.length); o += cols) rows.push([start + o, start + Math.min(line.length, o + cols)]);
      start += line.length + 1;
    }
    let r = rows.findIndex(([s, e], i) => at >= s && (at < e || at === e && (i === rows.length - 1 || rows[i + 1][0] > e)));
    if (r < 0) r = rows.length - 1;
    const next = r + (dir === "up" ? -1 : 1);
    if (next < 0 || next >= rows.length) {
      const target = this.blocks[this.index(b.id) + (dir === "up" ? -1 : 1)];
      if (target) this.activate(target.id, dir === "up" ? "end" : 0, cx);
      else st.set_selected_range(dir === "up" ? { start: 0, end: 0 } : { start: text.length, end: text.length });
      return;
    }
    const pos = Math.min(rows[next][0] + (at - rows[r][0]), rows[next][1]);
    st.set_selected_range({ start: pos, end: pos });
  }

  textWidth(b) {
    // Mirrors body(): a column of at most 900 + 2 gutters, padded, whose rows start with the gutter.
    const room = this.v.size.width - (this.outline && this.v.size.width >= 760 ? 220 : 0);
    const pad = room < 760 ? 8 : GUTTER;
    const column = Math.max(160, Math.min(900 + GUTTER * 2, room) - pad * 2 - GUTTER);
    return column - (LIST.includes(b.type) ? 26 + b.indent * 26 : 0) - (b.type === "quote" ? 28 : 0);
  }

  // App-wide bindings, scoped to a markdown block's field; registered after the field's own
  // bindings, so they're tried first.
  ensureKeys(cx) {
    if (globalThis.__markdownKeys2) return;
    globalThis.__markdownKeys2 = true;
    cx.bind_keys([
      { keystroke: "up", action: "markdown-up", context: "MdField > Input" },
      { keystroke: "down", action: "markdown-down", context: "MdField > Input" },
      { keystroke: "cmd-z", action: "markdown-undo", context: "MdField > Input" },
      { keystroke: "cmd-shift-z", action: "markdown-redo", context: "MdField > Input" },
    ]);
  }

  diffStart(a, b) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return i;
  }

  step() {
    if (this.burst) this.settle();
  }

  enter(b, at, cx) {
    this.step();
    const text = b.text;
    if (LIST.includes(b.type) && text.trim() === "") {
      if (b.indent > 0) { b.indent--; this.touch(b, cx); return this.activate(b.id, 0, cx); }
      return this.convert(b, { type: "p" }, cx, "", 0);
    }
    // Enter at the start of a non-empty block opens an empty one above, as Notion does.
    if (at === 0 && text) {
      const above = block(LIST.includes(b.type) ? b.type : "p", { indent: LIST.includes(b.type) ? b.indent : 0, checked: false });
      this.blocks.splice(this.index(b.id), 0, above);
      this.prepare(above);
      this.touch(above, cx);
      return this.activate(b.id, 0, cx);
    }
    this.setText(b, text.slice(0, at));
    this.touch(b, cx);
    const next = this.insertAfter(b, block(LIST.includes(b.type) ? b.type : "p", { text: text.slice(at), indent: LIST.includes(b.type) ? b.indent : 0, checked: false }));
    this.touch(next, cx);
    this.activate(next.id, 0, cx);
  }

  convert(b, fields, cx, text = b.text, at = "end") {
    this.step();
    Object.assign(b, { level: undefined, checked: undefined, ...fields });
    if (!LIST.includes(b.type)) b.indent = 0;
    if (b.type === "code") b.lang ??= "";
    this.forget(b);
    b.text = text;
    this.prepare(b);
    this.menu = null;
    this.touch(b, cx);
    if (b.type === "divider") {
      const next = this.blocks[this.index(b.id) + 1];
      const target = next && EDITABLE.includes(next.type) ? next : this.insertAfter(b, block("p"));
      return this.activate(target.id, 0, cx);
    }
    this.activate(b.id, at, cx);
  }

  // Backspace at the very start: a styled block turns into text; text joins the block above.
  backspace(b, cx) {
    this.step();
    if (b.type !== "p" && b.type !== "raw") {
      if (LIST.includes(b.type) && b.indent > 0) { b.indent--; this.touch(b, cx); return this.activate(b.id, 0, cx); }
      return this.convert(b, { type: "p" }, cx, b.text, 0);
    }
    const i = this.index(b.id), prev = this.blocks[i - 1];
    if (!prev) return;
    if (prev.type === "divider") { this.remove(prev, cx); return this.activate(b.id, 0, cx); }
    if (!EDITABLE.includes(prev.type)) {
      if (!b.text) this.remove(b, cx);
      return this.activate(prev.id, "end", cx);
    }
    const join = prev.text.length;
    this.setText(prev, prev.text + b.text);
    this.touch(prev, cx);
    this.remove(b, cx);
    this.activate(prev.id, join, cx);
  }

  // Delete at the very end pulls the next block's text up.
  forwardDelete(b, cx) {
    this.step();
    const next = this.blocks[this.index(b.id) + 1];
    if (!next) return;
    if (next.type === "divider") return this.remove(next, cx);
    if (!EDITABLE.includes(next.type)) return;
    const join = b.text.length;
    this.setText(b, b.text + next.text);
    this.touch(b, cx);
    this.remove(next, cx);
    this.activate(b.id, join, cx);
  }

  remove(b, cx) {
    const i = this.index(b.id);
    if (i < 0) return;
    this.blocks.splice(i, 1);
    this.forget(b);
    if (this.active === b.id) this.active = null;
    if (this.menu?.id === b.id) this.menu = null;
    if (!this.blocks.length) this.insertAfter(null, block("p"));
    this.touch(null, cx);
  }

  move(b, to, cx) {
    this.step();
    const from = this.index(b.id);
    if (from < 0 || to < 0 || to > this.blocks.length || to === from || to === from + 1) return;
    this.blocks.splice(from, 1);
    this.blocks.splice(to > from ? to - 1 : to, 0, b);
    b.blank = null;
    this.touch(b, cx);
  }

  act(b, action, cx) {
    this.step();
    const i = this.index(b.id);
    this.menu = null;
    if (action === "delete") {
      const neighbour = this.blocks[i - 1] ?? this.blocks[i + 1];
      this.remove(b, cx);
      if (neighbour) this.activate(neighbour.id, "end", cx);
    } else if (action === "duplicate") {
      const copy = this.insertAfter(b, block(b.type, { text: b.text, level: b.level, indent: b.indent, checked: b.checked, lang: b.lang }));
      this.touch(copy, cx);
    } else if (action === "up" && i > 0) this.move(b, i - 1, cx);
    else if (action === "down" && i < this.blocks.length - 1) this.move(b, i + 2, cx);
    if (action !== "delete") this.activate(b.id, "end", cx);
    cx.notify();
  }

  menuItems() {
    if (!this.menu) return [];
    const q = this.menu.query;
    return TYPES.filter(x => !q || `${x.label} ${x.words}`.toLowerCase().includes(q));
  }

  clampMenu() {
    const n = this.menuItems().length;
    if (this.menu) this.menu.index = n ? Math.max(0, Math.min(this.menu.index, n - 1)) : 0;
  }

  pickMenu(cx, item = this.menuItems()[this.menu?.index ?? 0]) {
    const b = this.find(this.menu?.id);
    const kind = this.menu?.kind;
    this.menu = null;
    if (!b || !item) { cx.notify(); return; }
    const text = kind === "slash" ? "" : b.text;
    this.convert(b, { type: item.type, level: item.level, checked: item.type === "todo" ? false : undefined }, cx, text, kind === "slash" ? 0 : "end");
  }

  addBelow(b, cx) {
    this.step();
    const next = this.insertAfter(b, block("p"));
    this.touch(next, cx);
    this.activate(next.id, 0, cx);
    this.setText(next, "/");
    this.openMenu({ id: next.id, kind: "slash", query: "", index: 0 });
  }

  setMode(mode, cx) {
    if (mode === this.mode) return;
    if (mode === "source") this.state.set_value(serialize(this.doc));
    else this.loadDoc(this.state.value());
    this.mode = mode;
    setPref("markdown.mode", mode);
    if (mode === "source") this.state.focus();
    else this.v.focus.focus();
    cx.notify();
  }

  key(e, cx) {
    if (this.mode !== "write") return;
    const k = e.keystroke;
    this.lastKey = k;
    if (this.cell) {
      if (k === "tab" || k === "shift-tab") { this.moveCell(k === "tab" ? 1 : -1, cx); cx.stop_propagation?.(); return; }
      if (k === "escape") { this.cell.state.release(); this.cell = null; cx.notify(); return; }
      return;
    }
    const b = this.find(this.active), st = b ? this.fields.get(b.id) : null;
    if (this.menu) {
      const n = this.menuItems().length;
      if (this.menu.kind === "slash" && !["up", "down", "enter", "tab", "escape"].includes(k)) return;
      cx.stop_propagation();
      if (k === "down" || k === "up") this.menu.index = (this.menu.index + (k === "down" ? 1 : n - 1)) % Math.max(1, n);
      else if (k === "enter" || k === "tab") this.later(cx, cx => this.pickMenu(cx));
      else if (k === "escape") { if (this.menu.kind === "slash") this.dismissed = this.menu.id; this.closeMenu(cx); }
      else if (this.menu.kind === "slash") return;
      cx.notify();
      return;
    }
    if (k === "escape") { cx.stop_propagation(); this.active = null; this.selbar = null; this.v.focus.focus(); cx.notify(); return; }
    if (k === "cmd-z" || k === "cmd-shift-z") { cx.stop_propagation(); return this.later(cx, cx => this.undo(cx, k === "cmd-shift-z")); }
    if (!b) return;
    if (b.type === "divider" && (k === "backspace" || k === "delete")) { this.later(cx, cx => this.act(b, "delete", cx)); return; }
    if (!st) return;
    const value = st.value(), sel = st.selected_range(), collapsed = sel.start === sel.end;
    if (k === "backspace" && collapsed && sel.start === 0) {
      this.later(cx, cx => { if (this.fields.get(b.id) === st && st.value() === value) this.backspace(b, cx); });
      return;
    }
    if (k === "delete" && collapsed && sel.end === value.length) {
      this.later(cx, cx => { if (this.fields.get(b.id) === st && st.value() === value) this.forwardDelete(b, cx); });
      return;
    }
    if ((k === "tab" || k === "shift-tab") && LIST.includes(b.type)) {
      cx.stop_propagation();
      const indent = Math.max(0, Math.min(6, b.indent + (k === "tab" ? 1 : -1)));
      this.later(cx, cx => { b.indent = indent; this.touch(b, cx); });
      return;
    }
    const format = { "cmd-i": "italic", "cmd-e": "code", "cmd-k": "link", "cmd-shift-x": "strike" }[k];
    if (format) { cx.stop_propagation(); return this.format(format, cx); }
  }

  // Wraps the active field's selection in Markdown, or unwraps it when it's already wrapped.
  // Bold arrives as a command (⌘B is bound to it in keys.json, since it otherwise folds the sidebar).
  format(kind, cx) {
    const b = this.find(this.active), st = b && this.fields.get(b.id);
    if (!st) return;
    const value = st.value(), { start, end } = st.selected_range(), sel = value.slice(start, end);
    this.step();
    if (kind === "link") {
      const text = `[${sel || "link"}]()`;
      st.replace(text);
      const caret = start + text.length - 1;
      return this.later(cx, () => st.set_selected_range({ start: caret, end: caret }));
    }
    const mark = { bold: "**", italic: "*", code: "`", strike: "~~" }[kind];
    if (value.slice(start - mark.length, start) === mark && value.slice(end, end + mark.length) === mark) {
      st.set_selected_range({ start: start - mark.length, end: end + mark.length });
      st.replace(sel);
      return this.later(cx, () => st.set_selected_range({ start: start - mark.length, end: end - mark.length }));
    }
    st.replace(`${mark}${sel}${mark}`);
    this.later(cx, () => st.set_selected_range(sel ? { start: start + mark.length, end: end + mark.length } : { start: start + mark.length, end: start + mark.length }));
  }

  command(c, cx) {
    if (["bold", "italic", "code", "link", "strike"].includes(c)) return this.format(c, cx);
    if (c === "outline") { this.outline = !this.outline; setPref("markdown.outline", this.outline); cx.notify(); return; }
    if (c === "undo") return this.undo(cx);
    if (c === "redo") return this.undo(cx, true);
    super.command(c, cx);
  }

  // After a mouse-up in a field: a real selection shows the small formatting bar above the block.
  checkSelection(b, cx) {
    this.later(cx, () => {
      const st = this.fields.get(b.id);
      const r = st?.selected_range();
      this.selbar = r && r.start !== r.end && this.active === b.id ? b.id : null;
      if (!this.selbar) return;
      // Over the selection's start, estimated from its column; the field reports no positions.
      const text = st.value(), lineStart = text.lastIndexOf("\n", r.start - 1) + 1;
      const width = this.textWidth(b), cw = style(b).size * 0.53;
      const x = ((r.start - lineStart) * cw) % Math.max(1, width);
      this.selbarX = Math.max(0, Math.min(width - 150, x - 20));
    });
  }

  selectionBar(t) {
    const l = look(t);
    const button = (id, icon, label, kind) => div().id(`fmt-${id}`).size(26).flex_none().rounded(7).flex().items_center().justify_center()
      .cursor_pointer().text_color(l.text).hover(s => s.bg(l.hover)).tooltip(label).accessibility_label(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.format(kind, cx); this.selbar = null; })
      .child(svg(`mods/viewer/icons/${icon}.svg`).size(14));
    return h_flex().id("md-selbar").absolute().top(-36).left(GUTTER + (this.selbarX ?? 0)).p(3).gap(1).rounded(10).bg(l.panel).border_1().border_color(l.line).shadow_lg()
      .child(button("bold", "bold", "Bold (⌘B)", "bold"))
      .child(button("italic", "italic", "Italic (⌘I)", "italic"))
      .child(button("strike", "minus", "Strikethrough (⌘⇧X)", "strike"))
      .child(button("code", "code", "Code (⌘E)", "code"))
      .child(div().w(1).h(16).mx(2).bg(l.divider))
      .child(button("link", "link", "Link (⌘K)", "link"));
  }

  // ---- drawing ----

  menuView(t) {
    const items = this.menuItems();
    const rows = [];
    items.forEach((x, i) => {
      rows.push(menuRow(t, { id: `menu-${i}`, icon: x.icon, label: x.label, hint: x.hint, danger: x.danger, selected: i === this.menu.index,
        onClick: cx => { this.menu.index = i; this.pickMenu(cx); } }));
    });
    if (!items.length) rows.push(div().px(9).py(7).text_color(look(t).hint).child("No matching blocks"));
    return popIn(div().id("block-menu-in"), this.menuFade).mt(4).flex_none()
      .child(menuPanel(t, "block-menu", rows, 240).max_h(360).overflow_y_scrollbar());
  }

  // A multi-line field keeps the arrow keys, so while a menu is open something else holds the
  // keyboard: for "/" a single-line input drawn in the block's place (it lets arrows, Enter and
  // Escape through to the view).
  openMenu(menu) {
    this.endQuery();
    this.menu = menu;
    this.clampMenu();
    const b = this.find(menu.id);
    if (menu.kind !== "slash" || !b) return this.v.focus.focus();
    const q = InputState.new({ value: b.text });
    q.on("change", (_e, cx) => this.queryChanged(q, cx));
    q.on("submit", (_e, cx) => { if (this.query === q) this.later(cx, cx => this.pickMenu(cx)); });
    this.query = q;
    q.focus();
    q.set_selected_range({ start: b.text.length, end: b.text.length });
  }

  endQuery() {
    this.query?.release();
    this.query = null;
  }

  closeMenu(cx, refocus = true) {
    const b = this.find(this.menu?.id);
    this.menu = null;
    this.endQuery();
    if (refocus && b) this.activate(b.id, "end", cx);
  }

  queryChanged(q, cx) {
    const b = this.find(this.menu?.id);
    if (this.query !== q || !b) return;
    const v = q.value();
    this.setText(b, v);
    this.touch(b, cx);
    if (!v.startsWith("/") || /\s/.test(v)) return this.later(cx, cx => this.closeMenu(cx));
    this.menu.query = v.slice(1).toLowerCase();
    this.menu.index = 0;
    this.clampMenu();
  }

  marker(b, i, t, st) {
    const box = div().w(26).h(st.line).flex_none().flex().items_center();
    if (b.type === "bullet") return box.justify_center().child(div().size(b.indent % 3 === 1 ? 6 : 5).rounded(b.indent % 3 === 2 ? 1 : 3)
      .when(b.indent % 3 === 1, el => el.border_1().border_color(t.foreground)).when(b.indent % 3 !== 1, el => el.bg(t.foreground)));
    if (b.type === "number") return box.justify_end().pr(6).text_size(st.size).text_color(t.foreground).child(`${numberOf(this.blocks, i)}.`);
    if (b.type === "todo") return box.justify_center().child(div().id(`check-${b.id}`).size(16).rounded(4).cursor_pointer()
      .flex().items_center().justify_center()
      .when(b.checked, el => el.bg(t.accent).text_color(t.accent_foreground))
      .when(!b.checked, el => el.border_1().border_color(t.muted).hover(s => s.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .accessibility_label(`${b.text.replace(/[*_`~]/g, "") || "To-do"}, ${b.checked ? "done" : "not done"}`)
      .on_click((_e, cx) => { cx.stop_propagation(); b.checked = !b.checked; this.touch(b, cx); })
      .when(b.checked, el => el.child(svg("mods/viewer/check.svg").size(11))));
    return null;
  }

  placeholder(b) {
    if (b.type === "h") return `Heading ${b.level}`;
    if (LIST.includes(b.type)) return "List";
    if (b.type === "quote") return "Empty quote";
    return "Write, or type '/' for commands";
  }

  // A paragraph that is only ![alt](path) shows the picture. image() reads from the app's home, so a
  // local file is copied into the cache first; web images stay as text.
  picture(ref) {
    this.pictures ??= new Map();
    if (this.pictures.has(ref)) return this.pictures.get(ref);
    const entry = {};
    this.pictures.set(ref, entry);
    if (/^[a-z][\w+.-]*:/i.test(ref) && !ref.startsWith("file:")) { entry.error = true; return entry; }
    const dir = this.v.path.slice(0, this.v.path.lastIndexOf("/"));
    const abs = decodeURI(ref.replace(/^file:\/\//, "")).replace(/^~\//, `${home()}/`);
    const path = abs.startsWith("/") ? abs : `${dir}/${abs}`;
    entry.path = path;
    return entry;
  }

  tick(cx, n, shown) {
    super.tick(cx, n, shown);
    this.loadPictures(cx);
    const ready = this.picturesReady;
    this.picturesReady = false;
    return ready;
  }

  // Copies and measures the pictures text() asked for while drawing.
  loadPictures(cx) {
    if (!this.pictures) return;
    const todo = [...this.pictures.values()].filter(p => p.path && !p.src && !p.error && !p.loading);
    if (!todo.length) return;
    for (const p of todo) p.loading = true;
    cx.spawn(async cx => {
      for (const p of todo) {
        try {
          const cache = await cacheFor(p.path);
          const ext = extOf(p.path) || "png", dest = `${cache.abs}/inline.${ext}`;
          if (!(await exists(dest))) await exec("cp", [p.path, dest]);
          [p.w, p.h] = await imageSize(dest) ?? [640, 360];
          p.src = `${cache.rel}/inline.${ext}`;
        } catch {
          p.error = true;
        }
        this.picturesReady = true;
        this.v.pictureAdded();
      }
    });
  }

  // A pipe table as a grid of cells. Clicking a cell edits just that cell; Enter or Tab writes it back
  // into the block's Markdown and moves on. The whole table's source is still one block.
  tableView(b, table, t) {
    const { rows, align } = table, cols = rows[0].length;
    const editing = this.cell?.id === b.id ? this.cell : null;
    const cell = (r, c) => {
      const on = editing && editing.r === r && editing.c === c;
      const text = rows[r][c] ?? "";
      // A cell that is only ![alt](path) shows the picture at the column's width, as GitHub does.
      const pic = !on ? IMAGE.exec(text.trim()) : null, img = pic ? this.picture(pic[2]) : null;
      const colW = Math.max(40, this.textWidth(b) / cols - 20);
      const shown = img?.src ? image(img.src).w(Math.min(img.w, colW)).h(Math.min(img.w, colW) * img.h / img.w).rounded(4) : null;
      return div().id(`cell-${b.id}-${r}-${c}`).flex_1().min_w(0).min_h(36).px(10).flex().items_center()
        .when(Boolean(shown), el => el.py(8))
        .when(c < cols - 1, el => el.border_r(1).border_color(t.border))
        .when(r === 0, el => el.font_medium())
        .when(align[c] === "right", el => el.justify_end()).when(align[c] === "center", el => el.justify_center())
        .cursor_text().accessibility_label(`${r === 0 ? "Header" : `Row ${r}`}, column ${c + 1}: ${text || "empty"}`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.editCell(b, r, c, cx); })
        .child(on ? Input.new(editing.state).w_full().text_size(14).text_color(t.foreground)
          : shown ? shown
          : img?.error ? div().text_size(13).text_color(t.dim).child(`Image not found: ${pic[2]}`)
          : div().w_full().truncate().when(align[c] === "right", el => el.text_right()).child(TextView.markdown(`cell-md-${b.id}-${r}-${c}`, text || " ").selectable(false)));
    };
    const quiet = (id, label, action) => div().id(id).px(6).h(22).flex().items_center().rounded(5).text_size(12).text_color(t.dim)
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).accessibility_label(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(label);
    const hovered = this.hover === b.id;
    return v_flex().w_full().gap(4)
      .child(v_flex().w_full().rounded(6).border_1().border_color(t.border).overflow_hidden().text_size(14).text_color(t.foreground)
        .children(rows.map((row, r) => h_flex().w_full().when(r > 0, el => el.border_t(1).border_color(t.border)).when(r === 0, el => el.bg(t.raised))
          .children(row.map((_, c) => cell(r, c))))))
      .child(h_flex().h(22).gap(2).opacity(hovered || editing ? 1 : 0)
        .child(quiet(`addrow-${b.id}`, "Add row", cx => this.tableEdit(b, tb => tb.rows.push(tb.rows[0].map(() => "")), cx, tb => [tb.rows.length - 1, 0])))
        .child(quiet(`addcol-${b.id}`, "Add column", cx => this.tableEdit(b, tb => { tb.rows.forEach((row, r) => row.push(r ? "" : `Column ${row.length + 1}`)); tb.align.push(""); }, cx, tb => [0, tb.rows[0].length - 1])))
        .when(rows.length > 2, el => el.child(quiet(`delrow-${b.id}`, "Delete last row", cx => this.tableEdit(b, tb => tb.rows.pop(), cx)))));
  }

  // Applies a change to the parsed table and writes it back as Markdown; `then` picks a cell to edit.
  tableEdit(b, change, cx, then) {
    const tb = parseTable(b.text);
    if (!tb) return;
    this.step();
    change(tb);
    b.text = writeTable(tb);
    this.touch(b, cx);
    if (then) { const [r, c] = then(tb); this.editCell(b, r, c, cx); }
    cx.notify();
  }

  editCell(b, r, c, cx) {
    this.commitCell(cx);
    const tb = parseTable(b.text);
    if (!tb || !tb.rows[r]) return;
    const state = InputState.new({ value: (tb.rows[r][c] ?? "").replace(/\\\|/g, "|") });
    state.on("submit", (_e, cx) => this.moveCell(1, cx, true));
    state.on("blur", (_e, cx) => { if (this.cell?.state === state) { this.commitCell(cx); cx.notify(); } });
    this.cell = { id: b.id, r, c, state };
    state.focus();
    cx.notify();
  }

  commitCell(cx) {
    const e = this.cell;
    if (!e) return;
    this.cell = null;
    const b = this.find(e.id), tb = b && parseTable(b.text);
    const value = e.state.value().replace(/\n/g, " ");
    e.state.release();
    if (!tb || (tb.rows[e.r]?.[e.c] ?? "").replace(/\\\|/g, "|") === value) return;
    this.step();
    tb.rows[e.r][e.c] = value;
    b.text = writeTable(tb);
    this.touch(b, cx);
  }

  // Tab / Enter: the next cell along the row, then the next row; Shift-Tab goes back.
  moveCell(by, cx, down = false) {
    const e = this.cell;
    if (!e) return;
    const b = this.find(e.id), tb = parseTable(b.text), cols = tb.rows[0].length;
    let r = e.r, c = e.c;
    if (down) r++;
    else { c += by; if (c >= cols) { c = 0; r++; } if (c < 0) { c = cols - 1; r--; } }
    this.commitCell(cx);
    if (r < 0 || r >= parseTable(b.text).rows.length) { cx.notify(); return; }
    this.editCell(b, r, c, cx);
  }

  // A block shows formatted Markdown (not its field) when it has inline markup and isn't being edited.
  rendered(b) {
    return this.active !== b.id && (b.type === "raw" ? Boolean(b.text) : MARKUP.test(b.text) || (b.type === "todo" && b.checked));
  }

  text(b, t, st, active) {
    const s = settings();
    if (b.type === "code") {
      const count = Math.max(1, b.text.split("\n").length);
      const lh = Math.round((s.font_size || 13) * 1.55);
      return v_flex().w_full().rounded(8).bg(t.raised).overflow_hidden()
        .child(h_flex().h(28).px(12).items_center().justify_between().text_size(11.5).text_color(t.dim)
          .child(div().child(b.lang || "plain text"))
          .child(div().id(`copy-${b.id}`).px(6).rounded(4).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .accessibility_label("Copy code")
            .on_click(() => copyText(b.text).then(() => notify({ title: "Code copied", timeout: 1200 })).catch(() => {})).child("Copy")))
        // The editor keeps a few lines of margin below the cursor and scrolls to make room when the box is
        // exactly as tall as the text: it is drawn that much taller and clipped, so it never scrolls.
        .child(div().h(count * lh + 18).px(4).pb(10).overflow_hidden().child(this.codes.has(b.id)
          ? Editor.new(this.codes.get(b.id)).font_family(s.font_family).text_size(s.font_size).w_full().h((count + CODE_MARGIN) * lh + 8)
          : div().child(b.text)));
    }
    if (b.type === "divider") return div().w_full().h(st.line).flex().items_center().child(div().w_full().h(1).bg(active ? t.accent : t.border));
    const ink = b.type === "todo" && b.checked ? t.dim : b.type === "quote" ? t.muted : t.foreground;
    const field = this.fields.get(b.id);
    const pic = b.type === "p" && !active ? IMAGE.exec(b.text.trim()) : null;
    if (pic) {
      const img = this.picture(pic[2]);
      if (img?.src) {
        const w = Math.min(img.w, this.textWidth(b)), h = w * img.h / img.w;
        return v_flex().w_full().gap(6)
          .child(image(img.src).w(w).h(h).rounded(6))
          .when(Boolean(pic[1]), el => el.child(div().text_size(12.5).text_color(t.dim).child(pic[1])));
      }
      if (img?.error) return div().text_size(13).text_color(t.dim).child(`Image not found: ${pic[2]}`);
    }
    if (b.type === "raw" && !active) {
      const table = parseTable(b.text);
      if (table) return this.tableView(b, table, t);
    }
    if (this.rendered(b) || !field) {
      if (b.type === "raw") return div().w_full().text_size(14).text_color(t.foreground).child(TextView.markdown(`md-${b.id}`, b.text).selectable(false));
      return weigh(div().w_full().min_h(st.line).text_size(st.size).text_color(ink)
        .when(b.type === "todo" && b.checked, el => el.line_through())
        .child(TextView.markdown(`md-${b.id}`, b.text.replace(/\n/g, "  \n")).selectable(false)
          .on_link_click(url => openPath(/^[a-z][\w+.-]*:/i.test(url) ? url : `${this.v.path.slice(0, this.v.path.lastIndexOf("/"))}/${url}`).catch(() => {}))), st.weight);
    }
    if (this.query && this.menu?.kind === "slash" && this.menu.id === b.id) {
      return weigh(Input.new(this.query).w_full().h(st.line).text_size(st.size).text_color(ink), st.weight);
    }
    const raw = b.type === "raw";
    const input = weigh(Textarea.new(field).w_full().min_h(st.line).text_size(raw ? s.font_size : st.size).text_color(ink)
      .when(raw, el => el.font_family(s.font_family))
      .when(b.type === "todo" && b.checked, el => el.line_through()), st.weight);
    return div().relative().w_full()
      .on_mouse_up("left", (_e, cx) => this.checkSelection(b, cx))
      .key_context("MdField")
      .on_action("markdown-up", (_e, cx) => this.arrow("up", b, cx))
      .on_action("markdown-down", (_e, cx) => this.arrow("down", b, cx))
      .on_action("markdown-undo", (_e, cx) => this.later(cx, cx => this.undo(cx)))
      .on_action("markdown-redo", (_e, cx) => this.later(cx, cx => this.undo(cx, true)))
      .child(input)
      .when(active && !b.text, el => el.child(weigh(div().absolute().top(0).left(0).h(st.line).flex().items_center()
        .text_size(st.size).text_color(t.dim).child(this.placeholder(b)), st.weight)));
  }

  row(b, i, t) {
    const st = style(b), active = this.active === b.id, hovered = this.hover === b.id;
    const indent = LIST.includes(b.type) ? b.indent * 26 : 0;
    const drop = this.drag?.moved && this.drag.over?.id === b.id ? this.drag.over.after : null;
    const folded = this.folded.has(b.id);
    const handle = h_flex().relative().w(GUTTER).h(Math.min(st.line, 30)).flex_none().justify_end().items_center().gap(1).pr(4)
      .opacity(hovered && !this.drag ? 1 : 0)
      .when(b.type === "h", el => el.child(div().id(`fold-${b.id}`).absolute().left(-22).size(20).rounded(5).flex().items_center().justify_center()
        .cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(folded ? "Expand section" : "Collapse section").accessibility_label(folded ? "Expand section" : "Collapse section")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.toggleFold(b, cx))
        .child(svg(`mods/viewer/icons/chevron-${folded ? "right" : "down"}.svg`).size(13))))
      .child(div().id(`add-${b.id}`).size(22).rounded(5).flex().items_center().justify_center().cursor_pointer()
        .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Add a block below")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.addBelow(b, cx))
        .child(svg("mods/viewer/plus.svg").size(14)))
      .child(div().id(`grip-${b.id}`).w(18).h(22).rounded(5).flex().items_center().justify_center().cursor_grab()
        .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Drag to move")
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.drag = { id: b.id, moved: false }; })
        .child(svg("mods/viewer/grip.svg").size(14)));
    const content = h_flex().flex_1().min_w(0).items_start().pl(indent)
      .when(b.type === "quote", el => el.bg(`${t.foreground}08`).rounded(6).px(14).py(6))
      .children([this.marker(b, i, t, st), div().flex_1().min_w(0).child(this.text(b, t, st, active))].filter(Boolean));
    const body = div().id(`body-${b.id}`).flex_1().min_w(0).cursor_text()
      // A field takes its own clicks (caret where you click); formatted blocks and markers focus the block.
      .on_click((_e, cx) => { if (this.active !== b.id) this.activate(b.id, "end", cx); })
      .child(content);
    return v_flex().id(`row-${b.id}`).relative().w_full().flex_none()
      .pt(i === 0 ? 0 : st.top)
      .on_hover((h, cx) => { if (h) this.hover = b.id; else if (this.hover === b.id) this.hover = null; cx.notify(); })
      .on_mouse_move((e, cx) => {
        if (!this.drag || this.drag.id === b.id || !e.bounds) return;
        const after = e.local_position.y > e.bounds.height / 2;
        if (this.drag.over?.id !== b.id || this.drag.over.after !== after) { this.drag.over = { id: b.id, after }; this.drag.moved = true; cx.notify(); }
      })
      .child(h_flex().w_full().items_start().py(2)
        .child(handle)
        // The block menu floats under the block, in a layer above the page, instead of pushing it down.
        .child(this.menu?.id === b.id ? Popup.new(`menu-pop-${b.id}`, body).flex_1().min_w(0).content(this.menuView(t)) : body))
      .when(drop !== null, el => el.child(div().absolute().left(GUTTER).right(0).h(3).rounded(2).bg(t.accent).when(drop, d => d.bottom(-2)).when(!drop, d => d.top(-1))))
      .when(folded, el => el.child(div().ml(GUTTER).text_size(12).text_color(t.dim).child(`${this.foldCount(b)} blocks hidden`)))
      .when(this.selbar === b.id && this.active === b.id, el => el.child(this.selectionBar(t)));
  }

  foldCount(b) {
    let n = 0;
    for (let i = this.index(b.id) + 1; i < this.blocks.length; i++) {
      const x = this.blocks[i];
      if (x.type === "h" && x.level <= b.level) break;
      n++;
    }
    return n;
  }

  outlineView(t) {
    const heads = this.blocks.filter(b => b.type === "h");
    const top = Math.min(...heads.map(h => h.level), 6);
    return v_flex().id("md-outline").w(220).h_full().flex_none().overflow_y_scrollbar().py(20).px(10).gap(1)
      .border_r(1).border_color(t.border)
      .child(div().px(8).pb(6).text_size(11).text_color(t.dim).child("Outline"))
      .when(!heads.length, el => el.child(div().px(8).text_size(12.5).text_color(t.dim).child("No headings yet")))
      .children(heads.map(h => div().id(`outline-${h.id}`).h(26).flex_none().pr(8).pl(8 + (h.level - top) * 12).rounded(6).flex().items_center()
        .cursor_pointer().text_size(12.5).truncate().text_color(this.active === h.id ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(`Go to ${h.text.replace(/[*_`~]/g, "") || "untitled heading"}`)
        .on_click((_e, cx) => { this.reveal(h.id, cx); this.activate(h.id, "end", cx); })
        .child(h.text.replace(/[*_`~]/g, "") || "Untitled")));
  }

  body(t, cx) {
    if (this.error) return message(t, "Can't open this file", this.error);
    if (this.binary) return super.body(t);
    if (!this.state) return message(t, "Loading…");
    if (this.mode === "source") return super.body(t);
    this.menuFade ??= new Entrance();
    this.menuFade.watch(this.menu ? `${this.menu.id}|${this.menu.kind}` : null, cx);
    const outline = this.outline && this.v.size.width >= 760;
    const narrow = this.v.size.width - (outline ? 220 : 0) < 760;
    const hidden = this.hidden();
    // The rows are the scroll area's direct children, so scroll_to_item can bring one into view.
    const column = el => el.w_full().max_w(900 + GUTTER * 2).px(narrow ? 8 : GUTTER);
    this.heights ??= new Map();
    const rows = this.blocks.map((b, i) => hidden.has(b.id) ? null : column(div().flex_none())
      .on_size_change(({ height }, cx) => {
        const h = height / (settings().zoom || 1);
        if (Math.abs((this.heights.get(b.id) ?? 0) - h) < 0.5) return;
        this.heights.set(b.id, h);
        if (this.git.changes.length) cx.notify();
      })
      .child(this.row(b, i, t))).filter(Boolean);
    return v_flex().size_full()
      .when(Boolean(this.conflict), el => el.child(this.conflictBanner(t)))
      .child(h_flex().flex_1().min_h(0)
        .when(outline, el => el.child(this.outlineView(t)))
        .child(this.page(t, rows, narrow, column))
        .when(Boolean(this.git.repo?.tracked), el => el.child(this.changeStrip(t, this.v.size.height - (this.conflict ? 32 : 0), narrow, hidden))));
  }

  // The code editor's change strip, for the block page: each changed source line is placed within
  // the block that wrote it, using the blocks' measured heights. A click scrolls to that block.
  changeStrip(t, height, narrow, hidden) {
    const H = Math.max(1, height), top = narrow ? 20 : 44;
    const spans = [];
    // Mirrors serialize(): `next` is the line after the previous block.
    let next = 1, y = top;
    this.blocks.forEach((b, i) => {
      const prev = this.blocks[i - 1];
      const blank = b.blank ?? (prev && LIST.includes(prev.type) && LIST.includes(b.type) ? 0 : i === 0 ? 0 : 1);
      const md = b.edited ? toMarkdown(b, b.type === "number" ? numberOf(this.blocks, i) : 0) : b.raw ?? "";
      const start = next + blank, n = lines(md) + 1;
      const h = hidden.has(b.id) ? 0 : this.heights?.get(b.id) ?? style(b).line + 4;
      spans.push({ b, start, n, y, h });
      next = start + n;
      y += h;
    });
    const total = y + 180, scale = Math.min(1, H / total);
    const at = l => {
      const s = spans.find(s => l < s.start + s.n) ?? spans[spans.length - 1];
      if (!s) return { y: 0, b: null };
      return { y: (s.y + Math.max(0, l - s.start) / s.n * s.h) * scale, b: s.b };
    };
    const color = { mod: t.ansi3, add: t.ansi2, del: t.ansi1 };
    const marks = this.git.changes.map(c => {
      const a = at(c.start), z = at(c.start + c.count);
      return { ...c, y: Math.min(H - 2, a.y), h: c.kind === "del" ? 2 : Math.max(2, z.y - a.y), b: a.b };
    });
    return div().id("md-change-strip").relative().w(11).h_full().flex_none().cursor_pointer()
      .on_mouse_down("left", (e, cx) => {
        const py = (e.local_position?.y ?? 0) / (settings().zoom || 1);
        const near = marks.find(m => py >= m.y - 6 && py <= m.y + m.h + 6);
        const b = near?.b ?? [...spans].reverse().find(s => s.y * scale <= py)?.b;
        if (b) this.reveal(b.id, cx);
      })
      .children(marks.map(m => div().absolute().left(2).w(7).bg(color[m.kind]).top(m.y).h(m.h).opacity(0.85)));
  }

  page(t, rows, narrow, column) {
    return v_flex().id("md-write").flex_1().h_full().min_w(0).overflow_y_scrollbar().track_scroll(this.scroll)
      .items_center().pt(narrow ? 20 : 44)
        .children(rows)
        .child(column(div().id("md-end").h(180).flex_none().cursor_text().accessibility_label("Write at the end")
          .on_click((_e, cx) => {
            const last = this.blocks[this.blocks.length - 1];
            if (last && last.type === "p" && !last.text) return this.activate(last.id, 0, cx);
            const next = this.insertAfter(last, block("p"));
            this.touch(next, cx);
            this.activate(next.id, 0, cx);
          })))
        .on_window_mouse_up("left", (_e, cx) => {
          const d = this.drag;
          if (!d) return;
          this.drag = null;
          const b = this.find(d.id);
          if (b && d.moved && d.over) this.move(b, this.index(d.over.id) + (d.over.after ? 1 : 0), cx);
          cx.notify();
        });
  }

  status(t) {
    const { left } = super.status(t);
    const words = (this.mode === "write" && this.doc ? this.blocks.map(b => b.text).join(" ") : this.state?.value() ?? "").match(/\S+/g)?.length ?? 0;
    left.splice(1, 1, div().child(`${words.toLocaleString()} words`));
    const right = [segmented(this, t, {
      id: "md-mode", size: "bar", current: this.mode,
      items: [{ key: "write", label: "Write" }, { key: "source", label: "Source" }],
      onSelect: (mode, cx) => this.setMode(mode, cx),
    })];
    if (this.mode === "source") right.unshift(this.wrapToggle(t), sep(t));
    else right.unshift(div().id("md-outline-toggle").size(20).flex_none().rounded(6).flex().items_center().justify_center().cursor_pointer()
      .text_color(this.outline ? t.foreground : t.muted).when(this.outline, el => el.bg(t.selected)).hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(this.outline ? "Hide outline" : "Show outline").accessibility_label(`Outline ${this.outline ? "shown" : "hidden"}`)
      .on_click((_e, cx) => this.command("outline", cx))
      .child(svg("mods/viewer/icons/outline.svg").size(13)), sep(t));
    right.push(sep(t));
    return { left, right };
  }
}
