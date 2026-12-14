// Git for a file open in the code editor. The editor itself can't be decorated, so Git shows around it:
// the status bar names who last changed the cursor's line and steps through the file's changes, and the
// tab switches to Diff, Blame, History or Merge (conflicts) in place of the editor.
import { div, svg, uniform_list } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input } from "gpui-base";
import { exec, appHome, writeTextFile, settings } from "herdr";
import { mkdir } from "fs/promises";
import { parseBlame, parseLog, findConflicts, resolveConflict, changedLines, relTime, lineAt, ownLines } from "./gitparse.js";
import { git, gitDo, fail, GitDiff, openCommit, LABEL } from "./gitkinds.js";
import { chip, message, sep, look } from "./util.js";

const I = name => `mods/hexxt-files/i/${name}.svg`;
const ANNOTATION = 250;
const LIVE_BLAME_LINES = 4000;

export const MODES = [["edit", "Edit"], ["diff", "Diff"], ["blame", "Blame"], ["history", "History"]];

export class FileGit {
  constructor(kind) {
    this.k = kind;
    this.v = kind.v;
    this.repo = undefined; // undefined: not looked yet; null: not in a repository
    this.blame = null;
    this.changes = [];
    this.conflicts = [];
    this.history = null;
    this.diffAgainst = "index";
    this.line = 1;
  }

  // Finds the repository and the file's path in it, then loads what the editor shows.
  async start(cx) {
    const { path, on } = this.v, dir = path.slice(0, path.lastIndexOf("/")) || "/";
    try {
      const r = await exec("git", ["rev-parse", "--show-toplevel", "--show-prefix", "--absolute-git-dir"], { cwd: dir, on });
      if (r.code !== 0) { this.repo = null; return; }
      const [root, prefix, gitdir] = r.stdout.split("\n");
      const rel = `${prefix ?? ""}${path.slice(path.lastIndexOf("/") + 1)}`;
      const tracked = await git(root, on, ["ls-files", "--error-unmatch", "--", rel]);
      this.repo = { root, rel, on: on ?? null, tracked: tracked.code === 0, gitdir: gitdir || null };
      this.scanConflicts();
      await this.refresh(cx);
    } catch {
      this.repo = null;
    } finally {
      cx.notify();
    }
  }

  // After a load, a save or a change on disk: the file's changes and its blame.
  async refresh(cx) {
    if (!this.repo) return;
    const { root, rel, on } = this.repo;
    try {
      const tracked = await git(root, on, ["ls-files", "--error-unmatch", "--", rel]);
      this.repo.tracked = tracked.code === 0;
      await this.loadChanges();
      // Blame and history only change with a commit or the file itself; the rest of this runs every few seconds.
      const head = (await git(root, on, ["rev-parse", "-q", "--verify", "HEAD"])).stdout.trim();
      const key = `${head}|${this.k.mtime}|${this.k.dirty}|${this.repo.tracked}`;
      const moved = key !== this.stateKey;
      this.stateKey = key;
      if (!this.repo.tracked) this.blame = null;
      else if (moved || !this.blame) await this.loadBlame();
      if (this.k.gitMode === "diff" && this.diff) await this.diff.load(cx);
      if (this.k.gitMode === "history" && (moved || !this.history)) await this.loadHistory();
    } catch {}
    cx.notify();
  }

