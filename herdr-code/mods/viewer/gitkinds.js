// Git views of the viewer: a file's diff against the index, the staged version or HEAD (with stage,
// unstage and revert per hunk), and a commit's or stash's changes. Also opens such tabs.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { exec, appHome, writeTextFile, spaces, shared, setShared, run, notify, openOverlay, settings, window, panes } from "herdr";
import { mkdir } from "fs/promises";
import { parseDiff, DiffView, splitPreference } from "./diff.js";
import { hunkPatch, relTime } from "./gitparse.js";
import { chip, message, sep, baseName, kindOf, extOf } from "./util.js";
import { ImageDiff } from "./imagediff.js";
import { stat, copyText } from "./sys.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
export const git = (root, on, args, timeout) => exec("git", [...READ, ...args], { cwd: root, on, timeout });

// The Files panel's per-repository write queue (hexxt-files/repo.js `queued`; same global, same entry shape:
// change both together). One write at a time, and a stopped one is waited for only until its deadline.
const queues = globalThis[Symbol.for("herdr.gitQueue.v2")] ??= new Map();
export async function gitDo(root, on, args, timeout = 60000) {
  const key = JSON.stringify([on ?? null, root]), prev = queues.get(key);
  const entry = { settled: false, deadline: Math.max(Date.now(), prev?.deadline ?? 0) + timeout + 5000 };
  queues.set(key, entry);
  while (prev && !prev.settled && Date.now() < prev.deadline) await exec("sleep", ["0.1"]);
  entry.deadline = Date.now() + timeout + 5000;
  try {
    const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_EDITOR=true", "git", ...args], { cwd: root, on, timeout });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`);
    // Tells the Files panel to look again (its own writes do this through the shared status cache).
    setShared("files.gitDirty", { root, on: on ?? null, n: Date.now() });
    return r;
  } finally { entry.settled = true; if (queues.get(key) === entry) queues.delete(key); }
}

export function fail(title, e) {
  notify({ title, body: String(e?.message ?? e).slice(0, 600), level: "error" });
}

// Applies a patch to the index (cached) or the worktree, optionally in reverse.
async function apply(root, patch, { cached, reverse }) {
  const dir = `${appHome()}/mods/viewer/.state/git`;
  await mkdir(dir, { recursive: true });
  const file = `${dir}/${Date.now()}-${Math.random().toString(36).slice(2)}.patch`;
  await writeTextFile(file, patch, null);
  try {
    await gitDo(root, null, ["apply", ...(cached ? ["--cached"] : []), ...(reverse ? ["--reverse"] : []), "--whitespace=nowarn", file]);
  } finally {
    exec("rm", ["-f", file]).catch(() => {});
  }
}

// Opens a viewer tab for a Git view (a commit, a diff) in the shown space, or shows the one already open.
export async function openGitTab({ path, on, root, view, props, name, paneName, icon, keep = true }) {
  const space = spaces().find(s => s.active);
  if (!space) return;
  const tabs = shared("viewer.tabs") ?? {}, here = new Set(space.tabs.map(t => t.id));
  const same = Object.entries(tabs).find(([id, e]) => here.has(id) && e.view === view && e.path === path
    && (e.commit ?? null) === (props.commit ?? null) && Boolean(e.staged) === Boolean(props.staged));
  if (same) { run("tab.select", { id: same[0] }); return; }
  const r = await exec("herdr-app", ["do", "tab.new", "--space", space.id, "--name", name, "--mod", "viewer", "--props", JSON.stringify({ path, on, root, view, ...props })]);
  const made = JSON.parse(r.stdout || "{}");
  if (!made.tab) throw new Error(made.error || r.stderr.trim() || "Herdr didn't open the tab");
  const pane = made.pane ?? panes().find(p => p.terminal && p.terminal === made.terminal)?.pane;
  if (pane && paneName) run("pane.rename", { pane, name: paneName });
  setShared("viewer.tabs", { ...(shared("viewer.tabs") ?? {}), [made.tab]: { path, on, root, preview: !keep, icon, view, ...(props.commit ? { commit: props.commit } : {}), ...(props.staged ? { staged: true } : {}) } });
}

export function openCommit({ root, on, sha, path = null, short, subject }) {
  const name = short ?? sha.slice(0, 7);
  return openGitTab({ path: `${root}/${path ?? ""}#${sha}`, on, root, view: "commit", props: { commit: sha, file: path }, name,
    paneName: subject ? `${name}  ·  ${subject}` : name, icon: "mods/hexxt-files/icons/git.svg" }).catch(e => fail("Couldn't open the commit", e));
}

