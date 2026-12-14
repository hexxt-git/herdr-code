// The Files panel: an explorer with Git colours, Source Control (Changes) and project Search, switched from
// its header. The same mod also draws its overlays, chosen by props().kind: Quick Open (⌘P, "quick"),
// code search (⌃⌥F, "code"), the right-click menu ("menu") and the branch picker ("branches"). Mods can't import each other's
// files, so they live here together.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { readdir } from "fs/promises";
import { exec, watchFolder, theme, window, settings, props, spaces, shared, setShared, run, notify, checking, nextCommand, openOverlay, closeOverlay } from "herdr";
import { panelGrip, panelTitle, isCollapsed, collapsedPanel, isWide, panelFade } from "./grip.js";
import { MS } from "./motion.js";
import { decorations, groups, byName, watchImpact } from "./git.js";
import { location, under, baseName, dirName, gitDo, fail, repoStatus, scanDirty, copyText, icon, isDark, openFile, shownViewerTab, repaintNewIcons } from "./repo.js";
import { I, toneColor, iconButton, badge, folderDot, spinner, stop, press, look } from "./ui.js";
import { Changes } from "./scm.js";
import { Search } from "./search.js";
import { Prs } from "./prs.js";
import { ContextMenu, openMenu } from "./menu.js";
import { BranchPicker, openBranches } from "./branches.js";
import { QuickOpen, openQuick, noteRecent } from "./quick.js";
import { CodeSearch, openCode } from "./code.js";
import { openPath, revealPath, trashPaths } from "./sys.js";

const BUILD = Symbol("build");

export default class FilesMod extends View {
  init(_props, cx) {
    this.make(cx);
  }

  make(cx) {
    this.build = BUILD;
    const p = props() ?? {};
    if (p.kind === "menu") this.ui = new ContextMenu(cx);
    else if (p.kind === "branches") this.ui = new BranchPicker(cx);
    else if (p.kind === "quick") this.ui = new QuickOpen(cx);
    else if (p.kind === "code") this.ui = new CodeSearch(cx);
    else if (p.overlay) {
      // mod.open (⌘P) opens this in Herdr's dialog frame: reopen it as Quick Open.
      if (!checking()) { closeOverlay(p.overlay); openQuick(); }
      this.ui = { render: () => div() };
    } else this.ui = new Panel(cx);
  }

  render(cx) {
    // Saving a mod file reloads it in place and stops its tasks: start over with the new code.
    if (this.build !== BUILD && !this.rebuilding) {
      this.rebuilding = true;
      cx.timer.after(1, cx => { this.rebuilding = false; this.ui?.close?.(); this.make(cx); cx.notify(); });
    }
    return this.ui.render(cx);
  }

  close() {
    this.ui?.close?.();
  }
}

const key = memo => JSON.stringify(location(memo));
// The tree is a virtual list (only rows on screen are built), so it can hold big projects whole.
const PER_FOLDER = 5000, TOTAL = 50000, ROW = 26, INDENT = 16;
// Places (spaces' folders) whose tree, Git state and graph are kept for an instant return.
const SAVED_PLACES = 16;
const MODES = [["files", "Files"], ["changes", "Changes"], ["search", "Search"], ["prs", "PRs"]];