  // The lines that differ from the staged version, for the status bar and the change strip. With unsaved
  // edits the buffer is compared (the staged blob and the buffer go to temp files for `git diff --no-index`).
  async loadChanges() {
    const { root, rel, on } = this.repo;
    let out = null;
    if (this.k.dirty && !on && this.repo.tracked) {
      const dir = `${appHome()}/mods/viewer/.state/git`;
      await mkdir(dir, { recursive: true });
      const tmp = `${dir}/buffer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await writeTextFile(tmp, this.k.bufferText(), null);
      try {
        const r = await exec("sh", ["-c", 'git cat-file blob ":$1" > "$2.base" && git diff --no-index -U0 --no-color --no-ext-diff -- "$2.base" "$2"; s=$?; rm -f "$2.base"; exit $s', "changes", rel, tmp], { cwd: root });
        if (r.code === 0 || r.code === 1) out = r.stdout;
      } finally { exec("rm", ["-f", tmp]).catch(() => {}); }
    }
    if (out === null) {
      const d = await git(root, on, ["diff", "-U0", "--no-color", "--no-ext-diff", "--", rel]);
      out = d.code === 0 ? d.stdout : "";
    }
    this.changes = changedLines(out);
    const text = this.k.state ? this.k.bufferText() : this.k.saved ?? "";
    let total = 1;
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) total++;
    this.total = total;
    // Line lengths, for working out wrapped rows in a short file.
    this.lengths = total <= 3000 ? text.split("\n").map(l => l.replace(/\t/g, "    ").length) : null;
    this.counts = { adds: 0, dels: 0 };
    for (const line of out.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) this.counts.adds++;
      else if (line.startsWith("-") && !line.startsWith("---")) this.counts.dels++;
    }
  }

  // A thin strip beside the editor marking where the file changed, as VS Code's scrollbar does: blue
  // edited, green added, red removed. A click goes to that place in the file.
  // A file shorter than the view keeps its rows' own heights (a wrapped line counts its rows, estimated
  // from the editor's width and the fixed character width); a longer one is squeezed to fit.
  strip(t, height, width) {
    const total = this.total ?? 1, fs = settings().font_size ?? 13, H = Math.max(1, height);
    const lineH = Math.round(fs * 1.6);
    let starts = null, rows = total;
    if (this.k.wrap && this.lengths) {
      const cw = fs * 0.6, gutter = String(total).length * cw + 32;
      const cols = Math.max(10, Math.floor((width - 11 - gutter - 12) / cw));
      starts = [0];
      for (const n of this.lengths) starts.push(starts[starts.length - 1] + Math.max(1, Math.ceil(n / cols)));
      rows = starts[starts.length - 1];
    }
    const row = Math.min(H / rows, lineH);
    const at = line => starts ? starts[Math.min(line - 1, starts.length - 1)] : line - 1;
    const y = line => Math.min(H - 2, at(line) * row);
    const color = { mod: t.ansi3, add: t.ansi2, del: t.ansi1 };
    return div().id("change-strip").relative().w(11).h_full().flex_none().cursor_pointer()
      .on_mouse_down("left", (e, cx) => {
        const py = (e.local_position?.y ?? 0) / (settings().zoom || 1);
        const near = this.changes.find(c => Math.abs(y(c.start) - py) < 6);
        let line = 1;
        while (line < total && y(line + 1) <= py) line++;
        this.k.goto(near ? near.start : line, 1, 0);
        cx.notify();
      })
      .children(this.changes.map(c => div().absolute().left(2).w(7).bg(color[c.kind])
        .top(y(c.start)).h(c.kind === "del" ? 2 : Math.max(2, y(c.start + c.count) - y(c.start))).opacity(0.85)));
  }

  // Blames the buffer as it is now (unsaved lines show as not committed), not the file on disk.
  async loadBlame() {
    const { root, rel, on } = this.repo;
    let contents = null;
    if (this.k.dirty && !on) {
      const dir = `${appHome()}/mods/viewer/.state/git`;
      await mkdir(dir, { recursive: true });
      contents = `${dir}/blame-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await writeTextFile(contents, this.k.bufferText(), null);
    }
    try {
      const r = await git(root, on, ["blame", "--porcelain", ...(contents ? ["--contents", contents] : []), "--", rel], 60000);
      if (r.code === 0) this.blame = parseBlame(r.stdout);
    } finally {
      if (contents) exec("rm", ["-f", contents]).catch(() => {});
    }
  }

  async loadHistory() {
    const { root, rel, on } = this.repo;
    const r = await git(root, on, ["log", "--follow", "-n", "300", "--format=%x1e%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%s", "--name-only", "--", rel]);
    this.history = r.code === 0 ? parseLog(r.stdout) : [];
  }

  scanConflicts(text = this.k.state ? this.k.bufferText() : this.k.saved ?? "") {
    this.conflicts = text.includes("<<<<<<<") ? findConflicts(text) : [];
  }