// One file's changes from Git. `against`: "index" (unstaged), "staged" or "head" (everything); "untracked"
// for a new file. Hunk actions follow VS Code: stage or revert unstaged hunks, unstage staged ones.
export class GitDiff {
  constructor(v, { root, rel, on, against, orig = null }) {
    this.v = v;
    this.root = root;
    this.rel = rel;
    this.orig = orig;
    this.on = on ?? null;
    this.against = against;
    this.split = splitPreference();
    this.full = false;
    this.scroll = ScrollHandle.new();
    this.vscroll = VirtualListScrollHandle.new();
  }

  // `full` shows the whole file around the changes rather than three lines of context.
  args() {
    // Fixed a/ b/ prefixes whatever diff.noprefix or diff.mnemonicPrefix say: the parser and git apply need them.
    const base = ["--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", ...(this.full ? ["-U100000"] : [])];
    if (this.against === "untracked") return ["diff", "--no-index", ...base, "--", "/dev/null", this.rel];
    // A staged rename compares with its old path, so it reads as a rename rather than a new file.
    if (this.against === "staged") return ["diff", "--cached", "-M", ...base, "--", ...(this.orig ? [this.orig] : []), this.rel];
    if (this.against === "head") return ["diff", "HEAD", ...base, "--", this.rel];
    return ["diff", ...base, "--", this.rel];
  }

  // Previous/next change and the whole-file switch, for a status bar.
  navigation(t) {
    if (!this.view?.rows.some(r => r.hunk !== undefined)) return [];
    const step = (id, icon, label, dir) => div().id(id).size(18).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label).on_click((_e, cx) => { this.view.step(dir); cx.notify(); })
      .child(svg(`mods/hexxt-files/i/${icon}.svg`).size(12));
    return [
      h_flex().gap(2).items_center()
        .child(step("diff-prev", "chevron-up", "Previous change", -1))
        .child(step("diff-next", "chevron-down", "Next change", 1)),
      // Long diffs draw rows that can't hold buttons: the stepped-to change's actions sit here instead.
      ...(this.view.long ? (() => {
        const h = this.view.currentHunk();
        return h ? this.hunkActions(h).map(a => chip(t, `cur-${a.id}`, a.label, a.run)) : [div().text_color(t.dim).child("Step to a change to stage it")];
      })() : []),
      chip(t, "diff-full", "Whole file", cx => { this.full = !this.full; cx.spawn(async cx => this.load(cx)); }, this.full),
      sep(t),
    ];
  }

  async load(cx) {
    try {
      const r = await git(this.root, this.on, this.args());
      // --no-index answers 1 when the files differ.
      if (r.code !== 0 && !(this.against === "untracked" && r.code === 1)) throw new Error(r.stderr.trim() || "git diff failed");
      this.text = r.stdout;
      const parsed = parseDiff(r.stdout);
      const split = this.view?.split ?? this.split;
      this.view = new DiffView(parsed, { split, wrap: this.view?.wrap, header: false, scroll: this.scroll, vscroll: this.vscroll, path: this.rel, actions: h => this.hunkActions(h) });
      this.error = null;
    } catch (e) {
      this.error = String(e?.message ?? e);
    } finally {
      cx?.notify();
    }
  }

  hunkActions(h) {
    if (this.on || this.busy) return [];
    const patch = () => hunkPatch(h.file.header, [h.header, ...h.lines]);
    const go = (label, opts) => cx => {
      if (this.busy) return;
      this.busy = true;
      cx.notify();
      cx.spawn(async cx => go2(label, opts, cx));
    };
    const go2 = async (label, opts, cx) => {
      try { await apply(this.root, patch(), opts); }
      catch (e) { fail(`${label} failed`, e); }
      finally { this.busy = false; await this.load(cx); this.v.impl?.gitChanged?.(cx); }
    };
    if (this.against === "index") return [
      { id: `stage-${h.index}`, label: "Stage", tooltip: "Stage this change", run: go("Stage", { cached: true }) },
      { id: `revert-${h.index}`, label: "Revert", tooltip: "Undo this change in the file", run: cx => this.v.confirmThen({
        title: "Revert this change?", detail: "The file goes back to the staged version for these lines.", label: "Revert" }, go("Revert", { reverse: true })) },
    ];
    // Reverse-applying one hunk of a staged rename would undo the whole rename: use Unstage file instead.
    if (this.against === "staged" && h.file.header.some(l => l.startsWith("rename from "))) return [];
    if (this.against === "staged") return [{ id: `unstage-${h.index}`, label: "Unstage", tooltip: "Unstage this change", run: go("Unstage", { cached: true, reverse: true }) }];
    return [];
  }

  body(t, size) {
    if (this.error) return message(t, "Can't show this diff", this.error);
    if (!this.view) return message(t, "Loading…");
    if (!this.view.rows.some(r => r.hunk !== undefined)) {
      const f = this.view.files[0];
      return message(t, f?.binary ? "Binary file" : "No changes",
        f?.binary ? "Git can't show a text diff for it." : this.against === "index" ? "No unstaged changes in this file" : this.against === "staged" ? "Nothing staged in this file" : "This file matches the last commit");
    }
    return this.view.body(t, size);
  }

  counts(t) {
    if (!this.view) return [];
    const { adds, dels } = this.view.totals();
    return [h_flex().gap(6).child(div().text_color(t.ansi2).child(`+${adds}`)).child(div().text_color(t.ansi1).child(`−${dels}`))];
  }
}

