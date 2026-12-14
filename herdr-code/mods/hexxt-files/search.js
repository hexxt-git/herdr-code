// Search across the project with ripgrep, VS Code's way: match case, whole word and regex toggles,
// files to include and exclude, results grouped by file. A result opens its file at the match.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { exec, checking } from "herdr";
import { parseRipgrep } from "./git.js";
import { baseName, dirName, icon, isDark, openFile } from "./repo.js";
import { I, iconButton, spinner, count, look, PAGE, moreRow } from "./ui.js";

const MAX_FILES = 400, MAX_LINES = 3000;

export class Search {
  constructor(panel, cx) {
    this.p = panel;
    const saved = JSON.parse(localStorage.getItem("search.opts") ?? "{}");
    this.opts = { caseSensitive: false, word: false, regex: false, ...saved };
    this.query = InputState.new({ placeholder: "Search" });
    this.include = InputState.new({ placeholder: "Files to include, e.g. src/**, *.ts" });
    this.exclude = InputState.new({ placeholder: "Files to exclude" });
    for (const input of [this.query, this.include, this.exclude]) {
      input.on("change", (_e, cx) => this.schedule(cx));
      input.on("submit", (_e, cx) => this.run(cx));
      input.on("focus", (_e, cx) => { this.focused = input; cx.notify(); });
      input.on("blur", (_e, cx) => { if (this.focused === input) this.focused = null; cx.notify(); });
    }
    this.showFilters = Boolean(saved.filters);
    this.results = null;
    this.closed = new Set();
    this.seq = 0;
  }

  visit() {
    this.results = null;
    this.closed = new Set();
    if (this.query.value()) this.dirty = true;
  }

  save() {
    if (!checking()) localStorage.setItem("search.opts", JSON.stringify({ ...this.opts, filters: this.showFilters }));
  }

  focusSoon(cx) {
    cx.timer.after(30, () => {
      this.query.focus();
      const v = this.query.value();
      if (v) this.query.set_selected_range({ start: 0, end: v.length });
    });
  }

  setInclude(glob, cx) {
    this.showFilters = true;
    this.include.set_value(glob);
    this.save();
    this.schedule(cx);
  }

  schedule(cx) {
    const n = ++this.seq;
    cx.timer.after(260, cx => { if (n === this.seq) this.run(cx); });
  }

  get root() { return this.p.repo?.root ?? this.p.root; }

