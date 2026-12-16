// Source Control, VS Code's way: a commit box, then Conflicts, Staged, Unstaged, Stashes and the graph.
// Clicking a file opens its diff in a temporary tab; hovering shows open, discard and stage buttons.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, Scrollbar } from "gpui-base";
import { exec, checking, notify } from "herdr";
import { pathTree, parseStashes, relTime, shortTime } from "./git.js";
import { under, baseName, dirName, git, gitDo, fail, icon, isDark, openFile, shownViewerTab } from "./repo.js";
import { I, toneColor, iconButton, badge, folderDot, sectionHeader, emptyNote, spinner, stop, press, look, PAGE, moreRow } from "./ui.js";
import { openMenu } from "./menu.js";
import { Graph } from "./graph.js";
import { trashPaths } from "./sys.js";

const ROW = 24;

// Kinds the viewer has no diff for (video, audio, PDF, database, archive, font, office, raw binary):
// a click opens the file itself. Mirrors viewer/util.js KINDS.
const NO_DIFF = new RegExp(`\\.(${[
  "mp4", "m4v", "mov", "qt", "webm", "mkv", "avi", "mpg", "mpeg", "m2v", "m2ts", "mts", "3gp", "3g2", "ogv", "flv", "f4v", "wmv", "asf",
  "vob", "mxf", "hevc", "h264", "h265", "divx", "rm", "rmvb", "y4m",
  "mp3", "mp2", "wav", "wave", "m4a", "m4b", "aac", "flac", "alac", "ogg", "oga", "opus", "spx", "aiff", "aif", "aifc", "caf", "wma", "amr",
  "ape", "mka", "au", "snd", "ac3", "eac3", "dts", "weba", "dsf", "dff", "wv", "tta",
  "pdf", "sqlite", "sqlite3", "db", "db3", "s3db", "sl3",
  "zip", "jar", "war", "apk", "ipa", "tar", "tgz", "tbz", "tbz2", "txz", "tzst", "gz", "bz2", "xz", "zst", "7z", "rar", "cpio", "xar", "pkg", "iso", "dmg",
  "ttf", "otf", "ttc", "otc", "woff", "woff2", "dfont",
  "docx", "doc", "rtfd", "odt", "wordml", "webarchive", "xlsx", "xlsm", "pptx", "pages", "numbers", "key",
  "bin", "exe", "dll", "so", "dylib", "o", "a", "class", "wasm", "dat", "img", "pyc", "dex",
].join("|")})$`, "i");