// The names of what a diff compares, the same everywhere.
export const LABEL = { index: "Unstaged", staged: "Staged", head: "Since last commit", untracked: "New file" };

// A tab showing one file's diff (opened from Source Control).
export class GitDiffKind {
  constructor(v) {
    this.v = v;
    const p = v.props;
    this.against = p.untracked ? "untracked" : p.staged ? "staged" : "index";
    this.diff = new GitDiff(v, { root: p.root, rel: p.rel, on: v.on, against: this.against, orig: p.orig ?? null });
    // Pictures are compared as pictures; an SVG can switch to its text diff.
    this.isImage = kindOf(p.rel) === "image";
    if (this.isImage) this.image = new ImageDiff(v, { root: p.root, rel: p.rel, on: v.on, against: this.against, orig: p.orig ?? null });
    this.svgText = false;
  }

  key(e, cx) {
    if (this.image && !this.svgText) return this.image.key(e, cx);
    return false;
  }

  // viewer.image-side / -swipe / -fade / -heat pick how an image diff shows.
  command(c, cx) {
    if (this.image && c.startsWith("image-")) { this.svgText = false; this.image.setMode(c.slice(6), cx); }
  }

  // Shows the other side after staging or unstaging the whole file, rather than an empty diff.
  compare(against, cx) {
    const old = this.diff;
    // Keep the Files panel's record and the pane title in step, so a click on the other group opens
    // (or reuses) the right tab.
    const tabs = shared("viewer.tabs") ?? {};
    const id = Object.keys(tabs).find(k => tabs[k].path === this.v.path && tabs[k].view === "diff" && Boolean(tabs[k].staged) === (this.against === "staged"));
    if (id) {
      const { staged: _was, ...rest } = tabs[id];
      setShared("viewer.tabs", { ...tabs, [id]: { ...rest, ...(against === "staged" ? { staged: true } : {}) } });
      const pane = panes().find(p => p.mod === "viewer" && p.tab === id);
      if (pane) run("pane.rename", { pane: pane.pane, name: `${old.rel.split("/").join("  ›  ")}  ·  ${LABEL[against]}` });
    }
    this.against = against;
    this.diff = new GitDiff(this.v, { root: old.root, rel: old.rel, on: old.on, against, orig: old.orig });
    this.diff.split = old.view?.split ?? old.split;
    if (this.image) {
      const { mode, split, fade } = this.image;
      this.image = Object.assign(new ImageDiff(this.v, { root: old.root, rel: old.rel, on: old.on, against, orig: old.orig }), { mode, split, fade });
    }
    cx.spawn(async cx => this.loadShown(cx));
  }

  // Only what's on screen is worked out: the picture comparison, or the text diff.
  async loadShown(cx) {
    if (this.image && !this.svgText) await this.image.load(cx);
    else await this.diff.load(cx);
  }

  // The stamp is taken before the diff, so a change landing while it runs is seen on the next tick.
  async load(cx) {
    if (!this.v.on) {
      const r = await git(this.diff.root, null, ["rev-parse", "--git-path", "index"]).catch(() => null);
      const p = r?.stdout.trim();
      this.indexPath = p && (p.startsWith("/") ? p : `${this.diff.root}/${p}`);
      this.stamp = await this.stampNow();
    }
    await this.loadShown(cx);
  }

  // Git replaces the index file on every write (a new inode); %Fm has sub-second precision.
  async stampNow() {
    const r = await stat("%i:%Fm:%z", [this.v.path, this.indexPath ?? "/dev/null"]).catch(() => null);
    return r?.stdout ?? null;
  }

