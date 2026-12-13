// The Files panel's PRs mode, laid out like Source Control: the repository's open pull requests, the current
// branch's first, then newest. A click opens the pull request in a viewer tab
// (conversation, checks, commits, files); the chevron unfolds its checks and changed files, and a file
// opens its diff. Hover for check out, GitHub and more; right-click for everything else.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { exec, checking, notify, setShared } from "herdr";
import { fail, copyText, icon, isDark, openFile, shownViewerTab, baseName } from "./repo.js";
import { openPath } from "./sys.js";
import { shortTime, pathTree } from "./git.js";
import { I, iconButton, emptyNote, spinner, badge, folderDot, toneColor, PAGE, moreRow } from "./ui.js";
import { openMenu } from "./menu.js";
import { checks, checksLabel, review, REVIEW, ordered, changeOf, mergeMethod, prPath } from "./prmodel.js";

const FIELDS = "number,title,headRefName,headRefOid,baseRefName,isDraft,url,reviewDecision,author,updatedAt,statusCheckRollup,reviewRequests,additions,deletions,changedFiles";
const EVERY = 120000;
const ROW = 24;

const ago = iso => shortTime(Date.parse(iso) / 1000);
const CHECK_ICON = { pass: "circle-check", fail: "circle-x", run: "circle-dot", skip: "circle-minus" };
const checkTone =(t, s) => ({ pass: t.ansi2, fail: t.ansi1, run: t.ansi3 })[s] ?? t.dim;
const prTone = (t, st) => ({ approved: t.ansi2, changes: t.ansi1, draft: t.dim })[st] ?? t.muted;

export class Prs {
  constructor(panel) {
    this.p = panel;
    this.list = null;
    this.key = null;
    this.at = 0;
    this.open = new Set();
    this.closedFolders = new Set();
    this.details = {};
    this.limits = {};
  }

  visit(saved) {
    this.list = saved?.list ?? null; this.error = saved?.error ?? null; this.key = saved?.key ?? null; this.at = saved?.at ?? 0;
    this.me = saved?.me ?? null; this.open = new Set(saved?.open ?? []); this.details = saved?.details ?? {};
  }

  snapshot() {
    const details = Object.fromEntries(Object.entries(this.details).filter(([, d]) => !d.loading));
    return { list: this.list, error: this.error, key: this.key, at: this.at, me: this.me, open: [...this.open], details };
  }

  gh(args, timeout = 30000) {
    const repo = this.p.repo;
    return exec("env", ["GH_PROMPT_DISABLED=1", "gh", ...args], { cwd: repo.root, on: repo.on, timeout });
  }

  // From each status scan and when the mode is shown: refresh every couple of minutes, or for a new repo.
  scanned(cx, force = false) {
    const repo = this.p.repo;
    if (!repo || this.loading) return;
    const key = JSON.stringify([repo.on ?? null, repo.root]);
    if (!force && key === this.key && Date.now() - this.at < EVERY) return;
    if (key !== this.key) { this.open.clear(); this.details = {}; }
    this.key = key;
    this.at = Date.now();
    this.loading = true;
    cx.spawn(async cx => {
      try {
        if (!this.me) {
          const who = await this.gh(["api", "user", "--jq", ".login"]).catch(() => null);
          if (who?.code === 0) this.me = who.stdout.trim() || null;
        }
        const r = await this.gh(["pr", "list", "--state", "open", "--limit", "100", "--json", FIELDS]);
        if (this.p.repo !== repo) return;
        if (r.code !== 0) {
          const msg = r.stderr.trim();
          this.error = /no git remotes|not a git repository|none of the git remotes/i.test(msg) ? "This repository isn't on GitHub"
            : /auth login|not logged in|authenticat/i.test(msg) ? "Sign in to the GitHub CLI to see pull requests: run gh auth login in a terminal"
            : msg.split("\n")[0] || "Couldn't list pull requests";
          this.list = [];
        } else {
          this.error = null;
          this.list = JSON.parse(r.stdout);
          // A pull request with new commits lists its files again when next unfolded.
          for (const pr of this.list) {
            const d = this.details[pr.number];
            if (d && d.oid !== pr.headRefOid) delete this.details[pr.number];
          }
          for (const n of this.open) if (!this.details[n]) this.loadFiles(this.list.find(p => p.number === n), cx);
        }
      } catch (e) {
        this.error = /ENOENT|not found/i.test(String(e)) ? "Pull requests need the GitHub CLI (gh)" : String(e?.message ?? e);
        this.list = [];
      } finally { this.loading = false; cx.notify(); }
    });
  }

