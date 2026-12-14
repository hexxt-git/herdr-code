// Quick Open (⌘P): find a file in the project by typing parts of its name. Recent files come first;
// "name:42" opens at that line and ":42" goes to that line in the shown file. The overlay covers the
// window so it can sit at the top like VS Code's; a click beside the card closes it.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, exec, shared, setShared, checking } from "herdr";
import { splitLine } from "./git.js";
import { location, under, baseName, icon, openFile, shownViewerTab, repaintNewIcons } from "./repo.js";
import { look, spinner, I } from "./ui.js";
import { Entrance, popIn } from "./motion.js";
import { prepare, rank, cacheFor, inOrder, oneEdit } from "./fuzzy.js";

// Up to IN_MEMORY files are scored here on every keystroke (about 40 ms); bigger projects are shortlisted by
// ripgrep first. QuickJS scores some 25,000 paths a second, so 60,000 at once would stall typing.
const SHOWN = 60, IN_MEMORY = 1000, DEBOUNCE = 40;
const nameAt = p => p.lastIndexOf("/") + 1;

// The project's files into a temp file: its path, the count, then the first SHOWN for an empty query.
// Tracked and untracked-but-not-ignored files, minus ones deleted from the working tree.
const LIST = `cd "$1" || exit 1
f=$(mktemp "\${TMPDIR:-/tmp}/herdr-quick.XXXXXX") || exit 1
if git rev-parse --git-dir >/dev/null 2>&1; then
  d=$(git ls-files --deleted)
  if [ -n "$d" ]; then { git ls-files -c -o --exclude-standard --deduplicate; printf '%s\\n%s\\n' "$d" "$d"; } | sort | uniq -u > "$f"
  else git ls-files -c -o --exclude-standard --deduplicate > "$f"; fi
else rg --files --hidden -g '!.git' > "$f"; fi
printf '%s\\n' "$f"; wc -l < "$f" | tr -d ' '
if [ "$(wc -l < "$f")" -le ${IN_MEMORY} ]; then cat "$f"; else head -n ${SHOWN} "$f"; fi`;
// Lines of $1 matching every pattern after $2 (case-insensitive), at most $2 of them.
const FIND = `f=$1; n=$2; shift 2
narrow() { if [ $# -eq 0 ]; then cat; else p=$1; shift; rg -i --no-config -e "$p" | narrow "$@"; fi }
p=$1; shift
rg -i --no-config -e "$p" "$f" | narrow "$@" | head -n "$n"`;

export function openQuick() {
  openOverlay({ mod: "hexxt-files", kind: "popup", frame: "none", width: 1, height: 1, at: { x: 0, y: 0 }, props: { kind: "quick" } });
}

// Recently opened files, newest first (absolute paths).
export function noteRecent(path) {
  const list = shared("files.recent") ?? [];
  if (list[0] === path) return;
  setShared("files.recent", [path, ...list.filter(p => p !== path)].slice(0, 40));
}