  // Once typing pauses: the changed lines at 1.2 s, then the blame. Blame walks the file's whole
  // history, so on long files it waits for the save instead.
  edited(cx, text) {
    this.scanConflicts(text);
    const seq = this.editSeq = (this.editSeq ?? 0) + 1;
    cx.timer.after(1200, cx => {
      if (seq !== this.editSeq || !this.repo?.tracked || this.k.closed) return;
      cx.spawn(async cx => {
        try { await this.loadChanges(); } catch {}
        cx.notify();
        if (seq !== this.editSeq || (this.total ?? 0) > LIVE_BLAME_LINES) return;
        try { await this.loadBlame(); } catch {}
        cx.notify();
      });
    });
  }

  // From the view's clock: follows the cursor's line for the status bar's blame.
  tick(cx) {
    const s = this.k.state;
    if (!s || !this.repo) return false;
    const r = s.selected_range();
    if (r.start === this.cursor) return false;
    this.cursor = r.start;
    const line = lineAt(this.k.bufferText(), r.start);
    if (line === this.line) return false;
    this.line = line;
    return true;
  }

  commitAt(line) {
    const sha = this.blame?.lines[line - 1];
    return sha ? this.blame.commits.get(sha) : null;
  }

  setMode(mode, cx) {
    const k = this.k;
    if (k.gitMode === mode) return;
    k.gitMode = mode;
    if (mode === "diff") {
      const against = this.repo.tracked ? this.diffAgainst : "untracked";
      this.diff = new GitDiff(this.v, { root: this.repo.root, rel: this.repo.rel, on: this.repo.on, against });
      cx.spawn(async cx => { await this.diff.load(cx); this.revealCursorHunk(); cx.notify(); });
    }
    if (mode === "history" && !this.history) cx.spawn(async cx => { await this.loadHistory(); cx.notify(); });
    if (mode === "edit") cx.timer.after(30, () => k.state?.focus());
    cx.notify();
  }

  // Opening Diff keeps your place: the hunk at (or before) the cursor's line comes into view.
  revealCursorHunk() {
    const view = this.diff?.view;
    if (!view?.scroll) return;
    const rows = view.shown();
    let at = -1;
    rows.forEach((r, i) => { if (r.ref && r.ref.newStart <= this.line) at = i; });
    if (at > 0) { view.hunkAt = at; view.scroll.scroll_to_item(at); }
  }

  // Moves the cursor to the next or previous change; the editor scrolls to it.
  step(dir, cx) {
    if (!this.changes.length) return;
    const line = this.line;
    const next = dir > 0
      ? this.changes.find(c => c.start > line) ?? this.changes[0]
      : [...this.changes].reverse().find(c => c.start < line) ?? this.changes[this.changes.length - 1];
    this.k.goto(next.start, 1, 0);
    cx.notify();
  }

  // ---- Status bar ----

  modeSwitch(t, cx) {
    if (!this.repo) return [];
    const k = this.k, modes = [...MODES];
    if (this.conflicts.length || k.gitMode === "merge") modes.push(["merge", `Merge${this.conflicts.length ? ` ${this.conflicts.length}` : ""}`]);
    return [h_flex().h(20).flex_none().items_center().gap(1)
      .children(modes.map(([mode, label]) => h_flex().id(`git-mode-${mode}`).h_full().px(7).items_center().rounded(5).cursor_pointer()
        .text_color(k.gitMode === mode ? t.foreground : mode === "merge" ? t.ansi1 : t.muted).when(k.gitMode === mode, el => el.bg(t.selected))
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(`${label}${k.gitMode === mode ? ", current" : ""}`)
        .on_click((_e, cx) => this.setMode(mode, cx))
        .child(label))), sep(t)];
  }