export class Changes {
  constructor(panel, cx) {
    this.p = panel;
    this.graph = new Graph(panel);
    this.view = localStorage.getItem("scm.view") === "list" ? "list" : "tree";
    this.closedGroups = new Set(JSON.parse(localStorage.getItem("scm.closed") ?? '["stashes"]'));
    this.closedFolders = new Set();
    this.stashes = [];
    this.input = TextareaState.new({ rows: 1 });
    this.input.set_auto_grow(1, 8);
    this.input.set_soft_wrap(true);
    this.input.on("change", (_e, cx) => {
      const had = Boolean(this.message.trim());
      this.message = this.input.value();
      if (this.p.repo && !checking()) localStorage.setItem(`msg:${this.p.repo.root}`, this.message);
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.message = "";
  }

  // A new folder: its own message and stashes. `saved` is what this panel showed there last time
  // (snapshot()), shown again at once while the next scan checks it.
  visit(saved) {
    this.graph.visit(saved?.graph);
    this.limits = saved?.limits ?? {};
    this.stashes = saved?.stashes ?? [];
    this.p.operation = saved?.operation ?? null;
    this.loadedFor = saved?.loadedFor ?? null;
    this.message = saved?.loadedFor ? localStorage.getItem(`msg:${saved.loadedFor}`) ?? "" : "";
    this.input.set_value(this.message);
  }

  snapshot() {
    return { graph: this.graph.snapshot(), limits: this.limits, stashes: this.stashes, operation: this.p.operation, loadedFor: this.loadedFor };
  }

  // Each finished status scan: pick up the message kept for this repository, and the stashes when shown.
  scanned(cx) {
    const root = this.p.repo?.root;
    if (root && this.loadedFor !== root) {
      this.loadedFor = root;
      this.message = localStorage.getItem(`msg:${root}`) ?? "";
      this.input.set_value(this.message);
    }
    this.loadExtras(cx);
    this.graph.scanned(cx);
  }

  loadExtras(cx) {
    const repo = this.p.repo;
    if (!repo || (this.loadingStashes && Date.now() - this.loadingStashes < 30000)) return;
    this.loadingStashes = Date.now();
    cx.spawn(async cx => {
      try {
        const r = await git(repo.root, repo.on, ["stash", "list", "--format=%gd%x1f%ct%x1f%gs%x1f%H"]);
        if (r.code === 0 && this.p.repo === repo) this.stashes = parseStashes(r.stdout);
        // A merge, rebase, cherry-pick or revert in progress, and the message Git prepared for it.
        const s = await exec("sh", ["-c", 'g=$(git rev-parse --absolute-git-dir) || exit 0; if [ -d "$g/rebase-merge" ] || [ -d "$g/rebase-apply" ]; then echo rebase; elif [ -f "$g/MERGE_HEAD" ]; then echo merge; elif [ -f "$g/CHERRY_PICK_HEAD" ]; then echo cherry-pick; elif [ -f "$g/REVERT_HEAD" ]; then echo revert; fi; [ -f "$g/MERGE_MSG" ] && grep -v "^#" "$g/MERGE_MSG"; true', "state"], { cwd: repo.root, on: repo.on });
        if (this.p.repo !== repo) return;
        const [op, ...msg] = s.stdout.split("\n");
        this.p.operation = ["rebase", "merge", "cherry-pick", "revert"].includes(op) ? op : null;
        const prepared = msg.join("\n").trim();
        if (this.p.operation && prepared && !this.message.trim()) { this.message = prepared; this.input.set_value(prepared); }
      } catch {}
      finally { this.loadingStashes = false; cx.notify(); }
    });
  }

  // Continue or abort the merge, rebase, cherry-pick or revert in progress.
  operate(how, cx) {
    const op = this.p.operation;
    if (!op) return;
    if (how === "abort") {
      this.p.confirm({ title: `Abort the ${op}?`, detail: "The branch goes back to how it was before it started.", label: "Abort" },
        cx => cx.spawn(async cx => { await this.p.gitRun(`Abort ${op}`, [op, "--abort"], cx); this.loadExtras(cx); }));
      return;
    }
    // A merge, cherry-pick or revert ends with a commit: commit with the box's message (or Git's own).
    if (op !== "rebase") { cx.spawn(async cx => { await this.commitNow(cx); this.loadExtras(cx); }); return; }
    cx.spawn(async cx => {
      if (await this.p.gitRun(`Continue ${op}`, [op, "--continue"], cx)) { this.message = ""; this.input.set_value(""); }
      this.loadExtras(cx);
    });
  }

  get hasHead() { return Boolean(this.p.git?.branch?.oid); }

  // ---- Git actions ----

  stage(paths, cx) { return this.p.gitRun("Stage", ["add", "-A", "--", ...paths], cx, { spin: false }); }

  unstage(paths, cx) {
    // A staged rename is a deletion and an addition: both sides go back.
    const origs = (this.p.git?.groups.staged ?? []).filter(i => i.orig && paths.includes(i.path)).map(i => i.orig);
    paths = [...paths, ...origs];
    return this.p.gitRun("Unstage", this.hasHead ? ["restore", "--staged", "--", ...paths] : ["rm", "--cached", "-r", "-q", "--", ...paths], cx, { spin: false });
  }

  // Throws tracked edits away (back to the staged version) and sends untracked files to the Trash.
  discardPaths(paths, cx, untrackedHint) {
    const g = this.p.git?.groups;
    if (!g || !this.p.repo) return;
    const all = paths === null;
    const items = all ? g.changes : g.changes.filter(i => paths.some(p => i.path === p || i.path.startsWith(p + "/")));
    if (!items.length) return;
    const untracked = items.filter(i => i.untracked), tracked = items.filter(i => !i.untracked);
    const one = items.length === 1 ? baseName(items[0].path) : null;
    const repo = this.p.repo;
    // Files on another machine can't go to this Mac's Trash: they're deleted.
    const gone = repo.on ? "deleted" : "moved to the Trash";
    this.p.confirm({
      title: one ? `Discard changes in “${one}”?` : `Discard ${items.length} changes?`,
      detail: untracked.length && !tracked.length
        ? `${untracked.length === 1 ? "This new file is" : "These new files are"} ${gone}.`
        : `Edits that aren't staged are lost${untracked.length ? `, and ${untracked.length} new file${untracked.length === 1 ? " is" : "s are"} ${gone}` : ""}.`,
      label: "Discard",
    }, cx => cx.spawn(async cx => {
      try {
        if (tracked.length) await gitDo(repo.root, repo.on, ["restore", "--worktree", "--", ...tracked.map(i => i.path)]);
        if (untracked.length) {
          const r = repo.on
            ? await exec("rm", ["-rf", "--", ...untracked.map(i => under(repo.root, i.path))], { on: repo.on })
            : await trashPaths(untracked.map(i => under(repo.root, i.path)));
          if (r.code !== 0) throw new Error(r.stderr.trim());
        }
      } catch (e) { fail("Couldn't discard", e); }
      this.p.refreshNow(cx);
    }));
  }

  // Called from clicks and keys: the work runs in a task of its own, since a handler's context ends with it.
  commit(cx, opts) { cx.spawn(async cx => this.commitNow(cx, opts)); }

  async commitNow(cx, { amend = false, push = false } = {}) {
    const repo = this.p.repo, g = this.p.git?.groups;
    if (!repo || !g || this.p.busy) return;
    const message = this.message.trim();
    const op = this.p.operation;
    if (!message && !amend && !op) { this.input.focus(); return; }
    if (g.merge.length) { notify({ title: "Resolve the merge conflicts first", body: "Stage each file once its conflicts are resolved.", level: "warning" }); return; }
    // Smart commit: nothing staged means everything.
    const all = !g.staged.length;
    if (all && !g.changes.length && !amend && !op) { notify({ title: "Nothing to commit", level: "info", timeout: 3000 }); return; }
    this.p.busy = "Commit";
    cx.notify();
    try {
      if (all && g.changes.length) await gitDo(repo.root, repo.on, ["add", "-A"]);
      // Hooks (lint, tests) can take a while.
      await gitDo(repo.root, repo.on, ["commit", ...(amend ? ["--amend"] : []), ...(message ? ["-m", message] : ["--no-edit"])], 600000);
      this.message = "";
      this.input.set_value("");
      if (!checking()) localStorage.removeItem(`msg:${repo.root}`);
      if (push) { this.p.busy = null; await this.push(cx); }
    } catch (e) { fail("Commit failed", e); }
    finally { this.p.busy = null; this.p.refreshNow(cx); cx.notify(); }
  }

  async remote() {
    const repo = this.p.repo;
    const r = await git(repo.root, repo.on, ["remote"]);
    const names = r.stdout.split("\n").filter(Boolean);
    return names.includes("origin") ? "origin" : names[0] ?? null;
  }

  async push(cx) {
    const b = this.p.git?.branch;
    if (!b?.upstream) return this.publish(cx);
    return this.p.gitRun("Push", ["push"], cx, { timeout: 120000 });
  }

  publish(cx) {
    const repo = this.p.repo, b = this.p.git?.branch;
    if (!repo || !b?.head) return;
    cx.spawn(async cx => {
      const remote = await this.remote();
      if (!remote) { notify({ title: "No remote to publish to", body: "Add one with git remote add origin <url>.", level: "warning" }); return; }
      await this.p.gitRun("Publish", ["push", "-u", remote, "HEAD"], cx, { timeout: 120000 });
    });
  }

  // VS Code's Sync: pull, then push. With nothing to do it fetches.
  sync(cx) {
    const b = this.p.git?.branch;
    if (!b || this.p.busy) return;
    if (!b.upstream) return this.publish(cx);
    cx.spawn(async cx => {
      if (!b.ahead && !b.behind) { await this.p.gitRun("Fetch", ["fetch", "--prune"], cx, { timeout: 120000 }); return; }
      if (b.behind && !(await this.p.gitRun("Pull", ["pull", "--no-edit"], cx, { timeout: 120000 }))) return;
      if (b.ahead) await this.p.gitRun("Push", ["push"], cx, { timeout: 120000 });
    });
  }

  openDiff(item, staged, keep, cx) {
    const repo = this.p.repo;
    if (!repo) return;
    const abs = under(repo.root, item.path);
    if (item.letter === "!" || item.merge) { this.p.open(abs, { keep: true, props: { mode: "merge" } }, cx); return; }
    if (NO_DIFF.test(item.path) && !item.strike) { this.p.open(abs, { keep }, cx); return; }
    const where = staged ? "Staged" : item.untracked ? "New file" : "Unstaged";
    cx.spawn(async () => {
      await openFile({ path: abs, on: repo.on, root: repo.root, keep, view: "diff",
        props: { staged: Boolean(staged), untracked: Boolean(item.untracked), rel: item.path, ...(staged && item.orig ? { orig: item.orig } : {}) },
        name: baseName(item.path), paneName: `${item.path.split("/").join("  ›  ")}  ·  ${where}` });
    });
  }

  openStash(s, cx) {
    const repo = this.p.repo;
    cx.spawn(async () => {
      // Keyed by the stash's commit: stash@{0} names a different stash after the next one.
      await openFile({ path: `${repo.root}/${s.sha}`, on: repo.on, root: repo.root, keep: false, view: "commit",
        props: { commit: s.sha, stash: true }, name: s.ref, icon: icon("x.diff", false, false), paneName: `${s.ref}  ·  ${s.message}` });
    });
  }

  stashDo(op, ref, cx) {
    if (op === "drop") {
      this.p.confirm({ title: `Drop ${ref}?`, detail: "The stashed changes are deleted.", label: "Drop" },
        cx => cx.spawn(async cx => { await this.p.gitRun("Drop stash", ["stash", "drop", ref], cx); this.loadExtras(cx); }));
      return;
    }
    cx.spawn(async cx => {
      const label = op === "pop" ? "Pop stash" : "Apply stash";
      // --index brings back what was staged too; when Git can't (the index moved on), it's applied plainly.
      if (!(await this.p.gitRun(label, ["stash", op, "--index", ref], cx, { quiet: true })))
        await this.p.gitRun(label, ["stash", op, ref], cx);
      this.loadExtras(cx);
    });
  }

  // Actions from the menus (menu.js).
  act(action, target, cx) {
    switch (action) {
      case "scm-view": this.view = this.view === "tree" ? "list" : "tree"; if (!checking()) localStorage.setItem("scm.view", this.view); return;
      case "stage-all": return void this.stage(["."], cx);
      case "unstage-all": return void this.unstage(["."], cx);
      case "discard-all": return this.discardPaths(null, cx);
      case "commit-now": return void this.commit(cx);
      case "commit-amend": return void this.commit(cx, { amend: true });
      case "commit-push": return void this.commit(cx, { push: true });
      case "graph-all": return this.graph.setScope(true, cx);
      case "graph-current": return this.graph.setScope(false, cx);
      case "fetch": return void this.p.gitRun("Fetch", ["fetch", "--prune"], cx, { timeout: 120000 });
      case "pull": return void this.p.gitRun("Pull", ["pull", "--no-edit"], cx, { timeout: 120000 });
      case "pull-rebase": return void this.p.gitRun("Pull", ["pull", "--rebase"], cx, { timeout: 120000 });
      case "push": return void this.push(cx);
      case "stash": case "stash-staged": {
        const args = action === "stash" ? ["stash", "push", "--include-untracked", ...(this.message.trim() ? ["-m", this.message.trim()] : [])] : ["stash", "push", "--staged"];
        return void cx.spawn(async cx => { await this.p.gitRun("Stash", args, cx); this.loadExtras(cx); });
      }
      case "stash-pop": return this.stashes[0] && this.stashDo("pop", this.stashes[0].ref, cx);
      case "stash-apply": case "stash-pop-ref": case "stash-drop": return this.stashDo(action === "stash-apply" ? "apply" : action === "stash-drop" ? "drop" : "pop", target.ref, cx);
      case "open-file": return this.p.open(under(this.p.repo.root, target.path), { keep: true }, cx);
      case "stage-path": return void this.stage([target.path], cx);
      case "unstage-path": return void this.unstage([target.path], cx);
      case "discard-path": return this.discardPaths([target.path], cx);
      case "scm-open-changes": return this.openDiff(target.item, target.staged, true, cx);
      case "init": return this.init(cx);
      case "undo-commit": return this.undoCommit(cx);
      default: return;
    }
  }

  init(cx) {
    const root = this.p.root, on = this.p.on ?? null;
    cx.spawn(async cx => {
      const r = await exec("git", ["init"], { cwd: root, on });
      if (r.code !== 0) fail("git init failed", r.stderr);
      this.p.repo = null;
      this.p.context.key = null;
      this.p.refresh(cx);
    });
  }

  undoCommit(cx) {
    this.p.confirm({ title: "Undo the last commit?", detail: "Its changes go back to Staged. Nothing is lost.", label: "Undo commit" },
      cx => cx.spawn(async cx => {
        const msg = await git(this.p.repo.root, this.p.repo.on, ["log", "-1", "--format=%B"]).catch(() => null);
        if (await this.p.gitRun("Undo commit", ["reset", "--soft", "HEAD~1"], cx) && msg?.code === 0 && !this.message.trim()) {
          this.message = msg.stdout.trim();
          this.input.set_value(this.message);
        }
      }));
  }

  // ---- Drawing ----

  headerActions(t) {
    const g = this.p.git?.groups;
    if (!this.p.repo) return [];
    return [
      iconButton(t, "scm-view", I(this.view === "tree" ? "list" : "list-tree"), this.view === "tree" ? "View as list" : "View as tree", cx => { this.act("scm-view", {}, cx); cx.notify(); }),      iconButton(t, "scm-more", I("ellipsis"), "More actions", () => openMenu({ kind: "scm", fromButton: true, panel: this.p.id, root: this.p.root, on: this.p.on ?? null,
        target: { staged: g?.staged.length ?? 0, changes: g?.changes.length ?? 0, stashes: this.stashes.length, upstream: Boolean(this.p.git?.branch?.upstream), hasHead: this.hasHead,
          operation: this.p.operation ?? null, conflicts: g?.merge.length ?? 0 } })),
    ];
  }

  commitBox(t) {
    const b = this.p.git?.branch, g = this.p.git.groups;
    const busy = this.p.busy;
    const hasMessage = Boolean(this.message.trim());
    const nothing = !g.staged.length && !g.changes.length && !g.merge.length;
    // With a clean tree and commits to share, the button offers to sync instead, as VS Code does.
    const syncInstead = nothing && !hasMessage && b?.upstream && (b.ahead || b.behind);
    const publishInstead = nothing && !hasMessage && b?.head && !b?.upstream && this.hasHead;
    // Smart commit takes new files too: say so, since they're easy to commit by mistake (.env, build output).
    const fresh = g.staged.length ? 0 : g.changes.filter(i => i.untracked).length;
    const op = this.p.operation;
    const label = busy ? `${busy}…` : syncInstead ? "Sync changes" : publishInstead ? "Publish branch"
      : op === "merge" && !g.merge.length ? "Commit merge"
      : g.staged.length || nothing ? "Commit" : `Commit ${g.changes.length} file${g.changes.length === 1 ? "" : "s"}`;
    const ready = hasMessage || syncInstead || publishInstead || (op === "merge" && !g.merge.length);
    const enabled = !busy;
    const primary = enabled && ready;
    const placeholder = `Message (⌘⏎ to commit${b?.head ? ` on “${b.head}”` : ""})`;
    const l = look(t);
    return v_flex().flex_none().px(10).pt(2).pb(8).gap(6)
      .child(div().id("scm-message").w_full().min_h(30).px(9).py(6).rounded(7).bg(this.typing ? l.fieldFocus : l.field).cursor_text()
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.input.focus(); })
        .on_key_down((e, cx) => {
          if (e.keystroke === "cmd-enter") { cx.stop_propagation(); this.commit(cx); }
          else if (e.key === "escape") { cx.stop_propagation(); this.input.blur(); }
        })
        .child(Textarea.new(this.input).w_full().text_size(12.5).text_color(t.foreground))
        .when(!this.message, el => el.child(div().absolute().top(7).left(10).right(10).truncate().text_size(12.5).text_color(t.dim).child(placeholder))))
      .child(h_flex().h(28).gap(1)
        .child(h_flex().id("scm-commit").flex_1().h_full().items_center().justify_center().gap(6).rounded_l(7)
          .when(!this.commitMenuButton(), el => el.rounded_r(7))
          .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.muted).text_size(12).font_medium()
          .when(enabled, el => el.cursor_pointer().hover(s => s.opacity(0.88)))
          .when(fresh > 0, el => el.tooltip(`Stages everything first, including ${fresh} new file${fresh === 1 ? "" : "s"}`))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { if (!enabled) return; if (syncInstead) this.sync(cx); else if (publishInstead) this.publish(cx); else this.commit(cx); })
          .child(busy ? spinner(t, 12) : svg(I(syncInstead ? "refresh-cw" : publishInstead ? "cloud-upload" : "check")).size(13))
          .child(label)
          .when(Boolean(syncInstead) && !busy, el => el.child(h_flex().gap(3).items_center().text_size(11)
            .when(b.behind > 0, e => e.child(svg(I("arrow-down")).size(10)).child(String(b.behind)))
            .when(b.ahead > 0, e => e.child(svg(I("arrow-up")).size(10)).child(String(b.ahead))))))
        .child(div().id("scm-commit-more").w(26).h_full().flex().items_center().justify_center().rounded_r(7).bg(t.raised).text_color(t.muted)
          .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("More commit actions")
          .on_mouse_down("left", press)
          .on_click(() => openMenu({ kind: "commit", fromButton: true, panel: this.p.id, root: this.p.root, on: this.p.on ?? null, target: { hasHead: this.hasHead, upstream: Boolean(b?.upstream) } }))
          .child(svg(I("chevron-down")).size(12))));
  }

  commitMenuButton() { return true; }

  // One file row in either view. `depth` indents tree rows; list rows show their folder after the name.
  fileRow(t, item, group, depth) {
    const id = `${group}:${item.path}`;
    const hovered = this.hover === id;
    const staged = group === "staged";
    const tab = this.shownTab;
    const shown = tab?.view === "diff" && tab.path === under(this.p.repo.root, item.path) && Boolean(tab.staged) === staged;
    const name = baseName(item.path), dir = dirName(item.path);
    const actions = () => group === "merge"
      ? [iconButton(t, `${id}-open`, I("file-symlink"), "Open file", cx => this.act("open-file", { path: item.path }, cx), { size: 20, iconSize: 13 }),
        iconButton(t, `${id}-stage`, I("plus"), "Mark resolved (stage)", cx => this.stage([item.path], cx), { size: 20, iconSize: 13 })]
      : [iconButton(t, `${id}-open`, I("file-symlink"), "Open file", cx => this.act("open-file", { path: item.path }, cx), { size: 20, iconSize: 13 }),
        ...(staged ? [] : [iconButton(t, `${id}-discard`, I("undo-2"), "Discard changes", cx => this.discardPaths([item.path], cx), { size: 20, iconSize: 13 })]),
        staged ? iconButton(t, `${id}-unstage`, I("minus"), "Unstage", cx => this.unstage([item.path], cx), { size: 20, iconSize: 13 })
          : iconButton(t, `${id}-stage`, I("plus"), "Stage", cx => this.stage([item.path], cx), { size: 20, iconSize: 13 })];
    return h_flex().id(`scm-${id}`).relative().h(ROW).flex_none().pl(8 + depth * 16).pr(6).gap(6).items_center().rounded(6).cursor_pointer()
      .when(shown, el => el.bg(t.selected)).hover(s => s.bg(shown ? t.selected : t.hover))
      .on_hover((h, cx) => { if (h) this.hover = id; else if (this.hover === id) this.hover = null; cx.notify(); })
      .on_click((e, cx) => this.openDiff(item, staged, e.click_count >= 2, cx))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openMenu({ kind: "scm-file", panel: this.p.id, root: this.p.root, on: this.p.on ?? null, target: { path: item.path, group, untracked: Boolean(item.untracked), item } });
      })
      .children(Array.from({ length: depth }, (_, i) => div().absolute().top(0).bottom(0).left(8 + i * 16 + 6).w(1).bg(t.border)))
      .when(depth > 0 || this.view === "tree", el => el.child(div().w(12).flex_none()))
      .child(image(icon(item.path, false, false, isDark(t))).size(16).flex_none())
      .child(h_flex().flex_1().min_w(0).gap(6).items_baseline()
        .child(div().flex_none().max_w_full().truncate().text_color(toneColor(t, item.tone)).when(Boolean(item.strike), el => el.line_through()).child(name))
        .when(this.view === "list" && Boolean(dir), el => el.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dir))))
      .when(hovered, el => el.child(h_flex().flex_none().gap(0).children(actions())))
      .child(badge(t, item.letter, item.tone));
  }

  treeRows(t, nodes, group, depth, out, cap) {
    for (const node of nodes) {
      if (out.length > cap) return out;
      if (!node.dir) { out.push(this.fileRow(t, node.item, group, depth)); continue; }
      const id = `${group}/${node.path}`, open = !this.closedFolders.has(id), hovered = this.hover === id;
      const tones = [];
      const collect = n => n.dir ? n.children.forEach(collect) : tones.push(n.item.tone);
      collect(node);
      const top = ["conflict", "modified", "deleted", "added", "renamed", "untracked"].find(x => tones.includes(x));
      const staged = group === "staged";
      out.push(h_flex().id(`scm-${id}`).relative().h(ROW).flex_none().pl(8 + depth * 16).pr(6).gap(6).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_hover((h, cx) => { if (h) this.hover = id; else if (this.hover === id) this.hover = null; cx.notify(); })
        .on_click((_e, cx) => { if (open) this.closedFolders.add(id); else this.closedFolders.delete(id); cx.notify(); })
        .when(group !== "merge", el => el.on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openMenu({ kind: "scm-folder", panel: this.p.id, root: this.p.root, on: this.p.on ?? null, target: { path: node.path, dir: true, staged } });
        }))
        .children(Array.from({ length: depth }, (_, i) => div().absolute().top(0).bottom(0).left(8 + i * 16 + 6).w(1).bg(t.border)))
        .child(svg(I(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim))
        .child(image(icon(node.path, true, open, isDark(t))).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(node.name))
        .when(hovered && group !== "merge", el => el.child(h_flex().flex_none().children([
          ...(staged ? [] : [iconButton(t, `${id}-discard`, I("undo-2"), "Discard changes in folder", cx => this.discardPaths([node.path], cx), { size: 20, iconSize: 13 })]),
          staged ? iconButton(t, `${id}-unstage`, I("minus"), "Unstage folder", cx => this.unstage([node.path], cx), { size: 20, iconSize: 13 })
            : iconButton(t, `${id}-stage`, I("plus"), "Stage folder", cx => this.stage([node.path], cx), { size: 20, iconSize: 13 }),
        ])))
        .when(!open, el => el.child(folderDot(t, top))));
      if (open) this.treeRows(t, node.children, group, depth + 1, out, cap);
    }
    return out;
  }

  group(t, id, label, items, actions) {
    if (!items.length) return [];
    const open = !this.closedGroups.has(id);
    const head = sectionHeader(t, {
      id: `scm-group-${id}`, label, n: items.length, open, hovered: this.hover === `group:${id}`,
      onHover: (h, cx) => { if (h) this.hover = `group:${id}`; else if (this.hover === `group:${id}`) this.hover = null; cx.notify(); },
      onToggle: cx => { if (open) this.closedGroups.add(id); else this.closedGroups.delete(id); if (!checking()) localStorage.setItem("scm.closed", JSON.stringify([...this.closedGroups])); cx.notify(); },
      actions,
    });
    if (!open) return [head];
    this.limits ??= {};
    const cap = this.limits[id] ?? PAGE;
    const shown = items.slice(0, cap);
    const rows = this.view === "tree" ? this.treeRows(t, pathTree(shown), id, 0, [], cap) : shown.map(item => this.fileRow(t, item, id, 0));
    const more = Math.min(PAGE, items.length - cap);
    return [head, ...rows, ...(more > 0 ? [moreRow(t, `scm-more-${id}`, `Showing ${cap} of ${items.length} · show ${more} more`, () => { this.limits[id] = cap + PAGE; })] : [])];
  }

  stashRows(t) {
    if (!this.stashes.length) return [];
    const id = "stashes", open = !this.closedGroups.has(id);
    const head = sectionHeader(t, {
      id: "scm-group-stashes", label: "Stashes", n: this.stashes.length, open, hovered: false,
      onToggle: cx => { if (open) this.closedGroups.add(id); else this.closedGroups.delete(id); if (!checking()) localStorage.setItem("scm.closed", JSON.stringify([...this.closedGroups])); cx.notify(); },
    });
    if (!open) return [head];
    return [head, ...this.stashes.map(s => {
      const rid = `stash:${s.ref}`, hovered = this.hover === rid;
      return h_flex().id(`scm-${rid}`).h(ROW).flex_none().pl(8).pr(6).gap(6).items_center().rounded(6).cursor_pointer().hover(st => st.bg(t.hover))
        .on_hover((h, cx) => { if (h) this.hover = rid; else if (this.hover === rid) this.hover = null; cx.notify(); })
        .on_click((_e, cx) => this.openStash(s, cx))
        .tooltip(`${s.ref} · ${relTime(s.date)}`)
        .child(div().w(12).flex_none())
        .child(svg(I("archive")).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(s.message.replace(/^(WIP )?[Oo]n [^:]+: /, "")))
        .when(!hovered, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(shortTime(s.date))))
        .when(hovered, el => el.child(h_flex().flex_none().children([
          iconButton(t, `${rid}-apply`, I("clipboard-paste"), "Apply stash", cx => this.stashDo("apply", s.ref, cx), { size: 20, iconSize: 13 }),
          iconButton(t, `${rid}-pop`, I("archive-restore"), "Pop stash (apply and drop)", cx => this.stashDo("pop", s.ref, cx), { size: 20, iconSize: 13 }),
          iconButton(t, `${rid}-drop`, I("trash-2"), "Drop stash", cx => this.stashDo("drop", s.ref, cx), { size: 20, iconSize: 13 }),
        ])));
    })];
  }

  render(t, cx) {
    if (!this.p.repo) {
      if (this.p.loading && !this.p.context?.lastStatus) return div().flex_1().child(emptyNote(t, "Loading…"));
      return v_flex().flex_1().items_center().justify_center().gap(10).p(20)
        .child(div().text_size(12.5).text_color(t.muted).text_center().child("This folder isn't a Git repository."))
        .when(Boolean(this.p.root) && !this.p.on, el => el.child(h_flex().id("scm-init").h(28).px(12).items_center().rounded(7).bg(t.raised).text_size(12).cursor_pointer()
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.init(cx)).child("Initialize repository")));
    }
    if (!this.p.git) return div().flex_1().child(emptyNote(t, this.p.error ?? "Loading…"));
    const g = this.p.git.groups;
    this.shownTab = shownViewerTab();
    const small =(id, icon, label, action) => iconButton(t, id, I(icon), label, action, { size: 20, iconSize: 13 });
    const sections = [
      ...this.group(t, "merge", "Conflicts", g.merge, [small("merge-stage-all", "plus", "Stage all (mark resolved)", cx => this.stage(g.merge.map(i => i.path), cx))]),
      ...this.group(t, "staged", "Staged", g.staged, [small("staged-unstage-all", "minus", "Unstage all", cx => this.unstage(["."], cx))]),
      ...this.group(t, "changes", "Unstaged", g.changes, [
        small("changes-discard-all", "undo-2", "Discard all changes", cx => this.discardPaths(null, cx)),
        small("changes-stage-all", "plus", "Stage all changes", cx => this.stage(["."], cx)),
      ]),
    ];
    const clean = !g.merge.length && !g.staged.length && !g.changes.length;
    // The clean-tree note stands where the changes would be, above the stashes and the graph.
    if (clean) sections.push(emptyNote(t, "No changes"));
    sections.push(...this.stashRows(t), ...(this.p.git ? this.graph.render(t, cx) : []));
    return v_flex().flex_1().min_h(0)
      .child(this.commitBox(t))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("scm-list").absolute().inset_0().overflow_y_scroll().px(6).pb(8).gap(0).children(sections))
        .child(Scrollbar.vertical("scm-list").absolute().inset_0()));
  }
}