  run(cx) {
    const n = ++this.seq;
    const q = this.query.value();
    const root = this.root, on = this.p.on ?? null;
    this.dirty = false;
    if (!q || !root) { this.results = null; this.error = null; this.searching = false; cx.notify(); return; }
    const args = ["--json", "--hidden", "-g", "!.git", "--max-columns", "400", "--max-columns-preview", "--max-count", "200", "--max-filesize", "4M",
      this.opts.caseSensitive ? "--case-sensitive" : "--ignore-case"];
    if (this.opts.word) args.push("--word-regexp");
    if (!this.opts.regex) args.push("--fixed-strings");
    const globs = (input, not) => input.value().split(",").map(s => s.trim()).filter(Boolean)
      .forEach(g => args.push("-g", `${not ? "!" : ""}${g.includes("/") || g.includes("*") ? g : `**/${g}`}`));
    if (this.showFilters) { globs(this.include, false); globs(this.exclude, true); }
    args.push("-e", q, "--", root);
    this.searching = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        // From the root: ripgrep matches -g globs with a "/" against paths under its working folder.
        const r = await exec("rg", args, { cwd: root, on, timeout: 20000 });
        if (n !== this.seq) return;
        // 1: nothing found. 2: an error, though matches may still have come back.
        if (r.code === 2 && !r.stdout.includes('"type":"match"')) throw new Error(r.stderr.trim().split("\n").slice(0, 4).map(s => s.trim()).filter(Boolean).join(" ") || "Search failed");
        const parsed = parseRipgrep(r.stdout, root);
        let lines = 0;
        parsed.files = parsed.files.slice(0, MAX_FILES).filter(f => (lines += f.lines.length) <= MAX_LINES || f === parsed.files[0]);
        this.results = { ...parsed, root, query: q, truncated: parsed.files.length >= MAX_FILES || lines > MAX_LINES };
        this.limit = PAGE;
        this.error = null;
      } catch (e) {
        if (n !== this.seq) return;
        this.error = /program not found|No such file/.test(String(e)) ? "Search needs ripgrep (brew install ripgrep)" : String(e?.message ?? e);
        this.results = null;
      } finally {
        if (n === this.seq) { this.searching = false; cx.notify(); }
      }
    });
  }

  toggle(name, cx) {
    this.opts[name] = !this.opts[name];
    this.save();
    this.run(cx);
  }

  open(file, m, keep, cx) {
    const r = m.ranges[0] ?? { start: 0, end: 0 };
    cx.spawn(async () => {
      await openFile({ path: file.abs, on: this.p.on ?? null, root: this.results?.root ?? this.root, keep,
        goto: { line: m.line, col: r.start + 1, len: r.end - r.start } });
    });
  }

  headerActions(t) {
    return [
      iconButton(t, "search-refresh", I("refresh-cw"), "Search again", cx => this.run(cx), { disabled: !this.query.value() }),
      iconButton(t, "search-collapse", I("list-collapse"), "Collapse all", cx => {
        if (this.results) for (const f of this.results.files) this.closed.add(f.abs);
        cx.notify();
      }, { disabled: !this.results }),
      iconButton(t, "search-clear", I("x"), "Clear search", cx => { this.query.set_value(""); this.results = null; this.error = null; cx.notify(); this.query.focus(); }, { disabled: !this.query.value() }),
    ];
  }

  field(t, id, input, extra = []) {
    const on = this.focused === input;
    const l = look(t);
    return h_flex().id(id).h(28).pl(8).pr(3).gap(4).items_center().rounded(7).bg(on ? l.fieldFocus : l.field).cursor_text()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); input.focus(); })
      .child(Input.new(input).flex_1().h_full().text_size(12.5).text_color(t.foreground))
      .children(extra);
  }

  // One result line, trimmed to start near its first match, with the matches marked.
  line(t, file, m) {
    let text = m.text, ranges = m.ranges;
    const lead = text.length - text.trimStart().length;
    let cut = lead;
    if ((ranges[0]?.start ?? 0) - cut > 36) cut = ranges[0].start - 24;
    text = text.slice(cut);
    ranges = ranges.map(r => ({ start: Math.max(0, r.start - cut), end: Math.max(0, r.end - cut) }));
    const parts = [];
    let at = 0;
    for (const r of ranges) {
      if (r.start > at) parts.push(div().flex_none().child(text.slice(at, r.start)));
      if (r.end > r.start) parts.push(div().flex_none().bg(`${t.ansi3.slice(0, 7)}2a`).text_color(t.foreground).child(text.slice(r.start, r.end)));
      at = Math.max(at, r.end);
    }
    parts.push(div().flex_none().child(text.slice(at, at + 300)));
    const id = `sr-${file.abs}:${m.line}`;
    return h_flex().id(id).h(22).flex_none().pl(46).pr(6).gap(0).items_center().rounded(6).cursor_pointer().overflow_hidden()
      .hover(s => s.bg(t.hover))
      .on_click((e, cx) => this.open(file, m, e.click_count >= 2, cx))
      .tooltip(`Line ${m.line}`)
      .text_size(12).text_color(t.muted).whitespace_nowrap()
      .when(cut > lead, el => el.child(div().flex_none().text_color(t.dim).child("…")))
      .children(parts);
  }

  render(t, cx) {
    if (this.dirty && this.root) this.run(cx);
    const o = this.opts;
    const toggle = (name, iconName, label) => iconButton(t, `search-${name}`, I(iconName), label, cx => this.toggle(name, cx), { size: 22, iconSize: 14, on: o[name] });
    const res = this.results;
    const rows = [], limit = this.limit ?? PAGE;
    let total = 0;
    if (res) for (const file of res.files) total += 1 + (this.closed.has(file.abs) ? 0 : file.lines.length);
    if (res) for (const file of res.files) {
      if (rows.length >= limit) break;
      const open = !this.closed.has(file.abs), dir = dirName(file.rel);
      rows.push(h_flex().id(`sf-${file.abs}`).h(24).flex_none().pl(6).pr(6).gap(6).items_center().rounded(6).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { if (open) this.closed.add(file.abs); else this.closed.delete(file.abs); cx.notify(); })
        .child(svg(I(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim))
        .child(image(icon(file.rel, false, false, isDark(t))).size(16).flex_none())
        .child(h_flex().flex_1().min_w(0).gap(6).items_baseline()
          .child(div().flex_none().max_w_full().truncate().child(baseName(file.rel)))
          .when(Boolean(dir), el => el.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dir))))
        .child(count(t, file.lines.reduce((n, l) => n + Math.max(1, l.ranges.length), 0))));
      if (open) for (const m of file.lines) { if (rows.length >= limit) break; rows.push(this.line(t, file, m)); }
    }
    if (total > rows.length) rows.push(moreRow(t, "search-more", `Showing ${rows.length} of ${total} rows · show ${Math.min(PAGE, total - rows.length)} more`, () => { this.limit = limit + PAGE; }));
    const summary = this.searching && !res ? null
      : this.error ? this.error
      : res ? (res.files.length ? `${res.matches.toLocaleString()} result${res.matches === 1 ? "" : "s"} in ${res.files.length.toLocaleString()} file${res.files.length === 1 ? "" : "s"}${res.truncated ? ". Showing the first ones; narrow the search to see the rest." : ""}` : "No results")
      : null;
    return v_flex().flex_1().min_h(0)
      .child(v_flex().flex_none().px(10).pt(2).pb(6).gap(5)
        .child(this.field(t, "search-query", this.query, [toggle("caseSensitive", "case-sensitive", "Match case"), toggle("word", "whole-word", "Match whole word"), toggle("regex", "regex", "Use regular expression")]))
        .child(h_flex().h(16).gap(6).items_center()
          .child(div().id("search-filters").h(16).flex().items_center().gap(3).text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.showFilters = !this.showFilters; this.save(); this.run(cx); })
            .child(svg(I(this.showFilters ? "chevron-down" : "chevron-right")).size(10))
            .child("Files to include and exclude"))
          .child(div().flex_1())
          .when(this.searching, el => el.child(spinner(t, 11))))
        .when(this.showFilters, el => el.child(this.field(t, "search-include", this.include)).child(this.field(t, "search-exclude", this.exclude))))
      .when(Boolean(summary), el => el.child(div().px(14).pb(4).text_size(11.5).text_color(this.error ? t.ansi1 : t.dim).child(summary)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("search-results").absolute().inset_0().overflow_y_scroll().px(6).pb(8).children(rows))
        .child(Scrollbar.vertical("search-results").absolute().inset_0()));
  }
}