  // Who last changed the cursor's line, and the file's changes with buttons to step through them.
  statusItems(t) {
    if (!this.repo || this.k.gitMode !== "edit") return [];
    const out = [];
    const c = this.commitAt(this.line);
    // The line's blame is the first thing a narrow bar drops: the mode switch matters more.
    if (c && this.v.size.width >= 640) {
      const who = c.uncommitted ? "You" : c.author;
      const text = c.uncommitted ? "Not committed yet" : `${who}, ${relTime(c.time)} · ${c.summary}`;
      out.push(h_flex().id("line-blame").flex_none().gap(5).items_center().rounded(4).px(4).h(18)
        .when(!c.uncommitted, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => openCommit({ root: this.repo.root, on: this.repo.on, sha: c.sha, path: this.repo.rel, short: c.sha.slice(0, 7), subject: c.summary })))
        .tooltip(c.uncommitted ? "This line has changes that aren't committed" : `${c.author} <${c.mail}>\n${new Date(c.time * 1000).toLocaleString()}\n${c.sha.slice(0, 7)} ${c.summary}`)
        .child(svg(I("git-commit")).size(12).flex_none())
        .child(div().max_w(Math.max(120, Math.min(300, this.v.size.width - 760))).truncate().child(text)));
      out.push(sep(t));
    }
    if (this.changes.length) {
      const stepButton = (id, icon, label, dir) => div().id(id).size(18).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label).on_click((_e, cx) => this.step(dir, cx)).child(svg(I(icon)).size(12));
      out.push(h_flex().gap(4).items_center()
        .child(h_flex().id("file-changes").gap(5).cursor_pointer().rounded(4).px(3).hover(s => s.bg(t.hover)).tooltip("Unstaged changes. Click to see the diff")
          .on_click((_e, cx) => this.setMode("diff", cx))
          .when(this.counts?.adds > 0, el => el.child(div().text_color(t.ansi2).child(`+${this.counts.adds}`)))
          .when(this.counts?.dels > 0, el => el.child(div().text_color(t.ansi1).child(`−${this.counts.dels}`))))
        .child(stepButton("change-prev", "chevron-up", "Previous change", -1))
        .child(stepButton("change-next", "chevron-down", "Next change", 1)));
      out.push(sep(t));
    }
    return out;
  }

  diffStatus(t) {
    const d = this.diff;
    if (!d) return [];
    const opts = this.repo.tracked ? ["index", "staged", "head"].map(a => [a, LABEL[a]]) : [];
    return [
      ...d.counts(t),
      ...d.navigation(t),
      ...(opts.length ? [h_flex().gap(2).children(opts.map(([a, label]) => chip(t, `against-${a}`, label, cx => {
        this.diffAgainst = a;
        this.diff = new GitDiff(this.v, { root: this.repo.root, rel: this.repo.rel, on: this.repo.on, against: a });
        cx.spawn(async cx => this.diff.load(cx));
      }, d.against === a)))] : []),
      ...(d.view ? [sep(t), d.view.layoutChips(t)] : []),
      sep(t),
    ];
  }

  // ---- Views in place of the editor ----

  body(t, size) {
    const k = this.k;
    if (k.gitMode === "diff") {
      const dirty = k.dirty;
      return v_flex().size_full()
        .when(dirty, el => el.child(h_flex().h(28).flex_none().px(12).gap(8).items_center().bg(t.raised).text_size(12).text_color(t.muted)
          .child(div().size(6).rounded(3).bg(t.foreground)).child("The diff shows the saved file. Save to include your latest edits.")))
        .child(div().flex_1().min_h(0).child(this.diff?.body(t, { width: size.width, height: size.height - (dirty ? 28 : 0) }) ?? message(t, "Loading…")));
    }
    if (k.gitMode === "blame") return this.blameBody(t, size);
    if (k.gitMode === "history") return this.historyBody(t, size);
    if (k.gitMode === "merge") return this.mergeBody(t);
    return null;
  }

  blameBody(t, size) {
    if (!this.repo.tracked) return message(t, "Nothing to blame yet", "This file isn't committed.");
    if (!this.blame) return message(t, "Loading blame…");
    const s = settings(), fs = s.font_size ?? 13, row = Math.ceil(fs * 1.6);
    const text = this.k.bufferText();
    if (this.blameText !== text) { this.blameText = text; this.blameLines = text.split("\n"); }
    const lines = this.blameLines;
    const gutter = String(lines.length).length * fs * 0.62 + 14;
    const { commits, lines: owners } = this.blame;
    // Newer commits get a stronger mark.
    const times = [...commits.values()].filter(c => !c.uncommitted).map(c => c.time);
    const oldest = Math.min(...times), newest = Math.max(...times);
    const heat = c => c.uncommitted ? 1 : newest > oldest ? (c.time - oldest) / (newest - oldest) : 1;
    const alpha = h => Math.round(40 + h * 200).toString(16).padStart(2, "0");
    const list = uniform_list("blame-rows", lines.length, i => String(i), range => {
      const out = [];
      for (let i = range.start; i < range.end; i++) {
        const sha = owners[i], c = sha ? commits.get(sha) : null;
        const first = c && owners[i - 1] !== sha;
        out.push(h_flex().h(row).w_full()
          .child(h_flex().w(ANNOTATION).h_full().flex_none().pr(10).gap(8).items_center().font_family(s.ui_font ?? "Geist").text_size(11.5)
            .when(first, el => el.border_t(1).border_color(t.border))
            .when(Boolean(c) && !c?.uncommitted, el => el.cursor_pointer())
            .child(div().w(3).h_full().flex_none().bg(c ? `${(c.uncommitted ? t.ansi3 : t.foreground).slice(0, 7)}${alpha(heat(c))}` : "transparent"))
            .when(first, el => el
              .child(div().flex_1().min_w(0).truncate().text_color(c.uncommitted ? t.dim : t.muted).child(c.uncommitted ? "Not committed yet" : c.summary))
              .child(div().flex_none().text_color(t.dim).child(c.uncommitted ? "" : `${c.author.split(" ")[0]}, ${relTime(c.time).replace(" ago", "")}`))))
          .child(div().w(gutter).flex_none().pr(12).text_right().text_color(t.dim).child(String(i + 1)))
          .child(div().flex_1().min_w(0).whitespace_nowrap().overflow_hidden().text_color(t.foreground).child(lines[i].replace(/\t/g, "    ") || " ")));
      }
      return out;
    }).h(Math.max(0, size.height)).w_full()
      // Rows can't hold handlers: the list reports the row, the press said whether it was on the annotation.
      .on_item_click((key, _cx) => {
        if (!this.pressedAnnotation) return;
        const c = commits.get(owners[Number(key)]);
        if (c && !c.uncommitted) openCommit({ root: this.repo.root, on: this.repo.on, sha: c.sha, path: this.repo.rel, short: c.sha.slice(0, 7), subject: c.summary });
      });
    return div().id("blame").relative().size_full().font_family(s.font_family).text_size(fs)
      .on_mouse_down("left", e => { this.pressedAnnotation = (e.local_position?.x ?? Infinity) / (settings().zoom || 1) < ANNOTATION; })
      .child(list)
      .child(Scrollbar.vertical("blame-rows").absolute().top(0).left(0).right(0).bottom(0));
  }

  // A virtual list: only the rows on screen are built, so 300 commits cost what 15 do.
  historyBody(t, size) {
    if (!this.history) return message(t, "Loading history…");
    if (!this.history.length) return message(t, "No history", "This file has no commits yet.");
    const list = this.history, HEAD = 30;
    const open = sha => {
      const c = list.find(x => x.sha === sha);
      if (c) openCommit({ root: this.repo.root, on: this.repo.on, sha: c.sha, path: c.path ?? this.repo.rel, short: c.short, subject: c.subject });
    };
    return v_flex().id("file-history").size_full().px(8).pt(8)
      .child(div().h(HEAD).flex_none().px(10).text_size(12).text_color(t.dim).child(`${list.length === 300 ? "300+" : list.length} commits changed this file`))
      .child(div().relative().flex_1().min_h(0)
        .child(uniform_list("file-history-rows", list.length, i => list[i].sha, range => this.historyRows(t, range))
          .h(Math.max(0, size.height - HEAD - 8)).w_full()
          .on_item_click(key => open(key)))
        .child(Scrollbar.vertical("file-history-rows").absolute().inset_0()));
  }

  historyRows(t, range) {
    const out = [];
    for (let i = range.start; i < range.end; i++) {
      const c = this.history[i];
      out.push(h_flex().h(40).w_full().flex_none().px(10).gap(12).items_center().rounded(8).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .child(v_flex().w(14).h_full().flex_none().items_center()
          .child(div().w(1).flex_1().when(i > 0, el => el.bg(t.border)))
          .child(div().size(7).flex_none().rounded(4).bg(t.muted))
          .child(div().w(1).flex_1().when(i < this.history.length - 1, el => el.bg(t.border))))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_size(13).text_color(t.foreground).child(c.subject))
          .child(h_flex().gap(6).text_size(11.5).text_color(t.dim)
            .child(div().child(c.author))
            .child(div().child(relTime(c.time)))
            .when(Boolean(c.path) && c.path !== this.repo.rel, el => el.child(div().min_w(0).truncate().child(`as ${c.path}`)))))
        .child(div().flex_none().font_family(settings().font_family).text_size(11.5).text_color(t.dim).child(c.short)));
    }
    return out;
  }

  resolve(block, choice, cx) {
    const k = this.k;
    k.replaceText(resolveConflict(k.currentText(), block, choice));
    k.changed(cx);
    this.scanConflicts();
    cx.notify();
  }

  resolveAll(choice, cx) {
    const k = this.k;
    let text = k.currentText();
    for (const block of findConflicts(text).reverse()) text = resolveConflict(text, block, choice);
    k.replaceText(text);
    k.changed(cx);
    this.scanConflicts();
    cx.notify();
  }

  mergeBody(t) {
    const s = settings();
    if (!this.conflicts.length) {
      return v_flex().size_full().items_center().justify_center().gap(12)
        .child(svg(I("check")).size(22).text_color(t.ansi2))
        .child(div().text_size(13).text_color(t.foreground).child("No conflicts left in this file"))
        .child(h_flex().gap(8)
          .child(h_flex().id("merge-stage").h(28).px(12).items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground).text_size(12).font_medium().cursor_pointer()
            .hover(st => st.opacity(0.88)).on_click((_e, cx) => this.saveAndStage(cx)).child(this.k.dirty ? "Save and mark resolved" : "Mark resolved"))
          .child(h_flex().id("merge-edit").h(28).px(12).items_center().rounded(7).bg(t.raised).text_size(12).cursor_pointer()
            .hover(st => st.bg(t.hover)).on_click((_e, cx) => this.setMode("edit", cx)).child("Back to the editor")));
    }
    const n = this.conflicts.length;
    const code = Math.min(13, s.font_size ?? 13), row = Math.ceil(code * 1.65);
    const wide = this.v.size.width >= 640;
    // One side of a conflict: its own lines tinted with a bar at the edge, lines both sides share dimmed.
    const side = (id, title, label, color, lines, own, accept) => v_flex().flex_1().min_w(0)
      .child(h_flex().h(28).flex_none().pl(12).pr(6).gap(7).items_center().text_size(12)
        .child(div().size(6).flex_none().rounded(3).bg(color))
        .child(div().flex_none().text_color(t.foreground).child(title))
        .when(Boolean(label), el => el.child(div().min_w(0).truncate().text_color(t.dim).child(label)))
        .child(div().flex_1())
        .child(chip(t, `${id}-accept`, "Accept", accept)))
      .child(v_flex().pb(6).font_family(s.font_family).text_size(code)
        .when(!lines.length, el => el.child(div().h(row).px(12).flex().items_center().font_family(s.ui_font ?? "Geist").text_size(12).text_color(t.dim).child("Nothing on this side")))
        .children(lines.slice(0, 300).map((l, j) => h_flex().h(row).flex_none()
          .when(own[j], el => el.bg(`${color.slice(0, 7)}14`))
          .child(div().w(2).h_full().flex_none().when(own[j], el => el.bg(color)))
          .child(div().flex_1().min_w(0).px(10).whitespace_nowrap().overflow_hidden().text_color(own[j] ? t.foreground : t.dim).child(l.replace(/\t/g, "    ") || " ")))));
    return v_flex().size_full()
      .child(h_flex().h(36).flex_none().px(14).gap(2).items_center().text_size(12)
        .child(div().flex_1().text_color(t.muted).child(`${n} conflict${n === 1 ? "" : "s"} to resolve`))
        .child(chip(t, "merge-all-ours", "Accept all current", cx => this.resolveAll("ours", cx)))
        .child(chip(t, "merge-all-theirs", "Accept all incoming", cx => this.resolveAll("theirs", cx))))
      .child(v_flex().id("merge-list").flex_1().min_h(0).overflow_y_scrollbar().px(12).pb(12).gap(10)
        .children(this.conflicts.map((b, i) => {
          const own = ownLines(b.ours, b.theirs);
          const ours = side(`m-${i}-ours`, "Current", b.oursLabel, t.ansi2, b.ours, own.a, cx => this.resolve(b, "ours", cx));
          const theirs = side(`m-${i}-theirs`, "Incoming", b.theirsLabel, t.ansi4, b.theirs, own.b, cx => this.resolve(b, "theirs", cx));
          return v_flex().flex_none().rounded(8).bg(t.surface).overflow_hidden()
            .child(h_flex().h(30).flex_none().pl(12).pr(6).gap(2).items_center().text_size(12).border_b(1).border_color(t.border)
              .child(div().text_color(t.muted).child(n > 1 ? `Conflict ${i + 1} of ${n}` : "Conflict"))
              .child(div().pl(6).flex_1().text_color(t.dim).child(`line ${b.line}`))
              .child(chip(t, `m-${i}-goto`, "Show in file", cx => { this.setMode("edit", cx); cx.timer.after(60, () => this.k.goto(b.line, 1, 0)); }))
              .child(chip(t, `m-${i}-both`, "Accept both", cx => this.resolve(b, "both", cx))))
            .child(wide
              ? h_flex().items_start().child(ours).child(div().w(1).self_stretch().flex_none().bg(t.border)).child(theirs)
              : v_flex().child(ours).child(div().h(1).flex_none().bg(t.border)).child(theirs))
            .when(Boolean(b.base), el => el.child(div().h(1).flex_none().bg(t.border))
              .child(side(`m-${i}-base`, "Base", b.baseLabel, t.dim, b.base, b.base.map(() => false), cx => this.resolve(b, "base", cx))));
        })));
  }

  saveAndStage(cx) {
    cx.spawn(async cx => {
      if (this.k.dirty) await this.k.saveNow(cx);
      if (this.k.dirty) return;
      try { await gitDo(this.repo.root, this.repo.on, ["add", "--", this.repo.rel]); this.k.gitMode = "edit"; }
      catch (e) { fail("Couldn't stage the file", e); }
      cx.notify();
    });
  }
}

// ⌃G: a small field over the editor that moves the cursor to a line (and column, "12:4").
export class GotoLine {
  constructor(kind) {
    this.k = kind;
    this.input = InputState.new({ placeholder: "Line, or line:column" });
    this.input.on("submit", (_e, cx) => this.go(cx));
  }

  open(cx) {
    this.shown = true;
    this.input.set_value("");
    cx.timer.after(20, () => this.input.focus());
    cx.notify();
  }

  close(cx) {
    this.shown = false;
    this.k.state?.focus();
    cx.notify();
  }

  go(cx) {
    const m = /^\s*(\d+)(?:\s*[:,]\s*(\d+))?\s*$/.exec(this.input.value());
    this.shown = false;
    if (m) this.k.goto(Number(m[1]), m[2] ? Number(m[2]) : 1, 0);
    cx.notify();
  }

  render(t) {
    if (!this.shown) return null;
    const l = look(t);
    return h_flex().absolute().top(8).right(16).w(280).h(34).px(12).gap(8).items_center().rounded(10).bg(l.panel).border_1().border_color(l.line).shadow_lg()
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.close(cx); } })
      .child(div().text_size(12).text_color(t.dim).child(`Go to line (1–${this.k.lines})`))
      .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground));
  }
}
