// Code search (⌃⌥F): every line in the project, matched fuzzily, like Quick Open but for what's inside the
// files. Each word may match in any order, its letters in order and close together, or one edit away
// (a wrong, missing, extra or swapped letter). ripgrep shortlists lines natively; fuzzy.js ranks them.
// Enter opens the file at the line.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, exec, checking, settings } from "herdr";
import { location, under, baseName, icon, openFile, repaintNewIcons } from "./repo.js";
import { look, spinner, I } from "./ui.js";
import { Entrance, popIn } from "./motion.js";
import { prepare, fuzzyMatch, inOrder, oneEdit } from "./fuzzy.js";

const SHOWN = 80, DEBOUNCE = 120;
// Lines per ripgrep pass, and per file in each (so one big file can't fill the list).
const PER_PASS = 250, PER_FILE = 20;

export function openCode(query = "") {
  openOverlay({ mod: "hexxt-files", kind: "popup", frame: "none", width: 1, height: 1, at: { x: 0, y: 0 }, props: { kind: "code", query } });
}

// Lines under $1 matching every pattern after $2 (case-insensitive), at most $2: "path:line:col:text".
const FIND = `cd "$1" || exit 1; n=$2; shift 2
narrow() { if [ $# -eq 0 ]; then cat; else p=$1; shift; rg -i --no-config -e "$p" | narrow "$@"; fi }
p=$1; shift
rg -i --no-config --hidden -g '!.git' --no-heading --line-number --column --color never \\
  --max-columns 400 --max-filesize 1M -m ${PER_FILE} -e "$p" . | sed 's|^\\./||' | narrow "$@" | head -n "$n"`;