export class QuickOpen {
  constructor(cx) {
    this.input = InputState.new({ placeholder: "Search files by name (append :line to go to a line)" });
    this.input.on("change", (_e, cx) => { this.at = 0; this.schedule(cx); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.choose(this.items()[this.at], cx));
    this.input.focus();
    cx.timer.after(60, () => this.input.focus());
    this.scroll = ScrollHandle.new();
    this.entrance = new Entrance(cx);
    this.at = 0;
    this.files = null;   // every file (small projects) or the first SHOWN (big ones)
    this.found = null;   // { query, items } for the last finished search
    this.seq = 0;
    const here = location();
    this.on = here.on ?? null;
    if (here.cwd && !checking()) cx.spawn(async cx => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: here.cwd, on: this.on });
        this.root = top.code === 0 ? top.stdout.trim() : here.cwd;
        const r = await exec("sh", ["-c", LIST, "list", this.root], { on: this.on, timeout: 60000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't list this project's files");
        const [file, count, ...rest] = r.stdout.split("\n");
        this.listFile = file;
        this.count = Number(count);
        this.files = rest.filter(Boolean);
        if (this.count <= IN_MEMORY) this.cache = cacheFor(this.files, nameAt);
        if (this.input.value().trim()) this.schedule(cx);
      } catch (e) { this.files = []; this.error = String(e?.message ?? e); }
      cx.notify();
    });
    else this.files = [];
  }

  close() {
    if (this.listFile) exec("rm", ["-f", this.listFile], { on: this.on }).catch(() => {});
  }

  // A search runs shortly after typing stops; a newer one makes an older one's results be dropped.
  schedule(cx) {
    const seq = ++this.seq;
    cx.timer.after(DEBOUNCE, cx => { if (seq === this.seq) this.search(seq, cx); });
  }

  search(seq, cx) {
    const { text } = splitLine(this.input.value());
    const query = text.trim();
    if (!query || this.files === null) { this.found = null; return; }
    const q = prepare(query);
    const done = (paths) => {
      if (seq !== this.seq) return;
      this.found = { query, items: rank(q, paths, p => p, { limit: SHOWN, nameAtOf: nameAt, cache: paths === this.files ? this.cache : null }).map(m => ({ rel: m.item, positions: m.positions })) };
      this.at = 0;
      cx.notify();
    };
    if (this.count <= IN_MEMORY) return done(this.files);
    // Big project: ripgrep shortlists natively, then the shortlist is ranked here.
    this.searching = true;
    cx.spawn(async cx => {
      const find = (patterns, n) => exec("sh", ["-c", FIND, "find", this.listFile, String(n), ...patterns], { on: this.on, timeout: 20000 })
        .then(r => r.stdout.split("\n").filter(Boolean)).catch(() => []);
      // Each word's letters in order inside the file name (most of what anyone types), anywhere in the path,
      // and (for words of 4+ letters) one edit away inside the name. All three at once.
      const typos = q.words.some(w => w.k);
      const [named, any, loose] = await Promise.all([
        find(q.words.map(w => `${inOrder(w.w, "[^/]*")}[^/]*$`), 400),
        find(q.words.map(w => inOrder(w.w)), 200),
        typos ? find(q.words.map(w => (w.k ? `(?:${oneEdit(w.w)})[^/]*$` : inOrder(w.w))), 200) : [],
      ]);
      const paths = [...new Set([...named, ...any, ...loose])];
      this.searching = false;
      done(paths);
    });
  }

  items() {
    const { text, line, col } = splitLine(this.input.value());
    const q = text.trim();
    const current = shownViewerTab();
    if (!q && line) return current && !current.view ? [{ gotoLine: line, col, path: current.path }] : [];
    if (!this.files) return [];
    if (!q) {
      const recent = (shared("files.recent") ?? []).filter(p => this.root && p.startsWith(this.root + "/") && p !== current?.path)
        .map(p => ({ rel: p.slice(this.root.length + 1), positions: [], recent: true }));
      const seen = new Set(recent.map(r => r.rel));
      const rest = this.files.filter(f => !seen.has(f)).slice(0, Math.max(0, SHOWN - recent.length)).map(rel => ({ rel, positions: [] }));
      return [...recent.slice(0, SHOWN), ...rest];
    }
    // The last finished search, with this query's :line (it may still be catching up with typing).
    return (this.found?.items ?? []).map(it => ({ ...it, line, col }));
  }

  choose(item, cx) {
    if (!item || this.opening) return;
    if (item.gotoLine) {
      setShared("viewer.goto", { path: item.path, line: item.gotoLine, col: item.col ?? 1, len: 0, n: Date.now() });
      closeOverlay(props().overlay);
      return;
    }
    const path = under(this.root, item.rel);
    this.opening = true;
    cx.notify();
    // Stay open until the tab exists: closing ends this popup's tasks.
    cx.spawn(async () => {
      noteRecent(path);
      await openFile({ path, on: this.on, root: this.root, keep: true, goto: item.line ? { line: item.line, col: item.col ?? 1, len: 0 } : null });
      closeOverlay(props().overlay);
    });
  }

  // The path with the matched characters picked out.
  label(t, l, rel, positions) {
    const nameAt = rel.lastIndexOf("/") + 1;
    const marked = new Set(positions);
    const runs = (from, to, color) => {
      const out = [];
      let i = from;
      while (i < to) {
        const hit = marked.has(i);
        let j = i;
        while (j < to && marked.has(j) === hit) j++;
        out.push(div().flex_none().when(hit, el => el.text_color(l.text).font_semibold()).when(!hit, el => el.text_color(color)).child(rel.slice(i, j)));
        i = j;
      }
      return out;
    };
    return h_flex().flex_1().min_w(0).gap(8).items_baseline()
      .child(h_flex().flex_none().children(runs(nameAt, rel.length, l.text)))
      .when(nameAt > 0, el => el.child(h_flex().min_w(0).overflow_hidden().text_size(11.5).children(runs(0, nameAt - 1, l.hint))));
  }

  render(cx) {
    const t = theme(), l = look(t);
    const items = this.items();
    this.at = Math.min(this.at, Math.max(0, items.length - 1));
    const rows = items.map((it, i) => {
      const sel = i === this.at;
      if (it.gotoLine) return h_flex().id("qo-goto").h(32).flex_none().px(10).gap(10).rounded(9).items_center().cursor_pointer().bg(l.selected)
        .on_click((_e, cx) => this.choose(it, cx))
        .child(svg(I("corner-down-left")).size(14).text_color(l.icon))
        .child(div().text_color(l.text).child(`Go to line ${it.gotoLine}${it.col ? `, column ${it.col}` : ""} in ${baseName(it.path)}`));
      return h_flex().id(`qo-${it.rel}`).h(32).flex_none().px(10).gap(10).rounded(9).items_center().cursor_pointer()
        .when(sel, el => el.bg(l.selected)).hover(s => s.bg(l.hover))
        .on_click((_e, cx) => { this.at = i; this.choose(it, cx); })
        .child(image(icon(it.rel, false, false)).size(16).flex_none())
        .child(this.label(t, l, it.rel, it.positions))
        .when(Boolean(it.line), el => el.child(div().flex_none().text_size(11).text_color(l.hint).child(`:${it.line}`)))
        .when(sel && this.opening, el => el.child(spinner(t, 12)));
    });
    const typed = splitLine(this.input.value()).text.trim();
    const empty = this.files === null ? "Listing files…" : this.error ? this.error
      : !items.length ? (!typed ? "Type to search files" : this.found?.query === typed ? "No matching files" : null) : null;
    const card = popIn(v_flex(), this.entrance).id("quick-card").w(620).max_h(460).flex_none().p(6).gap(4).rounded(14).bg(l.panel).border_1().border_color(l.line).shadow_lg()
      .text_size(13)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().h(36).flex_none().px(10).gap(9).items_center().rounded(9).bg(l.hover)
        .child(svg(I("search")).size(14).flex_none().text_color(l.icon))
        .child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(l.text))
        .when(this.files === null || Boolean(this.searching), el => el.child(spinner(t, 12))))
      .when(items[0]?.recent, el => el.child(div().px(10).pt(4).text_size(11).text_color(l.hint).child("Recently opened")))
      .child(v_flex().id("quick-list").flex_shrink(1).min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).children(rows)
        .when(Boolean(empty), el => el.child(div().px(10).py(8).text_color(l.hint).child(empty))));
    repaintNewIcons(cx);
    return div().id("quick").size_full().flex().flex_col().items_center().pt(64)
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
