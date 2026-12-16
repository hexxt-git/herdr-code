// A pull request in a viewer tab (props { view: "pr", pr, file?, tab? }), with GitHub's whole review here, laid
// out like GitHub's current pull request page in this setup's look (filled surfaces, no outlines):
// Overview (merge status, description, the conversation with reply and resolve, a sidebar of reviewers and
// actions), Commits, Checks and Files changed. In Files changed a click on a line number picks the line: comment
// on it at once, or add it to a pending review that goes out with Comment, Approve or Request changes.
// Everything goes through gh. Pending comments are kept in shared "viewer.prReview" until sent.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, VirtualListScrollHandle, TextareaState, Textarea, TextView } from "gpui-base";
import { exec, shared, setShared, settings, notify, window, appHome } from "herdr";
import { parseDiff, DiffView, splitPreference } from "./diff.js";
import { chip, sep, message, toggle, pref, setPref, kindOf, extOf } from "./util.js";
import { git, openCommit, fail } from "./gitkinds.js";
import { ImageDiff } from "./imagediff.js";
import { openPath, copyText } from "./sys.js";
import { relTime } from "./gitparse.js";
import { checks, checksLabel, latestChecks, checkState, checkName, checkUrl, review, timeline, isBot, fileDiff, changeOf, mergeMethod, githubMarkdown } from "./prmodel.js";