  get count() { return this.list?.length ?? 0; }

  loadFiles(pr, cx) {
    if (!pr || this.details[pr.number]?.loading) return;
    const repo = this.p.repo;
    this.details[pr.number] = { oid: pr.headRefOid, loading: true };
    cx.spawn(async cx => {
      try {
        const r = await this.gh(["pr", "view", String(pr.number), "--json", "files"]);
        if (this.p.repo !== repo) return;
        if (r.code !== 0) throw new Error(r.stderr.trim() || "gh pr view failed");
        this.details[pr.number] = { oid: pr.headRefOid, files: JSON.parse(r.stdout).files ?? [] };
      } catch (e) {
        this.details[pr.number] = { oid: pr.headRefOid, error: String(e?.message ?? e) };
      } finally { cx.notify(); }
    });
  }

  toggle(pr, cx) {
    if (this.open.has(pr.number)) this.open.delete(pr.number);
    else { this.open.add(pr.number); if (!this.details[pr.number]) this.loadFiles(pr, cx); }
    cx.notify();
  }

  // The pull request in a viewer tab: `tab` picks conversation, checks, commits or files; `file` one file's diff.
  show(pr, { keep = false, tab = null, file = null } = {}, cx) {
    const repo = this.p.repo;
    if (!repo) return;
    const path = prPath(repo.root, pr.number, file);
    if (tab) setShared("viewer.prTab", { path, tab, n: Date.now() });
    cx.spawn(async () => {
      await openFile({ path, on: repo.on, root: repo.root, keep, view: "pr",
        props: { pr: pr.number, ...(file ? { file } : {}), ...(tab ? { tab } : {}) },
        name: file ? baseName(file) : `#${pr.number}`,
        icon: file ? icon(file, false, false) : "mods/viewer/pr.svg",
        paneName: file ? `${file.split("/").join("  ›  ")}  ·  #${pr.number}` : `#${pr.number}  ·  ${pr.title}` });
    });
  }

  // ---- GitHub actions ----