  // Follows the file and the index: a save or a stage elsewhere updates the diff.
  tick(cx, n, shown) {
    if (!shown || n % 8 || this.v.on || this.checking || window()?.active === false) return false;
    this.checking = true;
    cx.spawn(async cx => {
      try {
        const now = await this.stampNow();
        if (now && now !== this.stamp) { this.stamp = now; await this.loadShown(cx); }
      } finally { this.checking = false; }
    });
    return false;
  }

  gitChanged(cx) { this.stampNow().then(s => { this.stamp = s; }); }

  body(t) { return this.image && !this.svgText ? this.image.body(t, this.v.size) : this.diff.body(t, this.v.size); }

  setSvgText(on, cx) {
    this.svgText = on;
    cx.spawn(async cx => this.loadShown(cx));
  }

  stage(cx, unstage) {
    const { root, rel, orig } = this.diff;
    cx.spawn(async cx => {
      try {
        if (unstage) {
          // A rename unstages both its paths; with no commit yet there's no HEAD to restore from.
          const paths = orig ? [rel, orig] : [rel];
          const head = (await git(root, this.v.on, ["rev-parse", "-q", "--verify", "HEAD"])).code === 0;
          await gitDo(root, this.v.on, head ? ["restore", "--staged", "--", ...paths] : ["rm", "--cached", "-q", "--", ...paths]);
        } else await gitDo(root, this.v.on, ["add", "-A", "--", rel]);
        this.compare(unstage ? "index" : "staged", cx);
      } catch (e) {
        fail(unstage ? "Unstage failed" : "Stage failed", e);
        await this.loadShown(cx);
      }
    });
  }

  status(t) {
    const pictures = this.image && !this.svgText;
    const shown = pictures ? this.image.status(t) : null;
    const left = [div().child(LABEL[this.against] ?? "Diff"), ...(pictures ? shown.left : this.diff.counts(t))];
    const right = pictures ? [...shown.right] : [...this.diff.navigation(t)];
    if (!pictures && this.diff.view) right.push(this.diff.view.layoutChips(t), sep(t));
    // An SVG is also text: its source diff is one click away.
    if (this.image && extOf(this.diff.rel) === "svg") right.push(chip(t, "svg-text", this.svgText ? "Picture" : "Source", cx => this.setSvgText(!this.svgText, cx)), sep(t));
    if (this.against === "staged") right.push(chip(t, "diff-unstage", "Unstage file", cx => this.stage(cx, true)), sep(t));
    else right.push(chip(t, "diff-stage", "Stage file", cx => this.stage(cx, false)), sep(t));
    right.push(chip(t, "diff-open", "Open file", cx => this.v.openFileTab(cx)), sep(t));
    return { left, right };
  }
}

// A commit's (or a stash's) changes, with its message on top.
export class CommitKind {
  constructor(v) {
    this.v = v;
    const p = v.props;
    this.root = p.root;
    this.ref = p.commit;
    this.stash = Boolean(p.stash);
    this.file = p.file ?? null;
    this.orig = p.orig ?? null;
    this.split = splitPreference();
    // One picture changed in a commit: compared as pictures, as the working-tree diff does.
    this.image = !this.stash && this.file && kindOf(this.file) === "image"
      ? new ImageDiff(v, { root: this.root, rel: this.file, on: v.on, against: "commit", orig: this.orig, commit: this.ref })
      : null;
    this.svgText = false;
  }

  get pictures() { return Boolean(this.image) && !this.svgText; }

  key(e, cx) {
    return this.pictures && this.image.info ? this.image.key(e, cx) : false;
  }

  command(c, cx) {
    if (this.image && c.startsWith("image-")) {
      if (this.svgText) this.setSvgText(false, cx);
      this.image.setMode(c.slice(6), cx);
    }
  }

  setSvgText(on, cx) {
    this.svgText = on;
    cx.spawn(async cx => this.load(cx));
  }

