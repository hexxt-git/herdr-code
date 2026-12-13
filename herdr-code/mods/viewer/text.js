import { div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { exec, readTextFile, writeTextFile, theme, settings, window, notify } from "herdr";
import { extOf, baseName, fmtBytes, markDirty, pin, chip, toggle, message, sep, unsaved, TREEABLE } from "./util.js";
import { languageFor } from "./lang.js";
import { viewSwitch } from "./data.js";
import { FileGit, GotoLine } from "./textgit.js";
import { offsetOf } from "./gitparse.js";
import { stat } from "./sys.js";

const LIMIT = 1024 * 1024;

export function countLines(text) {
  let n = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

function indentOf(text) {
  const lines = text.split("\n", 400);
  if (lines.filter(l => l.startsWith("\t")).length > lines.filter(l => l.startsWith("  ")).length) return { size: 4, hard: true };
  const widths = lines.map(l => /^( +)\S/.exec(l)?.[1].length).filter(Boolean);
  return { size: widths.length && widths.filter(w => w % 4 === 0).length === widths.length && !widths.includes(2) ? 4 : 2, hard: false };
}

export class TextKind {
  constructor(v) {
    this.v = v;
    this.ext = extOf(v.path);
    this.wrap = null;
    this.dirty = false;
    // edit, or a Git view in place of the editor: diff, blame, history, merge.
    this.gitMode = ["diff", "blame", "history", "merge"].includes(v.props?.mode) ? v.props.mode : "edit";
    this.pendingGoto = v.props?.goto ?? null;
    this.git = new FileGit(this);
    this.gotoBar = new GotoLine(this);
  }

  // Puts the cursor on a line (and selects `len` characters from `col`); the editor scrolls to it.
  goto(line, col = 1, len = 0) {
    if (!this.state) { this.pendingGoto = { line, col, len }; return; }
    if (this.gitMode !== "edit") this.gitMode = "edit";
    const text = this.bufferText(), start = offsetOf(text, line, col);
    this.state.set_selected_range({ start, end: Math.min(text.length, start + len) });
    this.state.focus();
  }

  async stamp() {
    const r = await stat("%m %z", [this.v.path], { on: this.v.on }).catch(() => null);
    return r?.code === 0 ? r.stdout.trim() : null;
  }

  async load(cx) {
    const { path, on } = this.v;
    try {
      const st = await this.stamp();
      this.bytes = st ? Number(st.split(" ")[1]) : null;
      let text;
      if (this.bytes > LIMIT) {
        const r = await exec("head", ["-c", String(4 * LIMIT), path], { on });
        text = r.stdout;
        this.readonly = `Large file (${fmtBytes(this.bytes)}): read-only${this.bytes > 4 * LIMIT ? ", first 4 MB shown" : ""}`;
      } else {
        text = await readTextFile(path, { on });
      }
      if (text === null) { this.error = "This file is no longer available"; return; }
      if (text.includes("\0")) {
        this.binary = true;
        this.v.switchKind("hex", cx);
        return;
      }
      if (on) this.readonly ??= "Remote file: read-only";
      this.saved = text;
      this.mtime = st;
      // Unsaved edits outlive a reload of the mod or the app, as long as the file hasn't changed since.
      const draft = this.readonly ? null : this.draft();
      if (draft && draft.base === st && draft.text !== text) {
        this.makeState(draft.text);
        this.dirty = true;
        markDirty(path, true);
        pin(path);
      } else {
        if (draft) localStorage.removeItem("draft");
        this.makeState(text);
      }
      if (this.pendingGoto) {
        const g = this.pendingGoto;
        this.pendingGoto = null;
        // The editor lays out on its first frame; a cursor set before that doesn't scroll it.
        cx.timer.after(80, cx => { this.goto(g.line, g.col, g.len); cx.notify(); });
      }
      cx.spawn(async cx => this.git.start(cx));
    } catch (e) {
      if (/UTF-8/i.test(String(e?.message ?? e))) { this.binary = true; this.v.switchKind("hex", cx); return; }
      this.error = String(e?.message ?? e);
    } finally {
      cx.notify();
    }
  }

  makeState(text) {
    const t = theme(), s = settings(), indent = indentOf(text);
    [this.lang, this.langName] = languageFor(this.v.path, text);
    this.wrap ??= true;
    this.state?.release();
    this.state = EditorState.new({
      language: this.lang, value: text, readonly: Boolean(this.readonly),
      font_family: s.font_family, font_size: s.font_size, soft_wrap: this.wrap,
      tab_size: indent.size, hard_tabs: indent.hard,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, boolean: t.ansi1, heading: t.ansi4, link: t.ansi6 },
    });
    this.lines = countLines(text);
    this.textCache = null;
    this.history ={ undos: [], redos: [], base: { text, range: { start: 0, end: 0 } }, burst: false, at: 0 };
    this.state.on("change", (_e, cx) => { this.record(cx); this.changed(cx); });
  }

  // Our own undo history, used when ⌘Z reaches the view (the editor didn't handle it itself).
  // A burst of typing is one step; a pause of 700 ms ends it.
  record(cx) {
    const h = this.history;
    if (!h || h.restoring) return;
    // The change event from our own set_value can arrive after undo() returns.
    if (h.restored !== undefined && this.state.value() === h.restored) { h.restored = undefined; return; }
    h.restored = undefined;
    if (!h.burst) {
      h.undos.push(h.base);
      if (h.undos.length > 300) h.undos.shift();
      h.redos = [];
      h.burst = true;
    }
    h.at = Date.now();
    cx.timer.after(750, () => {
      if (h.burst && Date.now() - h.at >= 700) this.settle();
    });
  }

  settle() {
    const h = this.history;
    h.burst = false;
    h.base = { text: this.state.value(), range: this.state.selected_range() };
  }

  undo(cx, redo = false) {
    const h = this.history;
    if (!h || this.readonly) return;
    if (h.burst) this.settle();
    const from = redo ? h.redos : h.undos, to = redo ? h.undos : h.redos;
    const snap = from.pop();
    if (!snap) return;
    to.push({ text: this.state.value(), range: this.state.selected_range() });
    h.restoring = true;
    h.restored = snap.text;
    this.state.set_value(snap.text);
    this.state.set_selected_range(snap.range);
    h.restoring = false;
    h.base = snap;
    this.changed(cx);
  }

  key(e, cx) {
    const k = e.keystroke;
    if (this.gitMode !== "edit") {
      if (e.key === "escape") { cx.stop_propagation(); this.git.setMode("edit", cx); }
      return;
    }
    if (k === "cmd-z" || k === "cmd-shift-z" || k === "cmd-y") {
      cx.stop_propagation();
      this.undo(cx, k !== "cmd-z");
    }
  }

  // What the buffer holds now, and how to replace it with text from disk.
  currentText() {
    return this.state.value();
  }

  // The buffer, copied out of the editor once per edit rather than once per caller.
  bufferText() {
    return this.textCache ??= this.currentText();
  }

  replaceText(text) {
    this.state.set_value(text);
    this.textCache = null;
    this.lines = countLines(text);
  }

  // Runs per keystroke, so it only notes the edit; copying and scanning the whole buffer waits for a
  // pause in typing.
  changed(cx) {
    this.textCache = null;
    if (!this.dirty) {
      this.dirty = true;
      markDirty(this.v.path, true);
      pin(this.v.path);
      cx.notify();
    }
    const seq = this.editSeq = (this.editSeq ?? 0) + 1;
    cx.timer.after(150, cx => {
      if (seq !== this.editSeq || this.closed || !this.state) return;
      const value = this.bufferText();
      const dirty = value !== this.saved;
      this.lines = countLines(value);
      if (dirty !== this.dirty) {
        this.dirty = dirty;
        markDirty(this.v.path, dirty);
      }
      this.keepDraft(cx);
      this.git.edited(cx, value);
      cx.notify();
    });
  }

  // localStorage is already scoped to this mod and its props, so to this file.
  draft() {
    try { return JSON.parse(localStorage.getItem("draft") ?? "null"); } catch { return null; }
  }

  // Written once typing has paused for 2 s: each write serializes the whole buffer.
  keepDraft(cx) {
    const seq = this.draftSeq = (this.draftSeq ?? 0) + 1;
    cx.timer.after(2000, () => {
      if (seq !== this.draftSeq || this.closed) return;
      if (this.dirty) localStorage.setItem("draft", JSON.stringify({ base: this.mtime, text: this.bufferText() }));
      else localStorage.removeItem("draft");
    });
  }

  // Shown again after sitting in a background tab: look at the disk on the next tick.
  revisit() {
    this.due = true;
  }

  // From the view's clock, only while this tab is shown. Every 2 s one `stat` covers the file and the
  // repository's index and HEAD: a clean buffer follows the disk, a dirty one offers a choice, and Git
  // is asked again only when the index or HEAD moved (a stage, a commit, a checkout).
  tick(cx, n, shown) {
    if (!shown) return false;
    const moved = this.gitMode === "edit" && this.git.tick(cx);
    if ((n % 8 && !this.due) || this.v.on || !this.state || window()?.active === false || this.saving || this.checking) return moved;
    this.due = false;
    this.checking = true;
    cx.spawn(async cx => {
      try {
        const gitdir = this.git.repo?.gitdir;
        const r = await stat("%m %z", gitdir ? [this.v.path, `${gitdir}/index`, `${gitdir}/HEAD`] : [this.v.path]).catch(() => null);
        if (!r) return;
        const lines = r.stdout.trim().split("\n");
        // A repository with nothing staged yet has no index file: stat then fails for it, so the file
        // is asked alone.
        const st = r.code === 0 ? lines[0] : gitdir ? await this.stamp() : null;
        const gitStamp = gitdir ? (r.code === 0 ? lines.slice(1).join("|") : r.stdout) : null;
        const gitMoved = this.gitStamp !== undefined && gitStamp !== this.gitStamp;
        this.gitStamp = gitStamp;
        if (st && st !== this.mtime) {
          this.mtime = st;
          const text = await readTextFile(this.v.path).catch(() => null);
          if (text !== null && text !== this.saved) {
            if (this.dirty) { this.conflict = text; cx.notify(); return; }
            this.saved = text;
            this.replaceText(text);
            this.git.scanConflicts();
            await this.git.refresh(cx);
            cx.notify();
            return;
          }
        }
        if (gitMoved && this.git.repo) await this.git.refresh(cx);
      } finally {
        this.checking = false;
      }
    });
    return moved;
  }

  reload(cx) {
    const text = this.conflict;
    this.conflict = null;
    this.saved = text;
    this.replaceText(text);
    this.dirty = false;
    markDirty(this.v.path, false);
    localStorage.removeItem("draft");
    cx.notify();
  }

  save(cx) {
    cx.spawn(async cx => this.saveNow(cx));
  }

  async saveNow(cx) {
    if (!this.state || this.readonly || this.saving || (!this.dirty && !this.conflict)) return;
    this.saving = true;
    const text = this.currentText();
    try {
      const expected = this.conflict ?? this.saved;
      await writeTextFile(this.v.path, text, expected);
      this.saved = text;
      this.conflict = null;
      this.dirty = false;
      markDirty(this.v.path, false);
      localStorage.removeItem("draft");
      this.mtime = await this.stamp();
      cx.spawn(async cx => this.git.refresh(cx));
    } catch (e) {
      const disk = await readTextFile(this.v.path).catch(() => null);
      if (disk !== null && disk !== this.saved) this.conflict = disk;
      else notify({ title: `Couldn't save ${baseName(this.v.path)}`, body: String(e?.message ?? e), level: "error" });
    } finally {
      this.saving = false;
      cx.notify();
    }
  }

  command(c, cx) {
    if (c === "save") this.save(cx);
    else if (c === "goto-line" && this.state) { if (this.gitMode !== "edit") this.git.setMode("edit", cx); this.gotoBar.open(cx); }
  }

  focusTarget() {
    return this.gitMode === "edit" ? this.state : null;
  }

  // A hunk was staged or reverted from the Diff view.
  gitChanged(cx) {
    cx.spawn(async cx => this.git.refresh(cx));
  }

  // Not called when the mod reloads in place, so drafts only end with the tab.
  close() {
    this.closed = true;
    localStorage.removeItem("draft");
    markDirty(this.v.path, false);
    this.state?.release();
  }

  body(t) {
    if (this.error) return message(t, "Can't open this file", this.error);
    if (!this.state) return message(t, "Loading…");
    const s = settings();
    const gitView = this.gitMode !== "edit" && this.git.repo ? this.git.body(t, this.v.size) : null;
    const editor = Editor.new(this.state).font_family(s.font_family).text_size(s.font_size).size_full();
    const banners = (this.conflict ? 32 : 0) + (this.git.conflicts.length ? 30 : 0);
    const content = gitView ?? (this.git.repo?.tracked
      ? h_flex().size_full().child(div().flex_1().min_w(0).h_full().child(editor)).child(this.git.strip(t, this.v.size.height - banners, this.v.size.width))
      : editor);
    return v_flex().size_full()
      .when(Boolean(this.conflict), el => el.child(this.conflictBanner(t)))
      .when(!gitView && this.git.conflicts.length > 0, el => el.child(this.mergeBanner(t)))
      .child(div().relative().flex_1().min_h(0).child(content).when(!gitView, el => el.children([this.gotoBar.render(t)].filter(Boolean))));
  }

  mergeBanner(t) {
    const n = this.git.conflicts.length;
    return h_flex().h(30).flex_none().px(12).gap(10).items_center().bg(t.raised).border_b(1).border_color(t.border).text_size(12)
      .child(div().size(6).rounded(3).bg(t.ansi1))
      .child(div().flex_1().text_color(t.foreground).child(`${n} merge conflict${n === 1 ? "" : "s"} in this file`))
      .child(chip(t, "merge-open", "Resolve…", cx => this.git.setMode("merge", cx)));
  }

  conflictBanner(t) {
    return h_flex().h(32).flex_none().px(12).gap(10).items_center().bg(t.raised).border_b(1).border_color(t.border).text_size(12)
      .child(div().size(6).rounded(3).bg(t.blocked))
      .child(div().flex_1().text_color(t.foreground).child("This file changed on disk while you were editing."))
      .child(chip(t, "conflict-reload", "Load disk version", cx => this.reload(cx)))
      .child(chip(t, "conflict-keep", "Overwrite with mine", cx => this.save(cx)));
  }

  wrapToggle(t) {
    return toggle(t, "wrap", "mods/viewer/wrap.svg", "Word wrap", this.wrap, cx => {
      this.wrap = !this.wrap;
      this.state.set_soft_wrap(this.wrap);
      cx.notify();
    });
  }

  status(t) {
    const left = [div().child(this.langName ?? languageFor(this.v.path)[1])];
    // Line count and size are the first to go when the bar is narrow (the right side never shrinks).
    if (this.state) left.push(div().flex_shrink(1).min_w(0).truncate().child(`${this.lines.toLocaleString()} lines`));
    if (this.bytes != null) left.push(div().flex_shrink(1).min_w(0).truncate().child(fmtBytes(this.bytes)));
    if (this.readonly) left.push(div().text_color(t.muted).child(this.readonly));
    else if (this.state && this.dirty) left.push(unsaved(t));
    const right = [];
    if (this.gitMode === "diff") right.push(...this.git.diffStatus(t));
    else right.push(...this.git.statusItems(t));
    if (this.state && this.gitMode === "edit") right.push(this.wrapToggle(t), sep(t));
    if (this.state && this.gitMode === "edit" && TREEABLE.includes(this.ext) && !this.dirty) right.push(viewSwitch(t, "text", this.v), sep(t));
    if (this.state) right.push(...this.git.modeSwitch(t));
    return { left, right };
  }
}