export class CodeSearch {
  constructor(cx) {
    this.input = InputState.new({ placeholder: "Search code: words in any order, typos forgiven", value: props().query ?? "" });
    this.input.on("change", (_e, cx) => { this.at = 0; this.schedule(cx); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.choose(this.found?.items[this.at], cx));
    this.input.focus();
    cx.timer.after(60, () => this.input.focus());
    this.scroll = ScrollHandle.new();
    this.entrance = new Entrance(cx);
    this.at = 0;
    this.seq = 0;
    this.found = null;
    const here = location();
    this.on = here.on ?? null;
    this.root = null;
    if (here.cwd && !checking()) cx.spawn(async cx => {
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: here.cwd, on: this.on }).catch(() => null);
      this.root = top?.code === 0 ? top.stdout.trim() : here.cwd;
      if (this.input.value().trim()) this.schedule(cx);
      cx.notify();
    });
  }

  schedule(cx) {
    const seq = ++this.seq;
    cx.timer.after(DEBOUNCE, cx => { if (seq === this.seq) this.search(seq, cx); });
  }

  search(seq, cx) {
    const query = this.input.value().trim();
    if (!query || !this.root) { this.found = null; this.searching = false; return; }
    const q = prepare(query);
    this.searching = true;
    cx.spawn(async cx => {
      const find = (patterns) => exec("sh", ["-c", FIND, "code", this.root, String(PER_PASS), ...patterns], { on: this.on, timeout: 30000 })
        .then(r => r.stdout.split("\n").filter(Boolean)).catch(() => []);
      // Each word as typed, its letters in order a few characters apart, and one edit away. All at once.
      const [exact, close, typo] = await Promise.all([
        find(q.words.map(w => inOrder(w.w, ""))),
        find(q.words.map(w => inOrder(w.w, ".{0,3}"))),
        q.words.some(w => w.k) ? find(q.words.map(w => (w.k ? oneEdit(w.w) : inOrder(w.w, ".{0,3}")))) : [],
      ]);
      if (seq !== this.seq) return;
      const items = [], seen = new Set();
      for (const raw of [...exact, ...close, ...typo]) {
        const m = /^(.*?):(\d+):(\d+):(.*)$/.exec(raw);
        // Passes report the same line with different columns.
        if (!m || seen.has(`${m[1]}:${m[2]}`)) continue;
        seen.add(`${m[1]}:${m[2]}`);
        const [, rel, line, col, full] = m;
        const indent = full.length - full.trimStart().length;
        const text = full.trim();
        // The line itself, else the line with its path (a word may name the file): lit letters only in the line.
        const inLine = fuzzyMatch(q, text);
        const withPath = inLine ? null : fuzzyMatch(q, `${text}  ${rel}`);
        const best = inLine ?? (withPath && { score: withPath.score - 10, positions: withPath.positions.filter(i => i < text.length) });
        if (best) items.push({ rel, line: Number(line), col: Number(col), indent, text, score: best.score, positions: best.positions });
      }
      items.sort((a, b) => b.score - a.score || a.rel.length - b.rel.length || a.line - b.line);
      this.found = { query, items: items.slice(0, SHOWN) };
      this.searching = false;
      this.at = 0;
      cx.notify();
    });
  }

  choose(item, cx) {
    if (!item || this.opening) return;
    this.opening = true;
    cx.notify();
    // The column of the first lit letter, else where ripgrep's match began.
    const col = item.positions.length ? item.positions[0] + item.indent + 1 : item.col;
    cx.spawn(async () => {
      await openFile({ path: under(this.root, item.rel), on: this.on, root: this.root, keep: true, goto: { line: item.line, col, len: 0 } });
      closeOverlay(props().overlay);
    });
  }

  // A code line with the matched letters lit.
  code(l, text, positions) {
    const lit = new Set(positions), parts = [];
    const shown = text.length > 160 ? text.slice(0, 160) : text;
    for (let i = 0; i < shown.length;) {
      let j = i;
      while (j < shown.length && lit.has(j) === lit.has(i)) j++;
      parts.push(div().flex_none().when(lit.has(i), el => el.text_color(l.text).font_semibold()).child(shown.slice(i, j).replace(/ /g, " ")));
      i = j;
    }
    return h_flex().flex_1().min_w(0).overflow_hidden().font_family(settings().font_family ?? "JetBrains Mono").text_size(12.5).text_color(l.icon).children(parts);
  }

  render(cx) {
    const t = theme(), l = look(t);
    const items = this.found?.items ?? [];
    this.at = Math.min(this.at, Math.max(0, items.length - 1));
    const rows = items.map((it, i) => {
      const sel = i === this.at;
      return v_flex().id(`code-${i}`).flex_none().px(10).py(5).gap(2).rounded(9).cursor_pointer()
        .when(sel, el => el.bg(l.selected)).hover(s => s.bg(l.hover))
        .on_click((_e, cx) => { this.at = i; this.choose(it, cx); })
        .child(h_flex().gap(8).items_center()
          .child(image(icon(it.rel, false, false)).size(14).flex_none())
          .child(div().flex_none().text_size(12).text_color(l.text).child(`${baseName(it.rel)}:${it.line}`))
          .child(div().min_w(0).truncate().text_size(11).text_color(l.hint).child(it.rel))
          .when(sel && this.opening, el => el.child(spinner(t, 12))))
        .child(this.code(l, it.text, it.positions));
    });
    const typed = this.input.value().trim();
    const empty = !this.root ? "Finding the project…" : !typed ? "Type to search every line of the project"
      : this.found?.query === typed && !items.length ? "Nothing matches" : null;
    const card = popIn(v_flex(), this.entrance).id("code-card").w(760).max_h(520).flex_none().p(6).gap(4).rounded(14).bg(l.panel).border_1().border_color(l.line).shadow_lg()
      .text_size(13)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().h(36).flex_none().px(10).gap(9).items_center().rounded(9).bg(l.hover)
        .child(svg(I("text-search")).size(14).flex_none().text_color(l.icon))
        .child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(l.text))
        .when(Boolean(this.searching), el => el.child(spinner(t, 12))))
      .child(v_flex().id("code-list").flex_shrink(1).min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).children(rows)
        .when(Boolean(empty), el => el.child(div().px(10).py(8).text_color(l.hint).child(empty))));
    repaintNewIcons(cx);
    return div().id("code").size_full().flex().flex_col().items_center().pt(64)
      .on_mouse_down("left", () => closeOverlay(props().overlay))
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "down") this.at = Math.min(items.length - 1, this.at + 1);
        else if (e.key === "up") this.at = Math.max(0, this.at - 1);
        else return;
        this.scroll.scroll_to_item(this.at);
        cx.stop_propagation();
        cx.notify();
      })
      .child(card);
  }
}