  async load(cx) {
    try {
      const fmt = "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%P%x1f%B%x1e";
      const head = await git(this.root, this.v.on, ["log", "-1", fmt, this.ref]);
      if (head.code !== 0) throw new Error(head.stderr.trim() || "Unknown commit");
      const [sha, short, author, mail, time, parents, body] = head.stdout.replace(/\x1e\s*$/, "").split("\x1f");
      this.info = { sha, short, author, mail, time: Number(time), parents: parents.split(" ").filter(Boolean), message: (body ?? "").trim() };
      if (this.pictures) {
        if (!this.image.info) await this.image.load(cx);
        this.view = new DiffView(parseDiff(""), { split: this.split });
        this.error = null;
        return;
      }
      const args = this.stash
        ? ["stash", "show", "-p", "--include-untracked", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", this.ref]
        // A renamed file names both paths, so Git pairs them as a rename rather than an add.
        : ["show", "--format=", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", "-M", "--first-parent", "-m", this.ref,
          ...(this.file ? ["--", ...(this.orig ? [this.orig] : []), this.file] : [])];
      const r = await git(this.root, this.v.on, args, 60000);
      if (r.code !== 0) throw new Error(r.stderr.trim() || "git show failed");
      this.view = new DiffView(parseDiff(r.stdout), { split: this.view?.split ?? this.split });
      this.error = null;
    } catch (e) {
      this.error = String(e?.message ?? e);
    } finally {
      cx.notify();
    }
  }

  body(t) {
    if (this.error) return message(t, "Can't show this commit", this.error);
    if (!this.info || !this.view) return message(t, "Loading…");
    const i = this.info, [subject, ...rest] = i.message.split("\n");
    const more = rest.join("\n").trim();
    // The whole body, up to 8 lines (the rest in the tooltip).
    const lines = more ? more.split("\n").slice(0, 8) : [];
    const HEAD = 62 + lines.length * 17 + (lines.length ? 4 : 0);
    return v_flex().size_full()
      .child(v_flex().h(HEAD).flex_none().px(16).py(10).gap(4).border_b(1).border_color(t.border)
        .child(div().truncate().text_size(14).font_semibold().text_color(t.foreground).child(subject || "(no message)"))
        .when(lines.length > 0, el => el.child(v_flex().id("commit-body").text_size(12).text_color(t.muted).tooltip(more)
          .children(lines.map(line => div().h(17).truncate().child(line || " ")))))
        .child(h_flex().gap(8).text_size(12).text_color(t.dim)
          .child(div().text_color(t.muted).child(i.author))
          .child(div().child(`${relTime(i.time)} · ${new Date(i.time * 1000).toLocaleString()}`))
          .child(div().id("commit-sha").font_family(settings().font_family).cursor_pointer().hover(s => s.text_color(t.foreground)).tooltip("Copy commit id")
            .on_click(() => { copyText(i.sha).catch(() => {}); notify({ title: "Commit id copied", body: i.sha, level: "success", timeout: 2500 }); })
            .child(i.short))
          .when(this.stash, el => el.child(div().child(this.ref)))))
      .child(div().flex_1().min_h(0).child(this.changes(t, { width: this.v.size.width, height: this.v.size.height - HEAD })));
  }

  // The commit's changes under its message: pictures for one image, a note for a binary file Git
  // can't show as text, else the diff.
  changes(t, size) {
    if (this.pictures) return this.image.body(t, size);
    const view = this.view;
    if (!view.rows.some(r => r.hunk !== undefined)) {
      const f = view.files[0], many = view.files.length > 1;
      if (!many) return message(t, f?.binary ? "Binary file" : "No changes", f?.binary ? "Git can't show a text diff for it." : "This commit doesn't change the file's text.");
    }
    return view.body(t, size);
  }

  status(t) {
    const left = [div().child(this.stash ? "Stash" : "Commit")];
    const svgChip = () => chip(t, "svg-text", this.svgText ? "Picture" : "Source", cx => this.setSvgText(!this.svgText, cx));
    const isSvg = this.image && extOf(this.file) === "svg";
    if (this.pictures) {
      const shown = this.image.status(t);
      return { left: [...left, ...shown.left], right: [...shown.right, ...(isSvg ? [svgChip(), sep(t)] : []),
        chip(t, "commit-all", "All files", cx => { this.file = null; this.image = null; this.view = null; this.v.startLoad(cx); }), sep(t)] };
    }
    if (this.view) {
      const n = this.view.files.length, { adds, dels } = this.view.totals();
      left.push(div().child(`${n} file${n === 1 ? "" : "s"}`),
        h_flex().gap(6).child(div().text_color(t.ansi2).child(`+${adds}`)).child(div().text_color(t.ansi1).child(`−${dels}`)));
    }
    const right = [];
    if (this.view) right.push(this.view.layoutChips(t), sep(t));
    if (isSvg) right.push(svgChip(), sep(t));
    if (this.file && !this.stash) right.push(chip(t, "commit-all", "All files", cx => { this.file = null; this.image = null; this.svgText = false; this.view = null; this.v.startLoad(cx); }), sep(t));
    return { left, right };
  }
}

export { baseName, openOverlay };