  async run(label, args, cx, { done, timeout = 120000 } = {}) {
    this.p.busy = label;
    cx.notify();
    try {
      const r = await this.gh(args, timeout);
      if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `gh ${args.slice(0, 2).join(" ")} failed`);
      if (done) notify({ title: done, level: "success", timeout: 3000 });
      return true;
    } catch (e) { fail(`${label} failed`, e); return false; }
    finally { this.p.busy = null; this.scanned(cx, true); cx.notify(); }
  }

  checkout(pr, cx) {
    cx.spawn(async cx => {
      await this.run(`Checking out #${pr.number}`, ["pr", "checkout", String(pr.number)], cx);
      this.p.refreshNow(cx);
    });
  }

  merge(pr, cx) {
    cx.spawn(async cx => {
      const r = await this.gh(["repo", "view", "--json", "viewerDefaultMergeMethod"]).catch(() => null);
      const m = mergeMethod(r?.code === 0 ? JSON.parse(r.stdout).viewerDefaultMergeMethod : null);
      this.p.confirm({ title: `Merge #${pr.number} into ${pr.baseRefName}?`, detail: `${m.label} on GitHub. The branch stays.`, label: m.label },
        cx => cx.spawn(async cx => this.run(`Merge #${pr.number}`, ["pr", "merge", String(pr.number), m.flag], cx, { done: `Merged #${pr.number}` })));
    });
  }

  find(n) { return this.list?.find(pr => pr.number === n) ?? null; }

  // Menu actions (menu.js "pr"), sent back through the panel's act().
  act(action, target, cx) {
    const pr = this.find(target.number);
    if (!pr) return;
    const n = String(pr.number);
    switch (action) {
      case "pr-open": return this.show(pr, { keep: true }, cx);
      case "pr-web": return void openPath(pr.url).catch(() => {});
      case "pr-checkout": return this.checkout(pr, cx);
      case "pr-copy-link": return void copyText(pr.url).catch(e => fail("Couldn't copy", e));
      case "pr-copy-branch": return void copyText(pr.headRefName).catch(e => fail("Couldn't copy", e));
      case "pr-checks": return this.show(pr, { keep: true, tab: "checks" }, cx);
      case "pr-ready": return void cx.spawn(async cx => this.run(`Mark #${n} ready`, ["pr", "ready", n], cx, { done: `#${n} is ready for review` }));
      case "pr-draft": return void cx.spawn(async cx => this.run(`Convert #${n} to draft`, ["pr", "ready", n, "--undo"], cx, { done: `#${n} is a draft again` }));
      case "pr-approve":
        return this.p.confirm({ title: `Approve #${n}?`, detail: pr.title, label: "Approve" },
          cx => cx.spawn(async cx => this.run(`Approve #${n}`, ["pr", "review", n, "--approve"], cx, { done: `Approved #${n}` })));
      case "pr-merge": return this.merge(pr, cx);
      default: return;
    }
  }

  menu(pr) {
    const branch = this.p.git?.branch?.head;
    openMenu({ kind: "pr", panel: this.p.id, root: this.p.root, on: this.p.on ?? null,
      target: { number: pr.number, draft: Boolean(pr.isDraft), mine: Boolean(this.me) && pr.author?.login === this.me, current: pr.headRefName === branch } });
  }

  // ---- Drawing ----

  headerActions(t) {
    const repo = this.p.repo;
    // GitHub actions mean nothing until gh can reach the repository; Refresh stays to try again.
    if (!repo) return [];
    if (this.error) return [iconButton(t, "prs-refresh", I("refresh-cw"), "Try again", cx => this.scanned(cx, true))];
    return [
      iconButton(t, "prs-create", I("git-pull-request-create"), "Create a pull request on GitHub", () => { this.gh(["pr", "create", "--web"]).catch(() => {}); }),
      iconButton(t, "prs-web", I("external-link"), "Pull requests on GitHub", () => { this.gh(["pr", "list", "--web"]).catch(() => {}); }),
      iconButton(t, "prs-refresh", I("refresh-cw"), "Refresh", cx => this.scanned(cx, true)),
    ];
  }

  hoverer(id) {
    return (h, cx) => { if (h) this.hover = id; else if (this.hover === id) this.hover = null; cx.notify(); };
  }

  guides(t, depth) {
    return Array.from({ length: depth }, (_, i) => div().absolute().top(0).bottom(0).left(8 + i * 16 + 6).w(1).bg(t.border));
  }

  row(t, pr, current) {
    const st = review(pr), k = checks(pr);
    const id = `pr-${pr.number}`, hovered = this.hover === id, open = this.open.has(pr.number);
    const tab = this.shownTab;
    const shown = tab?.view === "pr" && tab.path === prPath(this.p.repo.root, pr.number);
    const small = (sid, ic, label, action) => iconButton(t, `${id}-${sid}`, I(ic), label, action, { size: 20, iconSize: 13 });
    return h_flex().id(id).flex_none().pl(4).pr(6).py(5).gap(6).items_start().rounded(7).cursor_pointer()
      .when(shown, el => el.bg(t.selected))
      .hover(s => s.bg(shown ? t.selected : t.hover))
      .on_hover(this.hoverer(id))
      .on_click((e, cx) => this.show(pr, { keep: e.click_count >= 2 }, cx))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menu(pr); })
      .tooltip(`${pr.headRefName} → ${pr.baseRefName}\n${REVIEW[st]}${k.total ? ` · ${checksLabel(k)}` : ""}`)
      .child(div().id(`${id}-fold`).size(16).flex_none().mt(1).flex().items_center().justify_center().rounded(4)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(pr, cx); })
        .child(svg(I(open ? "chevron-down" : "chevron-right")).size(12).text_color(t.dim)))
      .child(svg(I(pr.isDraft ? "git-pull-request-draft" : "git-pull-request")).size(14).flex_none().mt(2).text_color(prTone(t, st)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_color(t.foreground).when(current, el => el.font_medium()).child(pr.title))
        .child(h_flex().gap(5).items_center().text_size(11.5).text_color(t.dim).whitespace_nowrap()
          .child(div().flex_none().child(`#${pr.number}`))
          .child(div().min_w(0).truncate().child(`${pr.author?.login ?? ""} · ${ago(pr.updatedAt)}`))
          .when(st === "approved" || st === "changes", el => el.child(div().flex_none().text_color(prTone(t, st)).child(st === "approved" ? "Approved" : "Changes")))
          .when(Boolean(this.me) && (pr.reviewRequests ?? []).some(r => r.login === this.me), el => el.child(div().flex_none().text_color(t.ansi3).child("Review requested")))))
      .child(hovered
        ? h_flex().flex_none().children([
          small("checkout", "git-branch", current ? "This branch is checked out" : `Check out ${pr.headRefName}`, cx => { if (!current) this.checkout(pr, cx); }),
          small("web", "external-link", "Open on GitHub", () => { openPath(pr.url).catch(() => {}); }),
          small("more", "ellipsis", "More actions", () => this.menu(pr)),
        ])
        : v_flex().flex_none().items_end().gap(3).pt(1)
          .child(h_flex().gap(4).items_center().text_size(11)
            .child(div().text_color(t.ansi2).child(`+${pr.additions ?? 0}`))
            .child(div().text_color(t.ansi1).child(`−${pr.deletions ?? 0}`)))
          .when(Boolean(k.state), el => el.child(svg(I(CHECK_ICON[k.state])).size(12).text_color(checkTone(t, k.state)))));
  }

  // Under an unfolded pull request: its description, its checks and its changed files as a tree.
  children(t, pr) {
    const out = [], base = `pr-${pr.number}`, k = checks(pr);
    const tab = this.shownTab, root = this.p.repo.root;
    const line = (id, depth) => h_flex().id(id).relative().h(ROW).flex_none().pl(8 + depth * 16).pr(6).gap(6).items_center().rounded(6).cursor_pointer()
      .children(this.guides(t, depth));
    const isShown = file => tab?.view === "pr" && tab.path === prPath(root, pr.number, file);
    out.push(line(`${base}-desc`, 1).hover(s => s.bg(t.hover)).on_click((e, cx) => this.show(pr, { keep: e.click_count >= 2, tab: "conversation" }, cx))
      .child(div().w(12).flex_none())
      .child(svg(I("message-square")).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child("Description")));
    if (k.total) out.push(line(`${base}-checks`, 1).hover(s => s.bg(t.hover)).on_click((e, cx) => this.show(pr, { keep: e.click_count >= 2, tab: "checks" }, cx))
      .child(div().w(12).flex_none())
      .child(svg(I(CHECK_ICON[k.state])).size(14).flex_none().text_color(checkTone(t, k.state)))
      .child(div().flex_1().min_w(0).truncate().child(checksLabel(k))));
    const d = this.details[pr.number];
    if (!d || d.loading) {
      out.push(h_flex().h(ROW).flex_none().pl(8 + 16 + 18).gap(8).items_center().text_size(12).text_color(t.dim).child(spinner(t, 12)).child("Loading files…"));
      return out;
    }
    if (d.error) { out.push(div().pl(8 + 16 + 18).py(4).text_size(12).text_color(t.dim).child(d.error)); return out; }
    const cap = this.limits[pr.number] ?? PAGE;
    const shown = d.files.slice(0, cap);
    const walk = (nodes, depth) => {
      for (const node of nodes) {
        const id = `${base}/${node.path}`;
        if (!node.dir) {
          const f = node.item, [letter, tone] = changeOf(f), hovered = this.hover === id, on = isShown(f.path);
          out.push(line(id, depth).when(on, el => el.bg(t.selected)).hover(s => s.bg(on ? t.selected : t.hover))
            .on_hover(this.hoverer(id))
            .on_click((e, cx) => this.show(pr, { keep: e.click_count >= 2, file: f.path, tab: "files" }, cx))
            .tooltip(`${f.path} · +${f.additions} −${f.deletions}`)
            .child(div().w(12).flex_none())
            .child(image(icon(f.path, false, false, isDark(t))).size(16).flex_none())
            .child(div().flex_1().min_w(0).truncate().text_color(toneColor(t, tone)).when(tone === "deleted", el => el.line_through()).child(node.name))
            .when(hovered, el => el.child(h_flex().flex_none().gap(4).text_size(11)
              .child(div().text_color(t.ansi2).child(`+${f.additions}`)).child(div().text_color(t.ansi1).child(`−${f.deletions}`))))
            .child(badge(t, letter, tone)));
          continue;
        }
        const open = !this.closedFolders.has(id);
        const tones = [];
        const collect = n => n.dir ? n.children.forEach(collect) : tones.push(changeOf(n.item)[1]);
        collect(node);
        const top = ["modified", "deleted", "added", "renamed"].find(x => tones.includes(x));
        out.push(line(id, depth).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { if (open) this.closedFolders.add(id); else this.closedFolders.delete(id); cx.notify(); })
          .child(svg(I(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim))
          .child(image(icon(node.path, true, open, isDark(t))).size(16).flex_none())
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(node.name))
          .when(!open, el => el.child(folderDot(t, top))));
        if (open) walk(node.children, depth + 1);
      }
    };
    walk(pathTree(shown), 1);
    const more = Math.min(PAGE, d.files.length - cap);
    if (more > 0) out.push(moreRow(t, `${base}-more`, `Showing ${cap} of ${d.files.length} files · show ${more} more`, () => { this.limits[pr.number] = cap + PAGE; }));
    if (!d.files.length) out.push(div().pl(8 + 16 + 18).py(4).text_size(12).text_color(t.dim).child("No changed files"));
    return out;
  }

  render(t, cx) {
    if (!this.p.repo) return v_flex().flex_1().child(emptyNote(t, "This folder isn't a Git repository."));
    this.scanned(cx);
    if (this.list === null) return v_flex().flex_1().child(h_flex().px(10).py(8).gap(8).items_center().text_size(12).text_color(t.dim).child(spinner(t, 12)).child("Loading…"));
    this.shownTab = shownViewerTab();
    const branch = this.p.git?.branch?.head;
    const rows = [];
    for (const pr of ordered(this.list, branch)) {
      rows.push(this.row(t, pr, pr.headRefName === branch));
      if (this.open.has(pr.number)) rows.push(...this.children(t, pr));
    }
    // The current branch without a pull request: offer to open one, as VS Code does.
    const b = this.p.git?.branch;
    const offer = !this.error && b?.head && b.upstream && !this.list.some(pr => pr.headRefName === b.head)
      && !["main", "master", "dev", "develop", "staging", "trunk"].includes(b.head);
    return div().flex_1().min_h(0).relative()
      .child(v_flex().id("prs-list").absolute().inset_0().overflow_y_scroll().px(6).pt(2).pb(8).gap(1)
        .when(Boolean(offer), el => el.child(h_flex().id("prs-offer").flex_none().mx(4).mb(4).px(10).h(30).gap(8).items_center().rounded(7)
          .bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover)).text_size(12)
          .on_click(() => { this.gh(["pr", "create", "--web"]).catch(() => {}); })
          .child(svg(I("git-pull-request-create")).size(13).flex_none().text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(`Create a pull request for ${b.head}`))))
        .children(rows)
        .when(!this.list.length, el => el.child(emptyNote(t, this.error ?? "No open pull requests"))))
      .child(Scrollbar.vertical("prs-list").absolute().inset_0());
  }
}