// Local folders are read in-process (no program started per folder); another machine's, or a folder
// fs can't read, through sh. Symbolic links to folders read as folders only through sh.
async function directory(path, on) {
  if (!on) {
    try {
      const list = await readdir(path, { withFileTypes: true });
      const out = [];
      for (const d of list) {
        if (d.name === ".git") continue;
        out.push({ name: d.name, dir: d.isDirectory() });
        if (out.length > PER_FOLDER) break;
      }
      return out;
    } catch {}
  }
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 5000 ] && break; done; test -d "$1"';
  const r = await exec("sh", ["-c", script, "files", path], { on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

const sh = (on, script, ...args) => exec("sh", ["-c", script, "files", ...args], { on });

// A mod command reaches every shown copy: the first panel on a repository takes it, the others let it go.
const claims = globalThis[Symbol.for("herdr.files.claims")] ??= new Map();
function claim(what) {
  const now = Date.now();
  if (now - (claims.get(what) ?? 0) < 1500) return false;
  claims.set(what, now);
  return true;
}

// hexxt-files.open:{"path","root","line","col","diff","terminal"} from bin/open, the `open` that Herdr terminals use.
// Chained, because openFile drops a waiting request when a newer one arrives.
let opening = Promise.resolve();
function openRequest(json) {
  let req;
  try { req = JSON.parse(json); } catch { return; }
  if (typeof req?.path !== "string") return;
  const goto = req.line ? { line: req.line, col: req.col ?? 1, len: 0 } : null;
  // `diff: "<repo path>"` opens the file's working-tree diff instead, as a click in Changes does.
  const diff = typeof req.diff === "string"
    ? { view: "diff", props: { staged: false, untracked: false, rel: req.diff }, paneName: `${req.diff.split("/").join("  ›  ")}  ·  Unstaged` }
    : {};
  const terminal = typeof req.terminal === "string" ? req.terminal : null;
  opening = opening.then(() => openFile({ path: req.path, root: req.root ?? null, keep: true, goto, terminal, ...diff }));
}

class Panel {
  constructor(cx) {
    this.mode = MODES.some(([m]) => m === localStorage.getItem("mode")) ? localStorage.getItem("mode") : "files";
    this.hideIgnored = localStorage.getItem("hideIgnored") === "1";
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set();
    this.repo = null; this.git = null;
    this.scroll = VirtualListScrollHandle.new();
    this.treeVersion = 0;
    this.handle = cx.focus_handle();
    this.editInput = InputState.new();
    this.editInput.on("submit", (_e, cx) => this.finishEdit(cx));
    this.editInput.on("blur", (_e, cx) => { if (this.edit) this.finishEdit(cx, true); });
    this.requestSeen = shared("files.request")?.n ?? 0;
    this.showSeen = 0;
    this.id = `panel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.changes = new Changes(this, cx);
    this.search = new Search(this, cx);
    this.prs = new Prs(this);
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
    // Commands (keys.json, the palette, herdr-app do): mode-files|changes|search, branches, code[:query] (⌃⌥F),
    // find:<text>, act:<action> (any action the menus offer for the panel's folder, e.g. act:stage-all).
    if (!checking()) cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "confirm") { const job = this.confirming; this.confirming = null; job?.(cx); }
        else if (c.startsWith("mode-")) { this.setMode(c.slice(5), cx); if (c === "mode-search") this.search.focusSoon(cx); }
        else if (c === "branches" && this.repo) openBranches({ root: this.repo.root, on: this.repo.on, centered: true });
        else if ((c === "code" || c.startsWith("code:")) && claim("code")) openCode(c.slice(5));
        else if (c.startsWith("find:")) { this.setMode("search", cx); this.search.query.set_value(c.slice(5)); this.search.run(cx); }
        else if (c.startsWith("act:") && claim(`${this.repo?.root ?? this.root}|${c}`)) this.act(c.slice(4), { rel: "", dir: true, root: true }, cx);
        else if (c.startsWith("open:") && claim(c)) openRequest(c.slice(5));
        cx.notify();
      }
    });
  }

  close() {
    this.context?.watch?.pending?.cancel();
    this.changes.close?.();
  }

  setMode(mode, cx) {
    if (this.mode === mode) return;
    this.mode = mode;
    if (!checking()) localStorage.setItem("mode", mode);
    if (mode === "search") this.search.focusSoon(cx);
    if (mode === "changes") this.changes.loadExtras(cx);
    cx.notify();
  }

  // ---- Refreshing: the folder listing and one shared `git status` per repository ----

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
    else if (context.relist?.size && now >= (context.relistAt ?? 0)) this.relist(context, cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (!paths.length || context.watch !== watch || !this.current(context)) continue;
          const { git, folders } = this.relevant(paths, root);
          if (git) context.dirtyAt = Date.now() + 1;
          else if (folders.size) {
            context.relist ??= new Set();
            for (const f of folders) context.relist.add(f);
            context.relistAt ??= Date.now() + 300;
          }
          if (git || folders.size) this.refreshIfDue(cx);
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  relevant(paths, root) {
    return watchImpact(paths, root, { ignored: this.git?.deco.ignored, prefix: this.repo?.prefix, open: this.folders });
  }

  // Re-reads only the open folders that changed, without asking Git.
  relist(context, cx) {
    const folders = [...context.relist];
    context.relist = null;
    context.relistAt = null;
    this.loading = true;
    this.loadingAt = Date.now();
    cx.spawn(async cx => {
      try {
        for (const path of folders) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context).catch(() => {});
        }
      } finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  current(context) {
    return this.context === context && key(this) === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(under(root, path), on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    const next = entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || byName(a.name, b.name));
    const old = this.entries.get(path);
    if (!old || old.length !== next.length || old.some((e, i) => e.name !== next[i].name || e.dir !== next[i].dir)) {
      this.entries.set(path, next);
      this.treeVersion++;
    }
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  // Our own change: look again now rather than at the next poll.
  refreshNow(cx) {
    if (this.repo) scanDirty(this.repo.root, this.repo.on);
    if (this.context) { this.context.catchUp = true; this.context.dirtyAt = Date.now() + 1; }
    // A scan whose task never started (or was stopped by a reload) leaves `loading` set: give up on it.
    if (this.loading && Date.now() - (this.loadingAt ?? 0) > 90000) this.loading = false;
    if (this.loading) this.again = true;
    else this.refresh(cx);
  }

  refresh(cx) {
    const { cwd, on } = location(this), next = key(this);
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        // What this place showed, so coming back shows it at once while it's checked again.
        this.saved.delete(this.context.key);
        this.saved.set(this.context.key, {
          folders: this.folders, entries: this.entries, repo: this.repo, git: this.git, limited: this.limited,
          changes: this.changes.snapshot(), prs: this.prs.snapshot(),
        });
        while (this.saved.size > SAVED_PLACES) this.saved.delete(this.saved.keys().next().value);
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on;
      this.entries = saved?.entries ?? new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.error = null; this.limited = saved?.limited ?? false; this.edit = null;
      this.repo = saved?.repo ?? null; this.git = saved?.git ?? null; this.flat = null; this.treeVersion++;
      this.loading = false;
      this.changes.visit(saved?.changes);
      this.prs.visit(saved?.prs);
      this.search.visit();
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading && Date.now() - (this.loadingAt ?? 0) > 90000) this.loading = false;
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting || context.catchUp,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.loadingAt = now;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        context.relist = null;
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context).catch(e => { if (!path) throw e; this.folders.delete(path); });
        }
        if (!this.repo || visiting) {
          const top = await exec("git", ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd, on }).catch(() => null);
          if (!this.current(context)) return;
          const [root, prefix] = top?.code === 0 ? top.stdout.split("\n") : [];
          this.repo = root ? { root, prefix: (prefix ?? "").replace(/\/$/, ""), on } : null;
        }
        let covered = dirtyAtListing;
        if (this.repo) {
          const scan = await repoStatus(this.repo.root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { parsed, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (parsed) {
            const g = groups(parsed.entries);
            this.git = { branch: parsed.branch, deco: decorations(parsed.entries), groups: g, total: g.merge.length + g.staged.length + g.changes.length, at: started };
            this.changes.scanned(cx);
            this.prs.scanned(cx);
          }
        } else {
          this.git = null;
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e?.message ?? e); }
      finally {
        if (this.context === context) this.loading = false;
        if (this.again) { this.again = false; this.refreshNow(cx); }
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    this.treeVersion++;
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else this.expand(path, cx);
    cx.notify();
  }

  expand(path, cx) {
    this.treeVersion++;
    this.folders.add(path);
    if (this.entries.has(path) || this.pending.has(path)) return;
    const context = this.context;
    this.pending.add(path);
    cx.spawn(async cx => {
      try { await this.loadFolder(path, context); }
      catch (e) { if (this.current(context)) this.error = String(e?.message ?? e); }
      finally { if (this.context === context) { this.pending.delete(path); this.treeVersion++; } cx.notify(); }
    });
  }

  collapseAll(cx) {
    this.treeVersion++;
    this.folders = new Set();
    for (const k of [...this.entries.keys()]) if (k) this.entries.delete(k);
    cx.notify();
  }

  // Opens the shown file's folders and scrolls to it, as VS Code's explorer follows the editor.
  reveal(path, cx) {
    if (!this.root || !path.startsWith(this.root + "/")) return;
    const rel = path.slice(this.root.length + 1), parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) this.expand(parts.slice(0, i).join("/"), cx);
    this.revealing = rel;
  }

  // ---- Git paths: the tree's paths are relative to the panel's folder, Git's to the repository ----

  repoPath(rel) {
    const p = this.repo?.prefix;
    return p ? (rel ? `${p}/${rel}` : p) : rel;
  }

  // ---- Running things ----

  // A Git command for the toolbar and menus: reports failure, then rescans. `spin` marks the panel busy
  // (the commit button and the sync icon), for the slow ones: commit, push, pull, fetch, stash.
  // Runs in a task of its own: a click handler's context is gone once the handler returns.
  gitRun(label, args, cx, { timeout = 60000, quiet = false, spin = true } = {}) {
    if (!this.repo) return Promise.resolve(false);
    const repo = this.repo;
    if (spin) { this.busy = label; cx.notify(); }
    return new Promise(resolve => cx.spawn(async cx => {
      let ok = false;
      try {
        await gitDo(repo.root, repo.on, args, timeout);
        ok = true;
      } catch (e) {
        if (!quiet) fail(`${label} failed`, e);
      } finally {
        if (spin) this.busy = null;
        this.refreshNow(cx);
        cx.notify();
        resolve(ok);
      }
    }));
  }

  // Asks with the confirm card; Confirm runs `job` here (through the hexxt-files.confirm command).
  confirm({ title, detail, label = "Confirm" }, job) {
    this.confirming = job;
    const glyph = /delete|drop|trash/i.test(label) ? "trash-2" : /discard|undo/i.test(label) ? "undo-2" : /abort/i.test(label) ? "x" : /stash/i.test(label) ? "archive" : "git-commit";
    openOverlay({ mod: "hexxt-confirm", kind: "dialog", frame: "none", width: 420, height: 168,
      props: { title, detail, confirm: label, program: { icon: I(glyph), tint: true }, command: { name: "hexxt-files.confirm" } } });
  }

  open(path, opts, cx) {
    cx?.spawn(async () => { await openFile({ path, on: this.on ?? null, root: this.repo?.root ?? this.root, ...opts }); });
  }

  // ---- The right-click menu and toolbar ask for work through shared "files.request" ----

  takeRequests(cx) {
    // A request from a key (⌘⇧E ⌘⇧F ⌃⇧G) also reaches a panel that only just opened for it; older ones
    // (a restart, a panel reopened later) are left alone.
    const show = shared("files.show");
    if (show && show.n !== this.showSeen && Date.now() - show.n < 3000) {
      this.showSeen = show.n;
      if (show.mode) this.setMode(show.mode, cx);
      if (show.mode === "search") {
        if (show.include !== undefined) this.search.setInclude(show.include, cx);
        this.search.focusSoon(cx);
      } else if (show.mode === "changes") cx.timer.after(40, () => this.changes.input.focus());
      else if (show.mode === "files") cx.timer.after(40, () => this.handle.focus());
    }
    const dirty = shared("files.gitDirty");
    if (dirty && dirty.n !== this.gitDirtySeen) {
      this.gitDirtySeen = dirty.n;
      if (this.repo && dirty.root === this.repo.root && (dirty.on ?? null) === (this.repo.on ?? null)) cx.timer.after(1, cx => this.refreshNow(cx));
    }
    const req = shared("files.request");
    if (!req || req.n === this.requestSeen) return;
    this.requestSeen = req.n;
    if (req.root !== this.root || (req.panel && req.panel !== this.id)) return;
    cx.timer.after(1, cx => { this.act(req.action, req.target ?? {}, cx); cx.notify(); });
  }

  act(action, target, cx) {
    // Source Control rows name files by repository path; the tree, by path under the panel's folder.
    const repo = this.repo, fromRepo = target.path !== undefined && repo;
    const dir = Boolean(target.dir);
    const abs = fromRepo ? under(repo.root, target.path) : under(this.root, target.rel ?? "");
    const rel = fromRepo ? (abs.startsWith(this.root + "/") ? abs.slice(this.root.length + 1) : "") : target.rel ?? "";
    const rp = fromRepo ? target.path : this.repoPath(rel);
    const folder = dir ? rel : dirName(rel);
    switch (action) {
      case "open": return this.open(abs, { keep: true }, cx);
      case "new-file": case "new-folder": return this.beginEdit({ kind: action, dir: target.root ? "" : folder }, cx);
      case "rename": return this.beginEdit({ kind: "rename", dir: dirName(rel), rel, value: baseName(rel) }, cx);
      case "duplicate": return this.duplicate(rel, cx);
      case "delete": return this.remove(rel, dir, cx);
      case "copy-path": return void copyText(abs).catch(e => fail("Couldn't copy", e));
      case "copy-relative": return void copyText(repo ? rp : rel).catch(e => fail("Couldn't copy", e));
      case "reveal": return void revealPath(abs).catch(() => {});
      case "terminal": return run("tab.new", { folder: dir ? abs : dirName(abs) });
      // Search runs from the repository's root (or the panel's folder outside Git).
      case "find-in-folder": {
        const at = repo ? rp : rel;
        return setShared("files.show", { mode: "search", include: at ? (dir ? `${at}/**` : at) : "", n: Date.now() });
      }
      case "collapse": return this.collapseAll(cx);
      case "refresh": return this.refreshNow(cx);
      case "undo-move": { const m = this.lastMove; this.lastMove = null; return m && this.moveNow(m.src, m.dest, cx, false); }
      case "toggle-ignored":
        this.hideIgnored = !this.hideIgnored;
        if (!checking()) localStorage.setItem("hideIgnored", this.hideIgnored ? "1" : "0");
        return;
      case "stage": return void this.changes.stage([rp || "."], cx);
      case "op-continue": return this.changes.operate("continue", cx);
      case "op-abort": return this.changes.operate("abort", cx);
      case "unstage": return void this.changes.unstage([rp || "."], cx);
      case "discard": return this.changes.discardPaths(rp ? [rp] : null, cx, target.untracked);
      case "open-changes": {
        // A file with only staged changes has nothing in the working-tree diff: show the staged one.
        const onlyStaged = target.staged && !this.git?.groups.changes.some(i => i.path === rp);
        return this.changes.openDiff({ path: rp, untracked: target.untracked }, onlyStaged, false, cx);
      }
      case "history": return this.open(abs, { keep: true, props: { mode: "history" } }, cx);
      case "blame": return this.open(abs, { keep: true, props: { mode: "blame" } }, cx);
      case "ignore": return this.ignore(rp, dir, cx);
      default: return action.startsWith("pr-") ? this.prs.act(action, target, cx) : this.changes.act(action, target, cx);
    }
  }

  beginEdit(edit, cx) {
    if (edit.dir) this.expand(edit.dir, cx);
    this.edit = edit;
    this.editInput.set_value(edit.value ?? "");
    if (edit.value) {
      const dot = edit.kind === "rename" && edit.value.lastIndexOf(".") > 0 ? edit.value.lastIndexOf(".") : edit.value.length;
      this.editInput.set_selected_range({ start: 0, end: dot });
    }
    cx.timer.after(30, () => this.editInput.focus());
    cx.notify();
  }

  finishEdit(cx, blurred = false) {
    const edit = this.edit;
    if (!edit || edit.busy) return;
    const name = this.editInput.value().trim();
    if (!name || (edit.kind === "rename" && name === edit.value)) { this.edit = null; cx.notify(); return; }
    if (/^\.\.?$/.test(name) || name.includes("\0")) { edit.error = "That name isn't allowed"; cx.notify(); return; }
    edit.busy = true;
    const on = this.on ?? null, target = under(this.root, edit.dir ? `${edit.dir}/${name}` : name);
    cx.spawn(async cx => {
      try {
        let r;
        if (edit.kind === "rename") r = await sh(on, '[ -e "$2" ] && { echo "A file or folder with that name already exists" >&2; exit 1; }; mkdir -p "$(dirname "$2")" && mv -n "$1" "$2"', under(this.root, edit.rel), target);
        else if (edit.kind === "new-folder") r = await sh(on, '[ -e "$1" ] && { echo "A file or folder with that name already exists" >&2; exit 1; }; mkdir -p "$1"', target);
        else r = await sh(on, '[ -e "$1" ] && { echo "A file or folder with that name already exists" >&2; exit 1; }; mkdir -p "$(dirname "$1")" && : > "$1"', target);
        if (r.code !== 0) throw new Error(r.stderr.trim() || "That didn't work");
        this.edit = null;
        const rel = target.slice(this.root.length + 1);
        if (edit.kind === "rename") setShared("viewer.rename", { from: under(this.root, edit.rel), to: target, n: Date.now() });
        if (edit.kind === "new-file") this.open(target, { keep: true }, cx);
        if (edit.kind === "new-folder") this.expand(rel, cx);
        this.refreshNow(cx);
      } catch (e) {
        edit.busy = false;
        edit.error = String(e?.message ?? e);
        if (blurred) { this.edit = null; fail(edit.kind === "rename" ? "Couldn't rename" : "Couldn't create it", e); }
      }
      cx.notify();
    });
  }

  duplicate(rel, cx) {
    const on = this.on ?? null;
    cx.spawn(async cx => {
      const r = await sh(on, 'src="$1"; dir=$(dirname "$src"); base=$(basename "$src"); case "$base" in .*.*|*.*) stem="${base%.*}"; ext=".${base##*.}";; *) stem="$base"; ext="";; esac; [ -d "$src" ] && { stem="$base"; ext=""; }; n=""; i=1; while [ -e "$dir/$stem copy$n$ext" ]; do i=$((i+1)); n=" $i"; done; cp -Rp "$src" "$dir/$stem copy$n$ext"', under(this.root, rel));
      if (r.code !== 0) fail("Couldn't duplicate", r.stderr.trim());
      this.refreshNow(cx);
    });
  }

  remove(rel, dir, cx) {
    const on = this.on ?? null, name = baseName(rel);
    this.confirm({
      title: `Delete ${dir ? "folder" : ""} “${name}”?`.replace("  ", " "),
      detail: on ? "It is deleted for good on that machine." : dir ? "The folder and everything in it go to the Trash." : "It goes to the Trash.",
      label: on ? "Delete" : "Move to Trash",
    }, cx => cx.spawn(async cx => {
      const r = on ? await sh(on, 'rm -rf -- "$1"', under(this.root, rel)) : await trashPaths([under(this.root, rel)]);
      if (r.code !== 0) fail(`Couldn't delete ${name}`, r.stderr.trim());
      this.refreshNow(cx);
    }));
  }

  ignore(rp, dir, cx) {
    if (!this.repo) return;
    const line = `/${rp}${dir ? "/" : ""}`;
    cx.spawn(async cx => {
      const r = await sh(this.repo.on, 'f="$1/.gitignore"; if [ -s "$f" ] && [ "$(tail -c 1 "$f")" != "" ]; then printf "\\n" >> "$f"; fi; printf "%s\\n" "$2" >> "$f"', this.repo.root, line);
      if (r.code !== 0) fail("Couldn't update .gitignore", r.stderr.trim());
      else notify({ title: "Added to .gitignore", body: line, level: "success", timeout: 3000 });
      this.refreshNow(cx);
    });
  }

  // Files dropped from Finder onto a folder are copied in.
  drop(paths, folder, cx) {
    if (this.on || !paths?.length) return;
    cx.spawn(async cx => {
      const r = await exec("cp", ["-Rn", ...paths, under(this.root, folder)]);
      if (r.code !== 0) fail("Couldn't copy the files here", r.stderr.trim());
      this.refreshNow(cx);
    });
  }

  // Dragging a row onto a folder moves it there.
  move(from, toFolder, cx) {
    if (!from || from === toFolder || toFolder.startsWith(from + "/") || dirName(from) === toFolder) return;
    const src = under(this.root, from), dest = under(this.root, toFolder ? `${toFolder}/${baseName(from)}` : baseName(from));
    this.moveNow(src, dest, cx, true);
  }

  moveNow(src, dest, cx, undoable) {
    cx.spawn(async cx => {
      const r = await sh(this.on ?? null, '[ -e "$2" ] && { echo "Something with that name is already there" >&2; exit 1; }; mv -n "$1" "$2"', src, dest);
      if (r.code !== 0) fail(`Couldn't move ${baseName(src)}`, r.stderr.trim());
      else {
        setShared("viewer.rename", { from: src, to: dest, n: Date.now() });
        // A drag is easy to make by accident: say what moved, with a way back.
        if (undoable) {
          this.lastMove = { src: dest, dest: src };
          const into = dirName(dest).slice(this.root.length + 1) || baseName(this.root);
          notify({ title: `Moved ${baseName(dest)} to ${into}`, body: "Click to undo", level: "info", timeout: 8000, action: { name: "hexxt-files.act:undo-move" } });
        }
      }
      this.refreshNow(cx);
    });
  }

  menuAt(target) {
    openMenu({ kind: "tree", panel: this.id, root: this.root, on: this.on ?? null, git: Boolean(this.repo), target });
  }

  // ---- Drawing ----

  // The name field of a rename or a new file, drawn over its row: a virtual list's rows can't hold an
  // input or handlers. `at` is the row's index in the tree.
  editRow(t, depth, dir, at) {
    const edit = this.edit;
    const name = this.editInput.value();
    const top = at * ROW - (this.scroll.offset().y ?? 0);
    return v_flex().absolute().left(6).right(6).top(top).bg(t.background)
      .child(h_flex().id("files-edit").h(ROW).flex_none().pl(8 + depth * INDENT).pr(8).gap(6).items_center()
        .child(dir ? svg(I("chevron-right")).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(image(icon(name || (dir ? "folder" : "file"), dir, false)).size(16).flex_none())
        .child(div().flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(5).bg(look(t).fieldFocus).when(Boolean(edit.error), el => el.border_1().border_color(t.ansi1))
          .on_mouse_down("left", stop)
          .child(Input.new(this.editInput).h_full().text_size(12.5).text_color(t.foreground))))
      .when(Boolean(edit.error), el => el.child(div().ml(8 + depth * INDENT + 34).mr(8).mb(2).px(7).py(3).rounded(5).bg(`${t.ansi1}22`).text_size(11.5).text_color(t.foreground).child(edit.error)));
  }

  // The tree's rows as data, top to bottom: entries ({ path, depth, entry, dir, open, ignored, rp, prefix }),
  // { pending } under a folder still loading, and { edit } where a new file's name is typed. Built again
  // only when the listing, the folds, Git or the edit changed; only the rows on screen become elements.
  flatRows() {
    const deco = this.git?.deco, edit = this.edit;
    const memo = [this.treeVersion, this.git, this.hideIgnored, edit, edit?.kind, edit?.dir, edit?.rel];
    if (this.flat && this.flatKey.every((v, i) => v === memo[i])) return this.flat;
    const out = [];
    const walk = (prefix, depth, parentIgnored) => {
      if (depth > 40) return;
      if (edit && edit.kind !== "rename" && edit.dir === prefix) out.push({ edit: true, depth, dir: edit.kind === "new-folder", path: "\0edit" });
      for (const entry of this.entries.get(prefix) ?? []) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        const rp = this.repoPath(path);
        const ignored = parentIgnored || Boolean(deco?.ignored.has(rp));
        if (ignored && this.hideIgnored) continue;
        const open = entry.dir && this.folders.has(path);
        out.push({ path, depth, entry, dir: entry.dir, open, ignored, rp, prefix, renaming: edit?.kind === "rename" && edit.rel === path });
        if (open) {
          if (this.pending.has(path) && !this.entries.has(path)) out.push({ pending: true, depth: depth + 1, path: `\0pending/${path}` });
          walk(path, depth + 1, ignored);
        }
      }
    };
    walk("", 0, false);
    this.flat = out;
    this.flatKey = memo;
    this.visible = out.map((r, index) => ({ ...r, index })).filter(r => r.entry);
    return out;
  }

  // One row, drawn inside the virtual list: no handlers here (the list's wrapper takes the pointer).
  treeRow(t, r, ctx) {
    if (r.pending) return h_flex().h(ROW).flex_none().pl(8 + r.depth * INDENT + 18).items_center().child(spinner(t, 11));
    if (r.edit || r.renaming) return div().h(ROW).flex_none();
    const { path, depth, entry, ignored, rp, open } = r;
    const deco = this.git?.deco;
    const fileDeco = !entry.dir && !ignored ? deco?.files.get(rp) : null;
    const folderTone = entry.dir && !ignored ? deco?.folders.get(rp) : null;
    const tone = ignored ? "ignored" : fileDeco?.tone ?? folderTone ?? null;
    const shown = !entry.dir && ctx.current === path;
    const dropping = entry.dir && this.dragging && this.dragging !== path && this.dropTarget === path;
    const cursor = this.cursor === path;
    return h_flex().relative().h(ROW).flex_none().pl(8 + depth * INDENT).pr(8).gap(6).items_center().rounded(6).cursor_pointer()
      .when(shown, el => el.bg(t.selected)).when(cursor && !shown, el => el.bg(t.hover)).when(dropping, el => el.bg(look(t).fieldFocus).border_1().border_color(t.muted))
      .hover(s => s.bg(shown ? t.selected : t.hover))
      .children(Array.from({ length: depth }, (_, i) => div().absolute().top(0).bottom(0).left(8 + i * INDENT + 6).w(1).bg(t.border)))
      .child(entry.dir ? svg(I(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(image(icon(path, entry.dir, open, isDark(t))).size(16).flex_none().when(ignored, el => el.opacity(0.6)))
      .child(div().flex_1().min_w(0).truncate().text_color(tone ? toneColor(t, tone) : t.foreground)
        .when(Boolean(fileDeco?.strike), el => el.line_through()).child(entry.name))
      .when(Boolean(fileDeco?.badge), el => el.child(badge(t, fileDeco.badge, fileDeco.tone)))
      .when(Boolean(folderTone) && !open, el => el.child(folderDot(t, folderTone)));
  }

  // The row under a pointer event on the list's wrapper, or null below the last row.
  rowAt(e) {
    const y = (e.local_position?.y ?? -1) / (settings().zoom || 1);
    if (y < 0) return null;
    const flat = this.flat ?? [];
    const r = flat[Math.floor((y + (this.scroll.offset().y ?? 0)) / ROW)];
    return r?.entry ? r : null;
  }

  clickRow(r, cx) {
    if (this.wasDrag) { this.wasDrag = false; return; }
    const now = Date.now();
    const double = this.lastClick?.path === r.path && now - this.lastClick.at < 450;
    this.lastClick = double ? null : { path: r.path, at: now };
    this.cursor = r.path;
    this.handle.focus();
    if (r.dir) { if (!double) this.toggle(r.path, cx); return; }
    this.open(under(this.root, r.path), { keep: double }, cx);
    // A single click previews and leaves the keyboard here (Enter renames); a double click goes to the file.
    if (!double) for (const ms of [120, 400]) cx.timer.after(ms, () => { if (this.cursor === r.path) this.handle.focus(); });
    cx.notify();
  }

  rowMenu(r) {
    const g = !r.dir && !r.ignored ? this.changeOf(r.rp) : null;
    this.cursor = r.path;
    this.menuAt({ rel: r.path, dir: r.dir, ignored: r.ignored, tracked: !r.ignored && !g?.untracked, changed: Boolean(g), staged: Boolean(g?.staged), unstaged: Boolean(g?.unstaged), untracked: Boolean(g?.untracked) });
  }

  // The explorer's keys, as on macOS: arrows move and fold, Enter (or F2) renames, Space previews,
  // ⌘↓ opens, ⌘⌫ deletes, ⌘C copies the path.
  treeKey(e, cx) {
    const rows = this.visible ?? [];
    if (!rows.length) return;
    let at = rows.findIndex(r => r.path === this.cursor);
    const row = rows[at];
    const move = i => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, i))];
      this.cursor = next.path;
      this.scroll.scroll_to_item(next.index);
    };
    const k = e.keystroke;
    if (k === "down") move(at < 0 ? 0 : at + 1);
    else if (k === "up") move(at < 0 ? 0 : at - 1);
    else if (k === "home") move(0);
    else if (k === "end") move(rows.length - 1);
    else if (!row) return;
    else if (k === "right") { if (row.dir && !row.open) this.toggle(row.path, cx); else if (row.dir) move(at + 1); }
    else if (k === "left") {
      if (row.dir && row.open) this.toggle(row.path, cx);
      else if (row.prefix) move(rows.findIndex(r => r.path === row.prefix));
    }
    else if (k === "enter" || k === "f2") this.act("rename", { rel: row.path, dir: row.dir }, cx);
    else if (k === "space" || k === "cmd-down") {
      if (row.dir) this.toggle(row.path, cx);
      else this.open(under(this.root, row.path), { keep: k === "cmd-down" }, cx);
    }
    else if (k === "cmd-backspace") this.act("delete", { rel: row.path, dir: row.dir }, cx);
    else if (k === "cmd-c") this.act("copy-path", { rel: row.path, dir: row.dir }, cx);
    else if (k === "cmd-alt-c") this.act("copy-relative", { rel: row.path, dir: row.dir }, cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // The Source Control item for a repository path, if it changed.
  changeOf(rp) {
    const g = this.git?.groups;
    if (!g) return null;
    const staged = g.staged.find(i => i.path === rp), change = g.changes.find(i => i.path === rp), merge = g.merge.find(i => i.path === rp);
    if (!staged && !change && !merge) return null;
    return { staged: Boolean(staged), unstaged: Boolean(change), untracked: Boolean(change?.untracked), merge: Boolean(merge) };
  }

  // Wide, the explorer is always on the left and the tabs pick the right side: Files there means Changes.
  sideMode() {
    return this.mode === "files" ? "changes" : this.mode;
  }

  modeActions(t, mode) {
    return mode === "files" ? [
      iconButton(t, "files-new-file", I("file-plus"), "New file", cx => this.act("new-file", { root: true }, cx)),
      iconButton(t, "files-new-folder", I("folder-plus"), "New folder", cx => this.act("new-folder", { root: true }, cx)),
      iconButton(t, "files-ignored", I(this.hideIgnored ? "eye-off" : "eye"), this.hideIgnored ? "Show ignored files" : "Hide ignored files", cx => { this.act("toggle-ignored", {}, cx); cx.notify(); }),
      iconButton(t, "files-collapse", I("list-collapse"), "Collapse folders", cx => this.collapseAll(cx)),
    ] : mode === "changes" ? this.changes.headerActions(t) : mode === "prs" ? this.prs.headerActions(t) : this.search.headerActions(t);
  }

  modeBody(t, mode, cx) {
    return mode === "files" ? this.tree(t) : mode === "changes" ? this.changes.render(t, cx)
      : mode === "prs" ? this.prs.render(t, cx) : this.search.render(t, cx);
  }

  header(t, wide = false) {
    const total = this.git?.total ?? 0;
    const shown = wide ? this.sideMode() : this.mode;
    // The selected mode's pill slides between the tabs; until the tabs are measured it sits in its tab.
    const modes = MODES.filter(([m]) => !wide || m !== "files");
    this.tabWidths ??= {};
    const at = modes.findIndex(([m]) => m === shown);
    const before = modes.slice(0, at).map(([m]) => this.tabWidths[m]);
    const measured = at >= 0 && this.tabWidths[shown] !== undefined && before.every(w => w !== undefined);
    const pill = measured && div().id(`mode-pill-${wide ? "wide" : "narrow"}`).absolute().top(2).h(24).rounded(6).bg(t.selected)
      .left(8 + before.reduce((sum, w) => sum + w + 1, 0)).w(this.tabWidths[shown])
      .transition("left", { duration: MS.slide, easing: "ease-out" }).transition("width", { duration: MS.slide, easing: "ease-out" });
    const tab = (mode, label) => {
      const on = shown === mode;
      return h_flex().id(`mode-${mode}`).h(24).px(7).gap(5).items_center().rounded(6).cursor_pointer()
        .on_size_change((size, cx) => {
          const w = size.width / settings().zoom;
          if (this.tabWidths[mode] !== w) { this.tabWidths[mode] = w; cx.notify(); }
        })
        .text_color(on ? t.foreground : t.muted).when(on, el => el.font_medium()).when(on && !measured, el => el.bg(t.selected))
        .hover(s => s.text_color(t.foreground))
        .accessibility_label(on ? `${label}, shown` : label)
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => this.setMode(mode, cx))
        .child(label)
        .when(mode === "changes" && total > 0, el => el.child(div().text_size(10.5).text_color(on ? t.muted : t.dim).child(String(total))))
        .when(mode === "prs" && this.prs.count > 0, el => el.child(div().text_size(10.5).text_color(on ? t.muted : t.dim).child(String(this.prs.count))));
    };
    // Wide: the tabs head the right column, with that mode's buttons beside them.
    if (wide) return h_flex().relative().h(34).flex_none().pl(8).pr(8).gap(1).items_center().text_size(12.5)
      .when(Boolean(pill), el => el.child(pill.top(5)))
      .children(modes.map(([m, label]) => tab(m, label)))
      .child(div().flex_1())
      .child(h_flex().gap(0).items_center().children(this.modeActions(t, shown)));
    const actions = this.modeActions(t, this.mode);
    return v_flex().flex_none()
      .child(h_flex().h(34).flex_none().pl(14).pr(8).items_center()
        .child(panelTitle("files", "File system", t))
        .child(div().flex_1())
        .child(h_flex().gap(0).items_center().children(actions)))
      .child(h_flex().relative().h(28).flex_none().px(8).gap(1).items_center().text_size(12.5)
        .when(Boolean(pill), el => el.child(pill))
        .children(modes.map(([m, label]) => tab(m, label))));
  }

  // The branch, its sync state and the folder: one quiet line under the header.
  gitBar(t) {
    const b = this.git?.branch, folder = this.root?.split(/[\\/]/).pop() ?? "";
    const folderLabel = div().id("files-root").min_w(0).truncate().text_color(t.dim)
      .when(Boolean(this.root) && !this.on, el => el.cursor_pointer().hover(s => s.text_color(t.foreground)).tooltip(this.root).on_click(() => { openPath(this.root).catch(() => {}); }))
      .child(folder);
    const row = h_flex().h(24).flex_none().px(14).gap(8).items_center().text_size(11.5).text_color(t.dim);
    if (!this.repo || !b) return row.child(folderLabel).child(div().flex_1());
    const name = b.head ?? `detached ${b.oid?.slice(0, 7) ?? ""}`.trim();
    const busy = Boolean(this.busy);
    const sync = b.upstream
      ? h_flex().id("files-sync").h(20).px(5).gap(4).items_center().rounded(5).cursor_pointer().text_color(b.ahead || b.behind ? t.muted : t.dim)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(busy ? `${this.busy}…` : b.ahead || b.behind ? `Sync: pull ${b.behind}, push ${b.ahead} (${b.upstream})` : `Up to date with ${b.upstream}. Click to fetch`)
        .on_click((_e, cx) => this.changes.sync(cx))
        .child(busy ? spinner(t, 11) : svg(I("refresh-cw")).size(11))
        .when(b.behind > 0, el => el.child(h_flex().gap(1).items_center().child(svg(I("arrow-down")).size(10)).child(String(b.behind))))
        .when(b.ahead > 0, el => el.child(h_flex().gap(1).items_center().child(svg(I("arrow-up")).size(10)).child(String(b.ahead))))
      : b.head ? h_flex().id("files-publish").h(20).px(5).gap(4).items_center().rounded(5).cursor_pointer()
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Publish this branch to origin")
        .on_click((_e, cx) => this.changes.publish(cx))
        .child(busy ? spinner(t, 11) : svg(I("cloud-upload")).size(12)).child("Publish") : null;
    return row
      .child(h_flex().id("files-branch").min_w(0).h(20).px(5).ml(-5).gap(5).items_center().rounded(5).cursor_pointer().text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Switch branch")
        .on_mouse_down("left", press)
        .on_click(() => openBranches({ root: this.repo.root, on: this.repo.on }))
        .child(svg(I("git-branch")).size(12).flex_none())
        .child(div().min_w(0).truncate().child(name)))
      .when(Boolean(this.operation), el => el.child(h_flex().id("files-op").h(20).px(6).items_center().rounded(5).cursor_pointer()
        .text_color(t.ansi3).bg(`${t.ansi3.slice(0, 7)}18`).hover(s => s.bg(`${t.ansi3.slice(0, 7)}2a`))
        .tooltip(`A ${this.operation} is in progress. Click to continue or abort`)
        .on_mouse_down("left", press)
        .on_click(() => { openMenu({ kind: "scm", fromButton: true, panel: this.id, root: this.root, on: this.on ?? null,
          target: { operation: this.operation, conflicts: this.git?.groups.merge.length ?? 0, upstream: Boolean(b.upstream), hasHead: true,
            staged: this.git?.groups.staged.length ?? 0, changes: this.git?.groups.changes.length ?? 0 } }); })
        .child({ merge: "Merging", rebase: "Rebasing", "cherry-pick": "Cherry-picking", revert: "Reverting" }[this.operation])))
      .when(Boolean(sync), el => el.child(sync))
      .child(div().flex_1())
      // The folder's name only when the sidebar's space doesn't already say it.
      .when(folder !== spaces().find(s => s.active)?.name, el => el.child(folderLabel));
  }

  // A virtual list: however many files are open, only the ~40 rows on screen are built and painted.
  // Rows can't hold handlers, so the wrapper finds the row under the pointer (fixed ROW heights).
  tree(t) {
    const flat = this.flatRows();
    const current = this.followed && this.root && this.followed.startsWith(this.root + "/") ? this.followed.slice(this.root.length + 1) : null;
    if (this.revealing) {
      const at = flat.findIndex(r => r.path === this.revealing);
      if (at >= 0) { this.scroll.scroll_to_item(at, "center"); this.revealing = null; }
    }
    const ctx = { current };
    const editAt = this.edit ? flat.findIndex(r => r.edit || r.renaming) : -1;
    const empty = !this.entries.get("")?.length && !this.edit;
    const height = Math.max(0, (this.treeHeight ?? 0) - 6);
    const target = r => r ? (r.dir ? r.path : r.prefix) : "";
    return div().id("files-tree-box").flex_1().min_h(0).relative()
      .on_size_change((size, cx) => {
        const h = size.height / (settings().zoom || 1);
        if (h !== this.treeHeight) { this.treeHeight = h; cx.notify(); }
      })
      .child(div().id("files-tree-hit").absolute().inset_0().px(6)
        .on_mouse_down("left", (e) => {
          const r = this.rowAt(e);
          this.wasDrag = false;
          this.pressed = r ? { path: r.path, x: e.position?.x, y: e.position?.y } : null;
        })
        .on_mouse_up("left", (e, cx) => {
          const from = this.dragging;
          this.pressed = null;
          if (!from) return;
          this.dragging = null; this.dropTarget = null;
          this.move(from, target(this.rowAt(e)), cx);
          cx.notify();
        })
        .on_mouse_move((e, cx) => {
          const r = this.rowAt(e);
          this.overRow = r;
          if (!this.dragging) return;
          const to = target(r);
          if (this.dropTarget !== to) { this.dropTarget = to; cx.notify(); }
        })
        .on_mouse_down("right", (e, cx) => {
          cx.stop_propagation();
          const r = this.rowAt(e);
          if (r) this.rowMenu(r);
          else this.menuAt({ rel: "", dir: true, root: true });
        })
        .when(!this.on, el => el.on_drop((e, cx) => this.drop(e.paths, target(this.overRow), cx)))
        // The name field sits over its row and follows it when the list scrolls.
        .on_scroll_wheel((_e, cx) => { if (this.edit) cx.timer.after(16, cx => cx.notify()); })
        .child(v_virtual_list("files-tree", flat.length, ROW, i => flat[i].path, range => {
          const out = [];
          for (let i = range.start; i < range.end; i++) out.push(this.treeRow(t, flat[i], ctx));
          return out;
        }).track_scroll(this.scroll).h(height).w_full()
          .on_item_click((key, cx) => { const r = flat.find(x => x.path === key); if (r?.entry) this.clickRow(r, cx); })))
      .when(editAt >= 0, el => el.child(this.editRow(t, flat[editAt].depth, this.edit.kind === "new-folder" || Boolean(flat[editAt].dir), editAt)))
      .when(Boolean(this.error) || empty, el => el.child(div().absolute().top(0).left(6).right(6).p(8).text_size(12).text_color(t.dim)
        .child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
      .when(this.limited, el => el.child(div().absolute().bottom(0).left(6).right(6).p(8).bg(t.background).text_size(11).text_color(t.dim)
        .child("File list limited to 5,000 entries per folder and 50,000 total")))
      .child(Scrollbar.vertical("files-tree").absolute().inset_0());
  }

  render(cx) {
    return panelFade(this, "files", this.body(cx), cx);
  }

  body(cx) {
    if (key(this) !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    this.takeRequests(cx);
    const tab = shownViewerTab();
    const current = tab && !tab.view && (tab.on ?? null) === (this.on ?? null) ? tab.path : null;
    if (current !== this.followed) {
      this.followed = current;
      if (current) { if (!checking()) noteRecent(current); this.reveal(current, cx); }
    }
    const t = theme();
    if (isCollapsed("files")) return collapsedPanel(this, "files", "File system", t);
    const bare = props()?.bare === true;
    const wide = isWide(this);
    if (wide && this.mode === "files" && !this.wideExtras) { this.wideExtras = true; this.changes.loadExtras(cx); }
    // Wide: the explorer in a fixed column on the left, the other modes on the right.
    const content = !wide ? [this.header(t), this.gitBar(t), this.modeBody(t, this.mode, cx)] : [
      h_flex().h(34).flex_none().pl(14).pr(8).items_center().child(panelTitle("files", "File system", t)),
      this.gitBar(t),
      h_flex().flex_1().min_h(0).items_stretch()
        .child(v_flex().w(Math.min(360, Math.round((this.panelWidth ?? 0) * 0.42))).flex_none().min_h(0)
          .child(h_flex().h(34).flex_none().pl(14).pr(4).items_center().text_size(11.5).text_color(t.dim)
            .child("Explorer").child(div().flex_1())
            .child(h_flex().gap(0).items_center().children(this.modeActions(t, "files"))))
          .child(this.tree(t)))
        .child(div().w(1).flex_none().my(8).bg(t.border))
        .child(v_flex().flex_1().min_w(0).min_h(0)
          .child(this.header(t, true))
          .child(this.modeBody(t, this.sideMode(), cx))),
    ];
    repaintNewIcons(cx);
    if (this.repaint) { this.repaint = false; cx.timer.after(16, cx => cx.notify()); }
    return v_flex().id("files").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.edit) { this.edit = null; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
        else if (this.mode === "files" && !this.edit) this.treeKey(e, cx);
      })
      // Dragging a row: it becomes a drag once the pointer has moved a few pixels with the button held.
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") {
          if (this.pressed || this.dragging) { this.pressed = null; this.dragging = null; this.dropTarget = null; cx.notify(); }
          return;
        }
        const p = this.pressed;
        if (p && !this.dragging && p.x !== undefined && Math.hypot(e.position.x - p.x, e.position.y - p.y) > 6) {
          this.dragging = p.path; this.wasDrag = true; cx.notify();
        }
      })
      .children(content)
      .child(panelGrip(this, "files", t));
  }
}