const FIELDS = "number,title,body,author,state,isDraft,baseRefName,baseRefOid,headRefName,headRefOid,url,createdAt,updatedAt,additions,deletions,changedFiles,files,reviewDecision,statusCheckRollup,reviews,latestReviews,reviewRequests,assignees,labels,comments,commits,mergeStateStatus";
const THREADS = `query($owner:String!,$name:String!,$n:Int!){viewer{login} repository(owner:$owner,name:$name){pullRequest(number:$n){id viewerDidAuthor
reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine diffSide comments(first:100){nodes{id databaseId body author{login} createdAt}}}}
files(first:100){nodes{path viewerViewedState}}}}}`;
const HEAD = 128, LIST = 260, PANE = 360, SIDE = 250;
const TABS = [["overview", "Overview", "message-square"], ["commits", "Commits", "git-commit"], ["checks", "Checks", "circle-check"], ["files", "Files changed", "files"]];
const CHECK_ICON = { pass: "circle-check", fail: "circle-x", run: "circle-dot", skip: "circle-minus" };
const ORDER = { fail: 0, run: 1, pass: 2, skip: 3 };
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const I = name => `mods/hexxt-files/i/${name}.svg`;
const tint = (c, a) => `${c.slice(0, 7)}${a}`;
const secs = iso => Date.parse(iso) / 1000;
const baseName = p => p.split("/").pop();
const day = iso => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const ENTITY = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#x27;": "'", "&nbsp;": " " };
const snippet = text => text.replace(/<[^>]+>/g, " ").replace(/&(amp|lt|gt|quot|nbsp|#39|#x27);/g, m => ENTITY[m]).replace(/\\(.)/g, "$1")
  .replace(/[#*`>_|~[\]!]/g, "").replace(/\s+/g, " ").trim().slice(0, 160);
const stop = (_e, cx) => cx.stop_propagation();

// The Settings/toast look on the tab's #0f0f0f: filled steps instead of outlines. Light keeps the theme.
function palette(t) {
  return settings().dark
    ? { card: "#151515", field: "#1d1d1d", fieldOn: "#232323", hover: "#ffffff0f", line: "#ffffff0d", text: "#e5e5e5", muted: "#a1a1a1", dim: "#707070",
      solid: "#e5e5e5", solidText: "#0f0f0f", green: t.ansi2, red: t.ansi1, yellow: t.ansi3, purple: t.ansi5, blue: t.ansi4, bg: t.background }
    : { card: t.surface, field: t.raised, fieldOn: t.hover, hover: t.hover, line: t.border, text: t.foreground, muted: t.muted, dim: t.dim,
      solid: t.solid, solidText: t.solid_foreground, green: t.ansi2, red: t.ansi1, yellow: t.ansi3, purple: t.ansi5, blue: t.ansi4, bg: t.background };
}

// gh api prints GitHub's error body on stdout and a short line on stderr.
function apiError(r) {
  try {
    const j = JSON.parse(r.stdout);
    const more = (j.errors ?? []).map(e => (typeof e === "string" ? e : e.message ?? e.code)).filter(Boolean).join("; ");
    if (j.message) return more ? `${j.message}: ${more}` : j.message;
  } catch {}
  return r.stderr.trim() || "GitHub refused the request";
}

// kind: "solid" (the one main action), "quiet" (filled), "ghost" (text until hovered). `tone` colours the text.
function button(p, id, label, onClick, { kind = "quiet", tone = null, disabled = false, ic = null, small = false } = {}) {
  const bg = kind === "solid" ? p.solid : kind === "quiet" ? p.field : null;
  const fg = kind === "solid" ? p.solidText : tone ?? p.text;
  return h_flex().id(id).h(small ? 24 : 30).px(small ? 9 : 12).gap(6).flex_none().items_center().justify_center().rounded(small ? 6 : 8)
    .text_size(small ? 11.5 : 12.5).font_medium().text_color(fg)
    .when(Boolean(bg), el => el.bg(bg))
    .on_mouse_down("left", stop)
    .when(disabled, el => el.opacity(0.4))
    .when(!disabled, el => el.cursor_pointer()
      .hover(s => kind === "solid" ? s.opacity(0.88) : s.bg(kind === "quiet" ? p.fieldOn : p.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
    .when(Boolean(ic), el => el.child(svg(I(ic)).size(small ? 12 : 13)))
    .child(label);
}

export class PrKind {
  constructor(v) {
    this.v = v;
    const p = v.props;
    this.root = p.root;
    this.on = v.on ?? null;
    this.n = Number(p.pr);
    this.file = p.file ?? null;
    this.tab = p.tab === "conversation" ? "overview" : p.tab ?? (this.file ? "files" : "overview");
    this.tabSeen = shared("viewer.prTab")?.n ?? 0;
    this.split = splitPreference();
    this.svgText = false;
    this.paneOpen = pref("pr.pane", true);
    this.filter = ["all", "unresolved", "mine"].includes(p.filter) ? p.filter : "all";
    this.scroll = ScrollHandle.new();
    this.vscroll = VirtualListScrollHandle.new();
    this.pageScroll = ScrollHandle.new();
    this.wantConversation = Boolean(p.filter);
    this.selected = null;
    this.expanded = new Set();
    this.replyTo = null;
    this.avatars = new Set();
    this.avTried = new Set();
    this.avWanted = new Set();
    this.texts = { composer: "", reply: "", summary: "" };
    this.focusOn = null;
    this.composer = this.textarea("composer", 3);
    this.reply = this.textarea("reply", 2);
    this.summary = this.textarea("summary", 3);
  }

  textarea(key, rows) {
    const s = TextareaState.new({ rows });
    s.set_auto_grow(rows, 14);
    s.set_soft_wrap(true);
    s.on("change", (_e, cx) => {
      const had = Boolean(this.texts[key].trim());
      this.texts[key] = s.value();
      if (had !== Boolean(this.texts[key].trim())) cx.notify();
    });
    s.on("focus", (_e, cx) => { this.focusOn = key; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focusOn === key) this.focusOn = null; cx.notify(); });
    return s;
  }

  // A GitHub body as plain Markdown, worked out once per text.
  md(text) {
    this.mdCache ??= new Map();
    let out = this.mdCache.get(text);
    if (out === undefined) { out = githubMarkdown(text); this.mdCache.set(text, out); }
    return out;
  }

  setText(key, value) { this[key].set_value(value); this.texts[key] = value; }

  // ---- gh ----

  gh(args, timeout = 60000) {
    return exec("env", ["GH_PROMPT_DISABLED=1", "gh", ...args], { cwd: this.root, on: this.on, timeout });
  }

  async ghOk(args, timeout) {
    const r = await this.gh(args, timeout);
    if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `gh ${args[0]} failed`);
    return r.stdout;
  }

  // A REST call with a JSON body ({owner}/{repo} in the endpoint are this repository's).
  async api(method, endpoint, body) {
    const r = await exec("sh", ["-c", 'printf "%s" "$1" | GH_PROMPT_DISABLED=1 gh api --method "$2" "$3" --input -', "sh", JSON.stringify(body), method, endpoint],
      { cwd: this.root, on: this.on, timeout: 60000 });
    if (r.code !== 0) throw new Error(apiError(r));
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  }

  // Strings go as -f (raw); numbers and gh's {owner}/{repo} placeholders as -F.
  async gql(query, vars) {
    const args = ["api", "graphql", "-f", `query=${query}`];
    for (const [k, val] of Object.entries(vars)) args.push(typeof val === "number" || /^\{(owner|repo)\}$/.test(val) ? "-F" : "-f", `${k}=${val}`);
    const out = JSON.parse(await this.ghOk(args));
    if (out.errors?.length) throw new Error(out.errors[0].message);
    return out.data;
  }

  // ---- Loading ----

  async load(cx) {
    await Promise.all([this.loadMeta(), this.loadThreads(), this.loadBranch()]);
    if (this.tab === "files") await this.loadDiff();
    cx.notify();
  }

  async loadMeta() {
    try {
      this.pr = JSON.parse(await this.ghOk(["pr", "view", String(this.n), "--json", FIELDS]));
      this.error = null;
    } catch (e) { this.error = String(e?.message ?? e); }
  }

  async loadThreads() {
    try {
      const d = await this.gql(THREADS, { owner: "{owner}", name: "{repo}", n: this.n }), p = d.repository.pullRequest;
      this.me = d.viewer?.login ?? null;
      this.prId = p.id;
      this.mine = p.viewerDidAuthor;
      this.threads = p.reviewThreads.nodes;
      this.viewed = new Map(p.files.nodes.map(f => [f.path, f.viewerViewedState === "VIEWED"]));
    } catch (e) { this.threadsError = String(e?.message ?? e); }
  }

  async loadBranch() {
    const r = await git(this.root, this.on, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => null);
    this.branch = r?.code === 0 ? r.stdout.trim() : null;
  }

  async loadDiff() {
    if (this.diffLoading) return;
    this.diffLoading = true;
    try {
      this.diffText = await this.ghOk(["pr", "diff", String(this.n), "--color", "never"], 120000);
      this.diffOid = this.pr?.headRefOid;
      this.diffError = null;
      this.buildView();
    } catch (e) { this.diffError = String(e?.message ?? e); }
    finally { this.diffLoading = false; }
  }

  buildView() {
    if (this.diffText == null) return;
    const old = this.view;
    const kind = this;
    this.view = new DiffView(parseDiff(this.file ? fileDiff(this.diffText, this.file) : this.diffText), {
      split: old?.split ?? this.split, wrap: old?.wrap, scroll: this.scroll, vscroll: this.vscroll, path: this.file,
      review: { mark: key => kind.marks?.get(key) ?? null, get selected() { return kind.selected?.key ?? null; }, onLine: (a, cx) => kind.pick(a, cx) },
    });
    this.buildImage();
  }

  // One picture picked in Files changed: compared as pictures, its two versions fetched from GitHub.
  buildImage() {
    const rel = this.file, head = this.pr?.headRefOid;
    if (!rel || kindOf(rel) !== "image" || !head) { this.image = null; return; }
    if (this.image?.rel === rel && this.image.head === head) return;
    const orig = /^rename from (.*)$/m.exec(fileDiff(this.diffText ?? "", rel))?.[1] ?? null;
    const old = this.image;
    this.image = new ImageDiff(this.v, { root: this.root, rel, on: this.on, against: "pr", orig, read: (side, out) => this.readSide(side, side === "old" ? orig ?? rel : rel, out) });
    this.image.head = head;
    if (old) Object.assign(this.image, { mode: old.mode, split: old.split, fade: old.fade });
  }

  // GitHub compares a pull request from where its branch left the base, not the base's tip.
  async mergeBase() {
    const head = this.pr.headRefOid;
    if (this.base?.head !== head) {
      const sha = (await this.ghOk(["api", `repos/{owner}/{repo}/compare/${this.pr.baseRefOid}...${head}?per_page=1`, "--jq", ".merge_base_commit.sha"])).trim();
      this.base = { head, sha };
    }
    return this.base.sha;
  }

  async readSide(side, path, out) {
    const ref = side === "old" ? await this.mergeBase() : this.pr.headRefOid;
    const endpoint = `repos/{owner}/{repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${ref}`;
    const r = await exec("sh", ["-c", 'GH_PROMPT_DISABLED=1 gh api -H "Accept: application/vnd.github.raw" "$1" > "$2"', "sh", endpoint, out],
      { cwd: this.root, on: this.on, timeout: 120000 });
    return r.code === 0;
  }

  get pictures() { return Boolean(this.image) && !this.svgText; }

  setSvgText(on, cx) {
    this.svgText = on;
    cx.notify();
  }

  command(c, cx) {
    if (this.image && c.startsWith("image-")) { this.svgText = false; this.image.setMode(c.slice(6), cx); }
  }

  // Every 60 s while shown: new comments, reviews and checks; the diff again only after new commits.
  tick(cx, n, shown) {
    if (!shown || n % 240 || this.refreshing || this.busy || window()?.active === false) return false;
    this.refreshing = true;
    cx.spawn(async cx => {
      try {
        await Promise.all([this.loadMeta(), this.loadThreads()]);
        if (this.diffText != null && this.pr?.headRefOid !== this.diffOid) await this.loadDiff();
      } finally { this.refreshing = false; cx.notify(); }
    });
    return false;
  }

  // GitHub avatars, fetched once into the viewer's cache; a letter stands in until one arrives (or when there's none).
  fetchAvatars(cx) {
    const want = [...this.avWanted].filter(l => !this.avTried.has(l));
    if (!want.length) return;
    for (const l of want) this.avTried.add(l);
    cx.spawn(async cx => {
      const r = await exec("sh", ["-c", 'd="$1"; shift; mkdir -p "$d"; for l; do f="$d/$l.png"; [ -s "$f" ] || curl -fsSL -m 10 -o "$f" "https://github.com/$l.png?size=64" || rm -f "$f"; [ -s "$f" ] && echo "$l"; done; true',
        "sh", `${appHome()}/mods/viewer/.cache/avatars`, ...want], { timeout: 60000 }).catch(() => null);
      for (const l of (r?.stdout ?? "").split("\n").filter(Boolean)) this.avatars.add(l);
      this.v.pictureAdded();
      cx.notify();
    });
  }

  // ---- Pending review ----

  get draftKey() { return `${this.on ?? ""}:${this.root}#${this.n}`; }
  drafts() { return (shared("viewer.prReview") ?? {})[this.draftKey] ?? []; }
  setDrafts(list) {
    const all = { ...(shared("viewer.prReview") ?? {}) };
    if (list.length) all[this.draftKey] = list; else delete all[this.draftKey];
    setShared("viewer.prReview", all);
  }

  // Gutter marks: open threads, resolved ones, then pending comments.
  buildMarks() {
    const map = new Map();
    for (const th of this.threads ?? []) {
      if (th.line == null) continue;
      const k = `${th.path}|${th.diffSide}|${th.line}`;
      if (map.get(k) !== "thread") map.set(k, th.isResolved ? "resolved" : "thread");
    }
    for (const d of this.drafts()) {
      const k = `${d.path}|${d.side}|${d.line}`;
      if (map.get(k) !== "thread") map.set(k, "pending");
    }
    this.marks = map;
  }

  pick(a, cx) {
    this.selected = a;
    if (!this.paneOpen) { this.paneOpen = true; setPref("pr.pane", true); }
    this.composer.focus();
    cx.notify();
  }

  addDraft(cx) {
    const a = this.selected, body = this.texts.composer.trim();
    if (!a || !body) { this.composer.focus(); return; }
    this.setDrafts([...this.drafts(), { id: `${Date.now()}`, path: a.file, line: a.n, side: a.side, body }]);
    this.setText("composer", "");
    cx.notify();
  }

  // ---- Actions ----

  async act(label, job, cx, done) {
    if (this.busy) return false;
    this.busy = label;
    cx.notify();
    try {
      await job();
      if (done) notify({ title: done, level: "success", timeout: 2500 });
      await Promise.all([this.loadMeta(), this.loadThreads()]);
      return true;
    } catch (e) { fail(`${label} failed`, e); return false; }
    finally { this.busy = null; cx.notify(); }
  }

  commentNow(cx) {
    const a = this.selected, body = this.texts.composer.trim();
    if (!a || !body) { this.composer.focus(); return; }
    cx.spawn(async cx => {
      const ok = await this.act("Comment", () => this.api("POST", `repos/{owner}/{repo}/pulls/${this.n}/comments`,
        { body, commit_id: this.pr.headRefOid, path: a.file, line: a.n, side: a.side }), cx);
      if (ok) this.setText("composer", "");
    });
  }

  sendReply(th, cx) {
    const body = this.texts.reply.trim(), first = th.comments.nodes[0];
    if (!body || !first) { this.reply.focus(); return; }
    cx.spawn(async cx => {
      const ok = await this.act("Reply", () => this.api("POST", `repos/{owner}/{repo}/pulls/${this.n}/comments/${first.databaseId}/replies`, { body }), cx);
      if (ok) { this.setText("reply", ""); this.replyTo = null; }
    });
  }

  startReply(th) {
    if (this.replyTo !== th.id) this.setText("reply", "");
    this.replyTo = th.id;
    this.reply.focus();
  }

  resolve(th, cx) {
    const op = th.isResolved ? "unresolveReviewThread" : "resolveReviewThread";
    cx.spawn(async cx => this.act(th.isResolved ? "Unresolve" : "Resolve", () => this.gql(`mutation($id:ID!){${op}(input:{threadId:$id}){thread{id}}}`, { id: th.id }), cx));
  }

  setViewed(path, on, cx) {
    if (!this.prId) return;
    this.viewed?.set(path, on);
    const op = on ? "markFileAsViewed" : "unmarkFileAsViewed";
    cx.spawn(async cx => {
      try { await this.gql(`mutation($id:ID!,$path:String!){${op}(input:{pullRequestId:$id,path:$path}){clientMutationId}}`, { id: this.prId, path }); }
      catch (e) { this.viewed?.set(path, !on); fail("Couldn't mark the file", e); }
      cx.notify();
    });
  }

  // Comment: the pending comments as a review, or a plain comment when there are none.
  submit(event, cx) {
    const drafts = this.drafts(), body = this.texts.summary.trim();
    if (event !== "APPROVE" && !drafts.length && !body) {
      if (event === "REQUEST_CHANGES") notify({ title: "Say what needs changing", body: "Write a summary or comment on lines first.", level: "warning", timeout: 4000 });
      this.summary.focus();
      return;
    }
    const label = { APPROVE: "Approve", REQUEST_CHANGES: "Request changes", COMMENT: drafts.length ? "Submit review" : "Comment" }[event];
    const done = { APPROVE: `Approved #${this.n}`, REQUEST_CHANGES: `Requested changes on #${this.n}`, COMMENT: drafts.length ? "Review submitted" : "Comment posted" }[event];
    cx.spawn(async cx => {
      const ok = await this.act(label, () => event === "COMMENT" && !drafts.length
        ? this.ghOk(["pr", "comment", String(this.n), "--body", body])
        : this.api("POST", `repos/{owner}/{repo}/pulls/${this.n}/reviews`, {
          commit_id: this.pr.headRefOid, event, ...(body ? { body } : {}),
          comments: drafts.map(d => ({ path: d.path, line: d.line, side: d.side, body: d.body })),
        }), cx, done);
      if (ok) { this.setDrafts([]); this.setText("summary", ""); }
    });
  }

  checkout(cx) {
    cx.spawn(async cx => {
      await this.act(`Check out #${this.n}`, () => this.ghOk(["pr", "checkout", String(this.n)], 120000), cx, `Checked out ${this.pr.headRefName}`);
      await this.loadBranch();
      setShared("files.gitDirty", { root: this.root, on: this.on, n: Date.now() });
      cx.notify();
    });
  }

  merge(cx) {
    cx.spawn(async () => {
      const r = await this.gh(["repo", "view", "--json", "viewerDefaultMergeMethod"]).catch(() => null);
      const m = mergeMethod(r?.code === 0 ? JSON.parse(r.stdout).viewerDefaultMergeMethod : null);
      this.v.confirmThen({ title: `Merge #${this.n} into ${this.pr.baseRefName}?`, detail: `${m.label} on GitHub. The branch stays.`, label: m.label },
        cx => cx.spawn(async cx => this.act("Merge", () => this.ghOk(["pr", "merge", String(this.n), m.flag], 120000), cx, `Merged #${this.n}`)));
    });
  }

  ready(cx, undo = false) {
    cx.spawn(async cx => this.act(undo ? "Convert to draft" : "Ready for review", () => this.ghOk(["pr", "ready", String(this.n), ...(undo ? ["--undo"] : [])]), cx,
      undo ? `#${this.n} is a draft again` : `#${this.n} is ready for review`));
  }

  // Re-runs the failed jobs of the GitHub Actions runs behind failing checks.
  rerun(cx) {
    const runs = new Set(latestChecks(this.pr).filter(c => checkState(c) === "fail").map(c => /\/actions\/runs\/(\d+)/.exec(checkUrl(c) ?? "")?.[1]).filter(Boolean));
    if (!runs.size) return;
    cx.spawn(async cx => this.act("Re-run", async () => { for (const id of runs) await this.ghOk(["run", "rerun", id, "--failed"]); }, cx, "Re-running failed jobs"));
  }

  openCommitOf(c) {
    const sha = c.oid;
    git(this.root, this.on, ["cat-file", "-e", `${sha}^{commit}`]).catch(() => null).then(r => {
      if (r?.code === 0) openCommit({ root: this.root, on: this.on, sha, subject: c.messageHeadline });
      else openPath(`${this.pr.url}/commits/${sha}`).catch(() => {});
    });
  }

  setTab(tab, cx) {
    this.tab = tab;
    if (tab === "files" && this.diffText == null) cx.spawn(async cx => { await this.loadDiff(); cx.notify(); });
    cx.notify();
  }

  showFile(path, cx) {
    this.file = path;
    this.selected = null;
    this.buildView();
    cx.notify();
  }

  goToThread(th, cx) {
    if (th.line == null) { notify({ title: "This comment is on an older version of the file", body: "The lines it was on have changed since.", level: "info", timeout: 4000 }); return; }
    if (this.file && this.file !== th.path) this.showFile(th.path, cx);
    const key = `${th.path}|${th.diffSide}|${th.line}`;
    this.selected = { file: th.path, side: th.diffSide, n: th.line, key };
    this.pendingReveal = key;
    if (!this.paneOpen) { this.paneOpen = true; setPref("pr.pane", true); }
    this.setTab("files", cx);
  }

  // The Files panel asked this tab to show another part (shared "viewer.prTab").
  takeTab(cx) {
    const req = shared("viewer.prTab");
    if (!req || req.n === this.tabSeen) return;
    this.tabSeen = req.n;
    if (req.path === this.v.path && req.tab) this.setTab(req.tab === "conversation" ? "overview" : req.tab, cx);
  }

  key(e, cx) {
    if (e.key === "escape" && this.selected) { this.selected = null; cx.notify(); return true; }
    if (this.tab === "files" && !this.focusOn && this.pictures && this.image.info) return this.image.key(e, cx);
    return false;
  }

  // ---- Drawing: pieces ----

  avatar(p, login, size = 20) {
    const l = (login ?? "").replace(/\[bot\]$/, "");
    if (LOGIN.test(l) && !this.avTried.has(l)) this.avWanted.add(l);
    return div().size(size).flex_none().rounded_full().overflow_hidden().bg(p.field).flex().items_center().justify_center()
      .text_size(Math.round(size * 0.48)).font_medium().text_color(p.muted)
      .child(this.avatars.has(l) ? image(`mods/viewer/.cache/avatars/${l}.png`).size(size).rounded_full() : (l[0] ?? "?").toUpperCase());
  }

  tag(p, label, tone = null) {
    return div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(tone ? tint(tone, "1f") : p.field).text_size(11).font_medium().text_color(tone ?? p.muted).child(label);
  }

  // A text box like the commit box: filled, a shade lighter while typing; ⌘⏎ runs `submit`.
  field(p, id, key, placeholder, submit, minH = 60) {
    const state = this[key], on = this.focusOn === key;
    return div().id(id).relative().w_full().min_h(minH).px(12).py(10).rounded(10).bg(on ? p.fieldOn : p.field).cursor_text()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); state.focus(); })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-enter") { cx.stop_propagation(); submit(cx); }
        else if (e.key === "escape") { cx.stop_propagation(); state.blur(); }
      })
      .child(Textarea.new(state).w_full().text_size(13).text_color(p.text))
      .when(!this.texts[key], el => el.child(div().absolute().top(10).left(13).right(12).truncate().text_size(13).text_color(p.dim).child(placeholder)));
  }

  // A thin bar in segments: [[count, colour], ...].
  bar(p, parts) {
    const total = parts.reduce((n, [c]) => n + c, 0);
    return h_flex().w_full().h(4).gap(2).flex_none()
      .children(total ? parts.filter(([c]) => c > 0).map(([c, color]) => div().h_full().w(0).flex_grow(c).rounded(2).bg(color)) : [div().h_full().flex_1().rounded(2).bg(p.line)]);
  }

  // A page as wide as the tab, with the sidebar as its own column on the right when there's room.
  // The main column's children are the scroll area's own, so this.pageScroll can bring one into view.
  page(p, id, children) {
    const side = this.v.size.width >= 780;
    const area = (sid, el) => div().flex_1().min_w(0).h_full().relative().child(el).child(Scrollbar.vertical(sid).absolute().inset_0());
    return h_flex().size_full()
      .child(area(id, v_flex().id(id).absolute().inset_0().overflow_y_scroll().track_scroll(this.pageScroll).px(28).pt(22).pb(40).gap(16).children(children)))
      .when(side, el => el
        .child(div().w(1).h_full().flex_none().bg(p.line))
        .child(div().w(SIDE + 40).h_full().flex_none()
          .child(area(`${id}-side`, div().id(`${id}-side`).absolute().inset_0().overflow_y_scroll().px(20).pt(22).pb(40).child(this.sidebar(p))))));
  }

  // Overview: the timeline is the page's fifth child (merge box, description, heading, composer, timeline).
  showConversation(filter, cx) {
    this.filter = filter;
    if (this.tab !== "overview") this.setTab("overview", cx);
    this.pageScroll.scroll_to_item(4);
    cx.notify();
  }

  // ---- Drawing ----

  body(t, cx) {
    this.takeTab(cx);
    const p = palette(t);
    if (!this.pr) return this.error ? message(t, "Can't show this pull request", this.error) : message(t, "Loading…");
    this.buildMarks();
    const size = this.v.size, h = Math.max(0, size.height - HEAD);
    const content = this.tab === "overview" ? this.overview(p)
      : this.tab === "commits" ? this.commitsView(p)
      : this.tab === "checks" ? this.checksView(p)
      : this.filesView(p, t, { width: size.width, height: h }, cx);
    const out = v_flex().size_full().bg(p.bg).child(this.header(p)).child(div().h(h).flex_none().relative().overflow_hidden().child(content));
    this.fetchAvatars(cx);
    return out;
  }

  header(p) {
    const pr = this.pr, st = review(pr), k = checks(pr), pending = this.drafts().length;
    const [label, tone, ic] = { merged: ["Merged", p.purple, "git-merge"], closed: ["Closed", p.red, "git-pull-request-closed"], draft: ["Draft", p.dim, "git-pull-request-draft"] }[st]
      ?? ["Open", p.green, "git-pull-request"];
    const mono = settings().font_family;
    const branch = name => div().flex_none().max_w(320).truncate().px(6).h(20).flex().items_center().rounded(5).bg(p.field).font_family(mono).text_size(11.5).text_color(p.muted).child(name);
    const total = pr.additions + pr.deletions, greens = total ? Math.round(5 * pr.additions / total) : 0;
    const counts = { overview: (pr.comments?.length ?? 0) + (this.threads?.length ?? 0), commits: pr.commits?.length ?? 0, checks: k.total, files: pr.changedFiles };
    const tab = ([id, name, icon]) => {
      const on = this.tab === id;
      const ic = id === "checks" && k.state ? CHECK_ICON[k.state] : icon;
      const ict = id === "checks" && k.state === "fail" ? p.red : id === "checks" && k.state === "run" ? p.yellow : on ? p.text : p.dim;
      return v_flex().id(`prtab-${id}`).h_full().justify_between().cursor_pointer()
        .on_click((_e, cx) => this.setTab(id, cx))
        .child(div().h(2))
        .child(h_flex().h(28).px(8).gap(7).items_center().rounded(7).text_size(13).text_color(on ? p.text : p.muted).when(on, el => el.font_medium())
          .hover(s => s.bg(p.hover).text_color(p.text))
          .child(svg(I(ic)).size(14).text_color(ict))
          .child(name)
          .when(counts[id] > 0, el => el.child(div().px(6).h(17).flex().items_center().rounded(9).bg(p.field).text_size(11).text_color(p.muted).child(String(counts[id])))))
        .child(div().h(2).mx(6).rounded(1).when(on, el => el.bg(p.text)));
    };
    return v_flex().h(HEAD).flex_none().pt(18)
      .child(h_flex().h(28).px(28).gap(10).items_center()
        .child(div().min_w(0).truncate().text_size(20).font_semibold().text_color(p.text).child(pr.title))
        .child(div().flex_none().text_size(20).text_color(p.dim).child(`#${pr.number}`)))
      .child(h_flex().mt(10).h(24).px(28).gap(8).items_center().text_size(12.5).text_color(p.dim).whitespace_nowrap().overflow_hidden()
        .child(h_flex().h(24).pl(8).pr(10).gap(5).flex_none().items_center().rounded(12).bg(tint(tone, "24")).text_color(tone).text_size(12).font_medium()
          .child(svg(I(ic)).size(12)).child(label))
        .child(this.avatar(p, pr.author?.login, 18))
        .child(div().flex_none().text_color(p.muted).font_medium().child(pr.author?.login ?? ""))
        .child(div().flex_none().child(`opened ${relTime(secs(pr.createdAt))}`))
        .child(branch(pr.baseRefName))
        .child(svg(I("arrow-left")).size(12).flex_none())
        .child(branch(pr.headRefName))
        .child(h_flex().flex_none().gap(4).items_center()
          .child(div().text_color(p.green).child(`+${pr.additions}`))
          .child(div().text_color(p.red).child(`−${pr.deletions}`))
          .child(h_flex().gap(2).ml(2).children([0, 1, 2, 3, 4].map(i => div().size(8).rounded(2)
            .bg(!total ? p.field : i < greens ? p.green : p.red))))))
      .child(h_flex().mt(14).h(36).px(20).gap(4).items_end()
        .children(TABS.map(tab))
        .child(div().flex_1())
        .when(pending > 0, el => el.child(div().pb(4).child(button(p, "pr-pending", `Finish review · ${pending}`, cx => {
          if (!this.paneOpen) { this.paneOpen = true; setPref("pr.pane", true); }
          this.setTab("files", cx);
          this.summary.focus();
        }, { tone: p.yellow, ic: "message-square", small: true })))))
      .child(div().h(1).flex_none().bg(p.line));
  }

  // GitHub's merge box: what stands between this pull request and merging, then checks, conversations and approvals.
  mergeBox(p) {
    const pr = this.pr, k = checks(pr), st = review(pr);
    const open = (this.threads ?? []).filter(th => !th.isResolved).length, resolved = (this.threads?.length ?? 0) - open;
    const latest = pr.latestReviews ?? [];
    const approved = latest.filter(r => r.state === "APPROVED").length, changes = latest.filter(r => r.state === "CHANGES_REQUESTED").length;
    const [tone, ic, title, sub] = st === "merged" ? [p.purple, "git-merge", "Merged", `Into ${pr.baseRefName}`]
      : st === "closed" ? [p.red, "git-pull-request-closed", "Closed without merging", "Reopen it on GitHub to continue"]
      : st === "draft" ? [p.dim, "git-pull-request-draft", "Still a draft", "Mark it ready when it's ready for review"]
      : pr.mergeStateStatus === "DIRTY" ? [p.red, "circle-x", "This branch has conflicts", `Resolve them against ${pr.baseRefName} first`]
      : k.fail ? [p.red, "circle-x", "Some checks are failing", checksLabel(k)]
      : changes ? [p.red, "circle-x", "Changes requested", "Address the review before merging"]
      : open ? [p.yellow, "message-square", "Unresolved conversations", `${open} to resolve before merging`]
      : k.run ? [p.yellow, "circle-dot", "Checks are running", checksLabel(k)]
      : st === "review" ? [p.yellow, "eye", "Review required", "At least one approving review is needed"]
      : [p.green, "circle-check", "Ready to merge", "Everything passes"];
    const live = pr.state === "OPEN";
    const col = (id, name, note, bar, onClick) => v_flex().id(id).flex_1().min_w(0).px(16).pt(12).pb(14).gap(10)
      .when(Boolean(onClick), el => el.cursor_pointer().on_click((_e, cx) => onClick(cx)))
      .child(h_flex().gap(6).items_center().text_size(12.5)
        .child(div().flex_none().font_medium().text_color(p.text).child(name))
        .child(div().flex_1().min_w(0).truncate().text_color(p.dim).child(note))
        .when(Boolean(onClick), el => el.child(svg(I("chevron-right")).size(12).flex_none().text_color(p.dim))))
      .child(bar);
    return v_flex().w_full().flex_none().rounded(12).bg(p.card)
      .child(h_flex().px(16).py(14).gap(12).items_center()
        .child(div().size(34).flex_none().flex().items_center().justify_center().rounded(10).bg(tint(tone, "22")).child(svg(I(ic)).size(16).text_color(tone)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().text_size(14).font_semibold().text_color(p.text).child(title))
          .child(div().truncate().text_size(12.5).text_color(p.dim).child(sub)))
        .when(live && pr.isDraft && this.mine, el => el.child(button(p, "mb-ready", "Ready for review", cx => this.ready(cx), { kind: "solid", disabled: Boolean(this.busy) })))
        .when(live && !pr.isDraft, el => el.child(button(p, "mb-merge", "Merge…", cx => this.merge(cx), { kind: tone === p.green ? "solid" : "quiet", ic: "git-merge", disabled: Boolean(this.busy) }))))
      .child(div().h(1).mx(16).bg(p.line))
      .child(h_flex().w_full()
        .child(col("mb-checks", "Checks", k.total ? checksLabel(k) : "None", this.bar(p, [[k.pass, p.green], [k.skip, p.dim], [k.run, p.yellow], [k.fail, p.red]]), cx => this.setTab("checks", cx)))
        .child(div().w(1).my(12).bg(p.line))
        .child(col("mb-threads", "Conversations", open ? `${open} unresolved` : resolved ? "All resolved" : "None", this.bar(p, [[resolved, p.green], [open, p.yellow]]),
          open ? cx => this.showConversation("unresolved", cx) : null))
        .child(div().w(1).my(12).bg(p.line))
        .child(col("mb-approvals", "Approvals", approved ? `${approved} approved` : changes ? "Changes requested" : "None yet", this.bar(p, [[approved, p.green], [changes, p.red]]), null)));
  }

  // A comment or a review with words. Bots' and very long ones fold to a line.
  commentCard(p, { id, author, at, verb, body, tone = null }) {
    const bot = isBot(author), text = body.trim();
    const foldable = bot || text.length > 2500, folded = foldable && !this.expanded.has(id);
    const flip = cx => { if (this.expanded.has(id)) this.expanded.delete(id); else this.expanded.add(id); cx.notify(); };
    if (folded) return h_flex().id(`c-${id}`).w_full().h(34).px(12).gap(8).items_center().rounded(10).cursor_pointer().text_size(12.5)
      .hover(s => s.bg(p.hover)).on_click((_e, cx) => flip(cx))
      .child(div().flex_none().font_medium().text_color(p.muted).child(author))
      .when(bot, el => el.child(this.tag(p, "Bot")))
      .child(div().flex_none().text_color(p.dim).child(`${verb} ${relTime(secs(at))}`))
      .child(div().flex_1().min_w(0).truncate().text_color(p.dim).child(snippet(text)))
      .child(svg(I("chevron-down")).size(12).flex_none().text_color(p.dim));
    return v_flex().w_full().flex_none().rounded(12).bg(p.card)
      .child(h_flex().id(`c-${id}`).h(40).px(16).gap(8).items_center().text_size(12.5)
        .when(foldable, el => el.cursor_pointer().on_click((_e, cx) => flip(cx)))
        .child(div().flex_none().font_medium().text_color(p.text).child(author))
        .when(bot, el => el.child(this.tag(p, "Bot")))
        .child(div().flex_1().min_w(0).truncate().text_color(tone ?? p.dim).child(`${verb} ${relTime(secs(at))}`))
        .when(foldable, el => el.child(svg(I("chevron-up")).size(12).flex_none().text_color(p.dim))))
      .child(div().px(16).pb(14).text_size(13).text_color(text ? p.text : p.dim)
        .child(text ? TextView.markdown(`md-${id}`, this.md(text)).selectable(true) : "No description provided."));
  }

  // A review thread: its line, its comments, reply and resolve. Resolved ones fold.
  threadCard(p, th, withPath) {
    const comments = th.comments.nodes, line = th.line ?? th.originalLine;
    const open = th.isResolved ? this.expanded.has(th.id) : !this.expanded.has(th.id);
    const flip = cx => { if (this.expanded.has(th.id)) this.expanded.delete(th.id); else this.expanded.add(th.id); cx.notify(); };
    const replying = this.replyTo === th.id;
    return v_flex().w_full().flex_none().rounded(12).bg(p.card)
      .child(h_flex().id(`th-${th.id}`).h(40).pl(12).pr(10).gap(8).items_center().text_size(12.5).cursor_pointer()
        .on_click((_e, cx) => flip(cx))
        .child(svg(I(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(p.dim))
        .child(withPath
          ? div().id(`thp-${th.id}`).min_w(0).truncate().font_family(settings().font_family).text_size(12).text_color(p.muted)
            .hover(s => s.text_color(p.text)).tooltip("Show in the diff")
            .on_click((_e, cx) => { cx.stop_propagation(); this.goToThread(th, cx); }).child(`${th.path}:${line}`)
          : div().min_w(0).truncate().text_color(p.muted).child(`${comments.length} comment${comments.length === 1 ? "" : "s"}`))
        .when(th.isOutdated, el => el.child(this.tag(p, "Outdated", p.yellow)))
        .when(th.isResolved, el => el.child(this.tag(p, "Resolved")))
        .child(div().flex_1())
        .when(!open, el => el.child(div().flex_none().text_color(p.dim).child(comments[0]?.author?.login ?? "")))
        .child(button(p, `thr-${th.id}`, th.isResolved ? "Unresolve" : "Resolve", cx => this.resolve(th, cx), { kind: "ghost", small: true, tone: p.muted })))
      .when(open, el => el
        .children(comments.map(c => {
          const body = c.body ?? "", long = isBot(c.author?.login) && body.length > 600, folded = long && !this.expanded.has(c.id);
          return h_flex().px(16).pt(4).pb(10).gap(10).items_start()
            .child(this.avatar(p, c.author?.login, 22))
            .child(v_flex().flex_1().min_w(0).gap(3)
              .child(h_flex().h(22).gap(6).items_center().text_size(12.5)
                .child(div().font_medium().text_color(p.text).child(c.author?.login ?? "ghost"))
                .when(isBot(c.author?.login), e => e.child(this.tag(p, "Bot")))
                .child(div().text_color(p.dim).child(relTime(secs(c.createdAt)))))
              .child(folded
                ? div().id(`more-${c.id}`).text_size(13).text_color(p.muted).cursor_pointer().hover(s => s.text_color(p.text))
                  .on_click((_e, cx) => { this.expanded.add(c.id); cx.notify(); }).child(`${snippet(body)} · Show all`)
                : div().text_size(13).text_color(p.text).child(TextView.markdown(`tc-${c.id}`, this.md(body) || " ").selectable(true))));
        }))
        .child(div().pl(48).pr(16).pb(14).child(replying
          ? v_flex().gap(8)
            .child(this.field(p, `reply-${th.id}`, "reply", "Reply (⌘⏎ to send)", cx => this.sendReply(th, cx), 44))
            .child(h_flex().gap(6).justify_end()
              .child(button(p, `reply-cancel-${th.id}`, "Cancel", cx => { this.replyTo = null; cx.notify(); }, { kind: "ghost", tone: p.muted }))
              .child(button(p, `reply-send-${th.id}`, "Reply", cx => this.sendReply(th, cx), { kind: this.texts.reply.trim() ? "solid" : "quiet", disabled: Boolean(this.busy) })))
          : div().id(`reply-open-${th.id}`).h(34).px(12).flex().items_center().rounded(10).bg(p.field).text_size(13).text_color(p.dim).cursor_text()
            .hover(s => s.bg(p.fieldOn))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => { this.startReply(th); cx.notify(); })
            .child("Reply…"))));
  }

  // One step of the timeline: a mark on the rail (an avatar or a small icon), the content beside it.
  rail(p, mark, content, { top = 8 } = {}) {
    return h_flex().w_full().items_start()
      .child(div().w(40).flex_none().self_stretch().relative()
        .child(div().absolute().top(0).bottom(0).left(19).w(1).bg(p.line))
        .child(div().absolute().top(top).left(0).w(40).flex().justify_center().child(mark)))
      .child(div().flex_1().min_w(0).pb(14).child(content));
  }

  dot(p, icon, tone) {
    return div().size(24).rounded_full().bg(p.bg).flex().items_center().justify_center().child(svg(I(icon)).size(14).text_color(tone ?? p.dim));
  }

  // The conversation, oldest first, with commits between, as GitHub draws it. Runs of commits fold to first, "n more", last.
  timelineItems() {
    const pr = this.pr;
    const items = [
      ...timeline(pr),
      ...(this.threads ?? []).map(th => ({ kind: "thread", id: th.id, thread: th, author: th.comments.nodes[0]?.author?.login, at: th.comments.nodes[0]?.createdAt })),
      ...(pr.commits ?? []).map(c => ({ kind: "commit", id: c.oid, commit: c, author: c.authors?.[0]?.login, at: c.committedDate })),
    ].sort((a, b) => Date.parse(a.at ?? 0) - Date.parse(b.at ?? 0));
    const shown = this.filter === "unresolved" ? items.filter(i => i.kind === "thread" && !i.thread.isResolved)
      : this.filter === "mine" ? items.filter(i => i.kind !== "commit" && this.me && i.author === this.me) : items;
    const out = [];
    for (let i = 0; i < shown.length; i++) {
      if (shown[i].kind !== "commit") { out.push(shown[i]); continue; }
      let j = i;
      while (j + 1 < shown.length && shown[j + 1].kind === "commit") j++;
      const run = shown.slice(i, j + 1);
      if (run.length > 3) out.push(run[0], { kind: "more", id: `more-${run[0].id}`, n: run.length - 2, by: run[1].author }, run[run.length - 1]);
      else out.push(...run);
      i = j;
    }
    return out;
  }

  timelineRow(p, i) {
    const mono = settings().font_family;
    if (i.kind === "commit") {
      const c = i.commit;
      return this.rail(p, this.dot(p, "git-commit"), h_flex().id(`tc-${c.oid}`).h(28).gap(8).items_center().text_size(12.5).cursor_pointer()
        .on_click(() => this.openCommitOf(c))
        .child(this.avatar(p, i.author, 18))
        .child(div().flex_1().min_w(0).truncate().text_color(p.muted).hover(s => s.text_color(p.text)).child(c.messageHeadline))
        .child(div().flex_none().text_color(p.dim).child(relTime(secs(c.committedDate))))
        .child(div().flex_none().font_family(mono).text_size(11.5).text_color(p.dim).child(c.oid.slice(0, 7))), { top: 2 });
    }
    if (i.kind === "more") return this.rail(p, this.dot(p, "ellipsis"), h_flex().id(i.id).h(28).items_center().text_size(12.5).text_color(p.dim).cursor_pointer()
      .hover(s => s.text_color(p.text)).on_click((_e, cx) => this.setTab("commits", cx))
      .child(`${i.n} more commits${i.by ? ` by ${i.by}` : ""}`), { top: 2 });
    if (i.kind === "thread") return this.rail(p, this.dot(p, "message-square", i.thread.isResolved ? p.dim : p.yellow), this.threadCard(p, i.thread, true));
    if (i.kind === "review" && !i.body.trim()) {
      const [tone, ic, verb] = i.state === "APPROVED" ? [p.green, "circle-check", "approved these changes"]
        : i.state === "CHANGES_REQUESTED" ? [p.red, "circle-x", "requested changes"] : [p.dim, "eye", "reviewed"];
      return this.rail(p, this.dot(p, ic, tone), h_flex().h(28).gap(6).items_center().text_size(12.5)
        .child(this.avatar(p, i.author, 18))
        .child(div().font_medium().text_color(p.text).child(i.author))
        .child(div().text_color(tone === p.dim ? p.dim : tone).child(verb))
        .child(div().text_color(p.dim).child(relTime(secs(i.at)))), { top: 2 });
    }
    const verb = i.kind === "review" ? (i.state === "APPROVED" ? "approved" : i.state === "CHANGES_REQUESTED" ? "requested changes" : "reviewed") : "commented";
    const tone = i.state === "APPROVED" ? p.green : i.state === "CHANGES_REQUESTED" ? p.red : null;
    const folded = (isBot(i.author) || i.body.trim().length > 2500) && !this.expanded.has(i.id);
    return this.rail(p, this.avatar(p, i.author, folded ? 22 : 26), this.commentCard(p, { id: i.id, author: i.author, at: i.at, verb, body: i.body, tone }), { top: folded ? 6 : 7 });
  }

  // Comment, or review: Approve / Request changes go out with any pending line comments.
  reviewForm(p) {
    const pending = this.drafts().length, live = this.pr.state === "OPEN", busy = Boolean(this.busy);
    const text = Boolean(this.texts.summary.trim());
    return v_flex().w_full().flex_none().gap(10)
      .child(this.field(p, "pr-summary", "summary", pending ? `Review summary (optional) · ${pending} pending comment${pending === 1 ? "" : "s"}` : "Leave a comment (⌘⏎ to send)",
        cx => this.submit("COMMENT", cx), 84))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(p.dim).child(this.busy ? `${this.busy}…` : ""))
        .when(live && !this.mine, el => el
          .child(button(p, "pr-request", "Request changes", cx => this.submit("REQUEST_CHANGES", cx), { tone: p.red, disabled: busy }))
          .child(button(p, "pr-approve", "Approve", cx => this.submit("APPROVE", cx), { tone: p.green, ic: "check", disabled: busy })))
        .child(button(p, "pr-comment", pending ? "Submit review" : "Comment", cx => this.submit("COMMENT", cx), { kind: text || pending ? "solid" : "quiet", disabled: busy })));
  }

  overview(p) {
    const pr = this.pr;
    const unresolved = (this.threads ?? []).filter(th => !th.isResolved).length;
    const seg = (id, label, n) => {
      const on = this.filter === id;
      return h_flex().id(`flt-${id}`).h(26).px(10).gap(6).items_center().rounded(7).cursor_pointer().text_size(12.5)
        .text_color(on ? p.text : p.muted).when(on, el => el.bg(p.fieldOn).font_medium()).hover(s => s.text_color(p.text))
        .on_click((_e, cx) => { this.filter = id; cx.notify(); })
        .child(label).when(n !== undefined, el => el.child(div().text_size(11).text_color(p.dim).child(String(n))));
    };
    const rows = this.timelineItems().map(i => this.timelineRow(p, i));
    if (this.wantConversation) { this.wantConversation = false; this.pageScroll.scroll_to_item(4); }
    const main = [
      this.mergeBox(p),
      this.commentCard(p, { id: "desc", author: pr.author?.login ?? "", at: pr.createdAt, verb: "opened this", body: pr.body ?? "" }),
      h_flex().mt(10).h(32).gap(10).items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(p.text).child("Conversation"))
        .child(h_flex().p(3).gap(2).rounded(9).bg(p.card).child(seg("all", "All")).child(seg("unresolved", "Unresolved", unresolved)).child(seg("mine", "Mine"))),
      this.reviewForm(p),
      v_flex().w_full().mt(6).children(rows.length ? rows : [div().py(10).text_size(12.5).text_color(p.dim).child(this.filter === "unresolved" ? "Nothing left to resolve." : "Nothing here yet.")]),
    ];
    return this.page(p, "pr-overview", main);
  }

  sidebar(p) {
    const pr = this.pr, live = pr.state === "OPEN";
    const section = (title, rows) => v_flex().gap(8).child(div().text_size(12).font_medium().text_color(p.dim).child(title)).children(rows);
    const line = () => div().h(1).bg(p.line);
    const person = (login, right = null) => h_flex().h(24).gap(8).items_center().text_size(12.5)
      .child(this.avatar(p, login, 20)).child(div().flex_1().min_w(0).truncate().text_color(p.text).child(login)).when(Boolean(right), el => el.child(right));
    const count = (icon, label, n) => h_flex().h(22).gap(8).items_center().text_size(12.5).text_color(p.muted)
      .child(svg(I(icon)).size(13).flex_none().text_color(p.dim)).child(div().flex_1().child(label)).child(div().text_color(p.dim).child(String(n)));
    const action = (id, icon, label, onClick, tone = null) => h_flex().id(id).h(28).px(8).mx(-8).gap(8).items_center().rounded(7).cursor_pointer().text_size(12.5)
      .text_color(tone ?? p.muted).hover(s => s.bg(p.hover).text_color(tone ?? p.text)).on_click((_e, cx) => onClick(cx))
      .child(svg(I(icon)).size(13).flex_none()).child(label);
    const reviewers = new Map();
    for (const r of pr.reviewRequests ?? []) if (r.login) reviewers.set(r.login, "requested");
    for (const r of pr.latestReviews ?? []) if (r.author?.login) reviewers.set(r.author.login, r.state);
    const stateIcon = s => s === "APPROVED" ? svg(I("circle-check")).size(13).text_color(p.green)
      : s === "CHANGES_REQUESTED" ? svg(I("circle-x")).size(13).text_color(p.red)
      : s === "requested" ? svg(I("circle-dot")).size(13).text_color(p.yellow) : svg(I("message-square")).size(13).text_color(p.dim);
    const people = new Set([pr.author?.login, ...(pr.comments ?? []).map(c => c.author?.login), ...(pr.reviews ?? []).map(r => r.author?.login),
      ...(this.threads ?? []).flatMap(th => th.comments.nodes.map(c => c.author?.login))].filter(Boolean));
    return v_flex().w(SIDE).flex_none().gap(16)
      .child(section("Activity", [
        count("git-commit", "Commits", pr.commits?.length ?? 0),
        count("message-square", "Review threads", this.threads?.length ?? 0),
        count("message-square", "Comments", pr.comments?.length ?? 0),
      ]))
      .child(line())
      .child(section("Reviewers", reviewers.size ? [...reviewers].map(([l, s]) => person(l, stateIcon(s))) : [div().text_size(12.5).text_color(p.dim).child("No reviews yet")]))
      .child(line())
      .child(section("Assignees", pr.assignees?.length ? pr.assignees.map(a => person(a.login)) : [div().text_size(12.5).text_color(p.dim).child("No one")]))
      .child(line())
      .child(section("Labels", pr.labels?.length
        ? [h_flex().flex_wrap().gap(6).children(pr.labels.map(l => this.tag(p, l.name, /^[0-9a-f]{6}$/i.test(l.color ?? "") ? `#${l.color}` : null)))]
        : [div().text_size(12.5).text_color(p.dim).child("None")]))
      .child(line())
      .child(section(`${people.size} participant${people.size === 1 ? "" : "s"}`, [h_flex().flex_wrap().gap(4).children([...people].slice(0, 16).map(l => this.avatar(p, l, 24)))]))
      .child(line())
      .child(v_flex().gap(0)
        .when(live && this.branch !== pr.headRefName, el => el.child(action("sb-checkout", "git-branch", "Check out branch", cx => this.checkout(cx))))
        .child(action("sb-web", "external-link", "Open on GitHub", () => { openPath(pr.url).catch(() => {}); }))
        .child(action("sb-copy", "copy", "Copy link", () => { copyText(pr.url).catch(() => {}); notify({ title: "Link copied", body: pr.url, level: "success", timeout: 2000 }); }))
        .when(live && this.mine && !pr.isDraft, el => el.child(action("sb-draft", "git-pull-request-draft", "Convert to draft", cx => this.ready(cx, true))))
        .when(live && pr.isDraft && this.mine, el => el.child(action("sb-ready", "eye", "Ready for review", cx => this.ready(cx)))));
  }

  commitsView(p) {
    const list = this.pr.commits ?? [], mono = settings().font_family;
    const groups = [];
    for (const c of list) {
      const d = day(c.committedDate);
      if (groups[groups.length - 1]?.day !== d) groups.push({ day: d, items: [] });
      groups[groups.length - 1].items.push(c);
    }
    const blocks = groups.flatMap(g => [
      h_flex().gap(8).items_center().text_size(12.5).text_color(p.dim).child(svg(I("git-commit")).size(13)).child(`Commits on ${g.day}`),
      v_flex().w_full().p(4).gap(1).rounded(12).bg(p.card).children(g.items.map(c => h_flex().id(`cm-${c.oid}`).h(48).px(12).gap(12).items_center().rounded(9).cursor_pointer()
        .hover(s => s.bg(p.hover)).tooltip(c.messageBody?.trim() || c.messageHeadline)
        .on_click(() => this.openCommitOf(c))
        .child(this.avatar(p, c.authors?.[0]?.login, 24))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().text_size(13).font_medium().text_color(p.text).child(c.messageHeadline))
          .child(div().truncate().text_size(12).text_color(p.dim).child(`${c.authors?.[0]?.login || c.authors?.[0]?.name || ""} committed ${relTime(secs(c.committedDate))}`)))
        .child(div().flex_none().px(7).h(22).flex().items_center().rounded(6).bg(p.field).font_family(mono).text_size(11.5).text_color(p.muted).child(c.oid.slice(0, 7))))),
    ]);
    return this.page(p, "pr-commits", blocks.length ? blocks : [message({ muted: p.muted, dim: p.dim }, "No commits")]);
  }

  checksView(p) {
    const k = checks(this.pr);
    const list = latestChecks(this.pr).sort((a, b) => ORDER[checkState(a)] - ORDER[checkState(b)] || checkName(a).localeCompare(checkName(b)));
    const tone = s => ({ pass: p.green, fail: p.red, run: p.yellow })[s] ?? p.dim;
    const head = h_flex().w_full().px(16).py(14).gap(12).items_center().rounded(12).bg(p.card)
      .child(div().size(34).flex_none().flex().items_center().justify_center().rounded(10).bg(tint(tone(k.state), "22"))
        .child(svg(I(CHECK_ICON[k.state] ?? "circle-minus")).size(16).text_color(tone(k.state))))
      .child(v_flex().flex_1().min_w(0).gap(6)
        .child(div().text_size(14).font_semibold().text_color(p.text).child(checksLabel(k)))
        .child(this.bar(p, [[k.pass, p.green], [k.skip, p.dim], [k.run, p.yellow], [k.fail, p.red]])))
      .when(k.fail > 0, el => el.child(button(p, "pr-rerun", "Re-run failed", cx => this.rerun(cx), { ic: "refresh-cw", disabled: Boolean(this.busy) })));
    const rows = v_flex().w_full().p(4).gap(1).rounded(12).bg(p.card).children(list.map((c, i) => {
      const s = checkState(c), url = checkUrl(c), when = c.completedAt ?? c.startedAt;
      return h_flex().id(`ck-${i}`).h(40).px(12).gap(12).items_center().rounded(9).text_size(13)
        .when(Boolean(url), el => el.cursor_pointer().hover(st => st.bg(p.hover)).on_click(() => { openPath(url).catch(() => {}); }))
        .child(svg(I(CHECK_ICON[s])).size(15).flex_none().text_color(tone(s)))
        .child(div().flex_none().max_w(380).truncate().font_medium().text_color(p.text).child(checkName(c)))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(p.dim).child(c.workflowName ?? c.description ?? ""))
        .when(Boolean(when) && !when.startsWith("0001"), el => el.child(div().flex_none().text_size(12).text_color(p.dim).child(relTime(secs(when)))))
        .when(Boolean(url), el => el.child(svg(I("external-link")).size(12).flex_none().text_color(p.dim)));
    }));
    return this.page(p, "pr-checks", list.length ? [head, rows] : [head]);
  }

  filesView(p, t, size, cx) {
    if (this.diffError) return message(t, "Can't show the changes", this.diffError);
    if (!this.view) {
      if (!this.diffLoading) cx.spawn(async cx => { await this.loadDiff(); cx.notify(); });
      return message(t, "Loading changes…");
    }
    const files = this.pr.files ?? [];
    const showList = files.length > 1 && size.width >= 900;
    const showPane = this.paneOpen && size.width >= 640;
    const dw = Math.max(0, size.width - (showList ? LIST : 0) - (showPane ? PANE : 0));
    if (this.pendingReveal) { this.view.reveal(this.pendingReveal); this.pendingReveal = null; }
    const empty = !this.view.rows.some(r => r.hunk !== undefined);
    const f = this.view.files[0];
    const box = { width: showList ? dw - 1 : dw, height: size.height };
    if (this.pictures && !this.image.started) cx.spawn(async cx => this.image.load(cx));
    return h_flex().size_full()
      .when(showList, el => el.child(this.fileList(p, files, size.height)).child(div().w(1).h_full().flex_none().bg(p.line)))
      .child(div().w(box.width).h(size.height).flex_none().relative().overflow_hidden()
        .child(this.pictures ? this.image.body(t, box)
          : empty ? message(t, f?.binary ? "Binary file" : "No changes to show", f?.binary ? "Git can't show a text diff for it." : null) : this.view.body(t, box)))
      .when(showPane, el => el.child(div().w(1).h_full().flex_none().bg(p.line)).child(this.reviewPane(p, size.height)));
  }

  fileList(p, files, h) {
    const viewedN = files.filter(f => this.viewed?.get(f.path)).length;
    const threadsIn = path => (this.threads ?? []).filter(th => th.path === path && !th.isResolved).length;
    const tones = { added: p.green, deleted: p.red, renamed: p.green };
    const row = (id, on, onClick) => h_flex().id(id).h(30).flex_none().px(8).gap(8).items_center().rounded(8).cursor_pointer().text_size(12.5)
      .when(on, el => el.bg(p.fieldOn)).hover(s => s.bg(on ? p.fieldOn : p.hover)).on_click((_e, cx) => onClick(cx));
    return v_flex().w(LIST - 1).h(h).flex_none()
      .child(v_flex().flex_none().px(14).pt(14).pb(10).gap(8)
        .child(h_flex().gap(8).items_center().text_size(12.5)
          .child(div().flex_1().font_medium().text_color(p.text).child("Files changed"))
          .child(div().text_color(p.dim).child(`${viewedN} / ${files.length} viewed`)))
        .child(this.bar(p, [[viewedN, p.green], [files.length - viewedN, p.field]])))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("pr-files").absolute().inset_0().overflow_y_scroll().px(6).pb(8).gap(1)
          .child(row("pf-all", !this.file, cx => this.showFile(null, cx))
            .child(svg(I("files")).size(14).flex_none().text_color(p.dim)).child(div().flex_1().text_color(p.text).child("All files")))
          .children(files.map(f => {
            const [letter, tone] = changeOf(f), viewed = Boolean(this.viewed?.get(f.path)), n = threadsIn(f.path);
            return row(`pf-${f.path}`, this.file === f.path, cx => this.showFile(f.path, cx))
              .tooltip(`${f.path} · +${f.additions} −${f.deletions}`)
              .child(div().id(`pv-${f.path}`).size(15).flex_none().flex().items_center().justify_center().rounded(5)
                .bg(viewed ? p.solid : p.field).hover(s => s.bg(viewed ? p.solid : p.fieldOn))
                .tooltip(viewed ? "Viewed" : "Mark as viewed")
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => { cx.stop_propagation(); this.setViewed(f.path, !viewed, cx); })
                .when(viewed, el => el.child(svg(I("check")).size(10).text_color(p.solidText))))
              .child(div().flex_1().min_w(0).truncate().text_color(viewed ? p.dim : p.text).child(baseName(f.path)))
              .when(n > 0, el => el.child(h_flex().flex_none().gap(3).items_center().text_size(11).text_color(p.yellow)
                .child(svg(I("message-square")).size(10)).child(String(n))))
              .child(div().w(12).flex_none().text_right().text_size(11).font_medium().text_color(tones[tone] ?? p.yellow).child(letter));
          })))
        .child(Scrollbar.vertical("pr-files").absolute().inset_0()));
  }

  reviewPane(p, h) {
    const a = this.selected, drafts = this.drafts();
    const here = (this.threads ?? []).filter(th => !this.file || th.path === this.file);
    const atLine = th => th.path === a.file && th.diffSide === a.side && th.line === a.n;
    const label = text => div().pt(4).text_size(12).font_medium().text_color(p.dim).child(text);
    const body = [];
    if (a) {
      const threads = here.filter(atLine), pending = drafts.filter(d => d.path === a.file && d.side === a.side && d.line === a.n);
      const has = Boolean(this.texts.composer.trim()), busy = Boolean(this.busy);
      body.push(h_flex().h(24).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().font_family(settings().font_family).text_size(12).text_color(p.muted)
          .child(`${baseName(a.file)}:${a.n}${a.side === "LEFT" ? " (old)" : ""}`))
        .child(button(p, "pr-unpick", "Done", cx => { this.selected = null; cx.notify(); }, { kind: "ghost", small: true, tone: p.muted })));
      body.push(...threads.map(th => this.threadCard(p, th, false)));
      body.push(...pending.map(d => this.draftCard(p, d)));
      body.push(this.field(p, "pr-composer", "composer", threads.length ? "Start another thread on this line" : "Comment on this line", cx => this.addDraft(cx), 76));
      body.push(h_flex().gap(8).justify_end()
        .child(button(p, "pr-now", "Comment now", cx => this.commentNow(cx), { disabled: !has || busy }))
        .child(button(p, "pr-add", "Add to review", cx => this.addDraft(cx), { kind: has ? "solid" : "quiet", disabled: !has })));
    } else {
      body.push(div().text_size(12.5).text_color(p.dim).child("Click a line number in the diff to comment on that line."));
      if (here.length) body.push(label("Conversations"), ...here.map(th => {
        const first = th.comments.nodes[0];
        return h_flex().id(`pt-${th.id}`).px(10).py(8).gap(10).items_start().rounded(10).bg(p.card).cursor_pointer().hover(s => s.bg(p.field))
          .on_click((_e, cx) => this.goToThread(th, cx))
          .child(this.avatar(p, first?.author?.login, 20))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(h_flex().gap(6).items_center()
              .child(div().flex_1().min_w(0).truncate().font_family(settings().font_family).text_size(11.5).text_color(p.muted).child(`${baseName(th.path)}:${th.line ?? th.originalLine}`))
              .when(th.isResolved, el => el.child(this.tag(p, "Resolved")))
              .when(th.isOutdated && !th.isResolved, el => el.child(this.tag(p, "Outdated", p.yellow))))
            .child(div().truncate().text_size(12.5).text_color(th.isResolved ? p.dim : p.text).child(snippet(first?.body ?? ""))));
      }));
      if (drafts.length) body.push(label("Pending"), ...drafts.map(d => this.draftCard(p, d, true)));
    }
    return v_flex().w(PANE - 1).h(h).flex_none()
      .child(h_flex().h(44).flex_none().px(16).gap(8).items_center().text_size(12.5)
        .child(div().flex_1().font_medium().text_color(p.text).child("Review"))
        .when(drafts.length > 0, el => el.child(this.tag(p, `${drafts.length} pending`, p.yellow)))
        .child(div().id("pr-pane-close").size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(p.dim)
          .hover(s => s.bg(p.hover).text_color(p.text)).tooltip("Hide the review pane")
          .on_click((_e, cx) => { this.paneOpen = false; setPref("pr.pane", false); cx.notify(); })
          .child(svg(I("x")).size(13))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("pr-pane").absolute().inset_0().overflow_y_scroll().px(14).pb(14).gap(10).children(body))
        .child(Scrollbar.vertical("pr-pane").absolute().inset_0()))
      .child(div().h(1).flex_none().bg(p.line))
      .child(div().flex_none().p(14).child(this.reviewForm(p)));
  }

  // A comment waiting to go out with the review.
  draftCard(p, d, withPath = false) {
    return v_flex().id(`pd-${d.id}`).w_full().flex_none().rounded(10).bg(tint(p.yellow, "14"))
      .when(withPath, el => el.cursor_pointer().on_click((_e, cx) => this.goToThread({ path: d.path, diffSide: d.side, line: d.line }, cx)))
      .child(h_flex().h(32).pl(12).pr(6).gap(8).items_center().text_size(12)
        .child(div().flex_none().font_medium().text_color(p.yellow).child("Pending"))
        .child(div().flex_1().min_w(0).truncate().font_family(settings().font_family).text_color(p.dim).child(withPath ? `${baseName(d.path)}:${d.line}` : ""))
        .child(div().id(`pd-x-${d.id}`).size(22).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(p.dim)
          .hover(s => s.bg(p.hover).text_color(p.text)).tooltip("Delete this comment")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); this.setDrafts(this.drafts().filter(x => x.id !== d.id)); cx.notify(); })
          .child(svg(I("trash-2")).size(12))))
      .child(div().px(12).pb(10).text_size(13).text_color(p.text).child(TextView.markdown(`pdm-${d.id}`, d.body).selectable(true)));
  }

  status(t) {
    const pr = this.pr;
    const left = [div().child(`Pull request #${this.n}`)];
    if (pr) left.push(h_flex().gap(6).child(div().text_color(t.ansi2).child(`+${pr.additions}`)).child(div().text_color(t.ansi1).child(`−${pr.deletions}`)),
      div().child(`${pr.changedFiles} file${pr.changedFiles === 1 ? "" : "s"}`));
    if (this.busy) left.push(div().text_color(t.muted).child(`${this.busy}…`));
    const right = [];
    if (!pr) return { left, right };
    if (this.tab === "files" && this.view) {
      if (this.pictures) {
        const shown = this.image.status(t);
        left.push(...shown.left);
        right.push(...shown.right);
      } else right.push(this.view.layoutChips(t), sep(t));
      if (this.image && extOf(this.file) === "svg") right.push(chip(t, "svg-text", this.svgText ? "Picture" : "Source", cx => this.setSvgText(!this.svgText, cx)), sep(t));
      if (this.file) {
        const viewed = Boolean(this.viewed?.get(this.file));
        right.push(toggle(t, "pr-viewed", I("check"), "Viewed", viewed, cx => this.setViewed(this.file, !viewed, cx)), sep(t));
      }
      right.push(chip(t, "pr-pane", "Review pane", cx => { this.paneOpen = !this.paneOpen; setPref("pr.pane", this.paneOpen); cx.notify(); }, this.paneOpen), sep(t));
    }
    right.push(chip(t, "pr-web", "GitHub", () => { openPath(pr.url).catch(() => {}); }), sep(t));
    return { left, right };
  }
}
