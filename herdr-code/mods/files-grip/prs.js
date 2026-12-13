// The Files panel's PRs mode: the repository's open pull requests from `gh pr list`, one quiet row each.
// The pull request for the current branch comes first. A click opens it on GitHub; hover for check out
// and copy link.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { exec } from "herdr";
import { fail, copyText } from "./repo.js";
import { openPath } from "./sys.js";
import { shortTime } from "./git.js";
import { I, iconButton, emptyNote, spinner } from "./ui.js";

const FIELDS = "number,title,headRefName,isDraft,url,reviewDecision,author,updatedAt,statusCheckRollup";
const EVERY = 120000;

const ago = iso => shortTime(Date.parse(iso) / 1000);

// "pass" | "fail" | "run" | null
export function checks(pr) {
  const list = pr.statusCheckRollup ?? [];
  if (!list.length) return null;
  if (list.some(c => c.conclusion === "FAILURE" || c.conclusion === "CANCELLED" || c.state === "FAILURE" || c.state === "ERROR")) return "fail";
  if (list.some(c => (c.status && c.status !== "COMPLETED") || c.state === "PENDING")) return "run";
  return "pass";
}

function review(pr) {
  if (pr.isDraft) return "draft";
  if (pr.reviewDecision === "APPROVED") return "approved";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "changes";
  return "review";
}

const REVIEW = { draft: "Draft", approved: "Approved", changes: "Changes requested", review: "Review required" };
const CHECKS = { pass: "Checks passed", fail: "Checks failed", run: "Checks running" };

export class Prs {
  constructor(panel) {
    this.p = panel;
    this.list = null;
    this.key = null;
    this.at = 0;
  }

  visit(saved) { this.list = saved?.list ?? null; this.error = saved?.error ?? null; this.key = saved?.key ?? null; this.at = saved?.at ?? 0; }

  snapshot() { return { list: this.list, error: this.error, key: this.key, at: this.at }; }

  // From each status scan and when the mode is shown: refresh every couple of minutes, or for a new repo.
  scanned(cx, force = false) {
    const repo = this.p.repo;
    if (!repo || this.loading) return;
    const key = JSON.stringify([repo.on ?? null, repo.root]);
    if (!force && key === this.key && Date.now() - this.at < EVERY) return;
    this.key = key;
    this.at = Date.now();
    this.loading = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("gh", ["pr", "list", "--state", "open", "--limit", "100", "--json", FIELDS], { cwd: repo.root, on: repo.on, timeout: 30000 });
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
        }
      } catch (e) {
        this.error = /ENOENT|not found/i.test(String(e)) ? "Pull requests need the GitHub CLI (gh)" : String(e?.message ?? e);
        this.list = [];
      } finally { this.loading = false; cx.notify(); }
    });
  }

  get count() { return this.list?.length ?? 0; }

  checkout(pr, cx) {
    const repo = this.p.repo;
    cx.spawn(async cx => {
      this.p.busy = `Checking out #${pr.number}`;
      cx.notify();
      try {
        const r = await exec("env", ["GH_PROMPT_DISABLED=1", "gh", "pr", "checkout", String(pr.number)], { cwd: repo.root, on: repo.on, timeout: 120000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "gh pr checkout failed");
      } catch (e) { fail(`Couldn't check out #${pr.number}`, e); }
      finally { this.p.busy = null; this.p.refreshNow(cx); cx.notify(); }
    });
  }

  headerActions(t) {
    const repo = this.p.repo;
    // GitHub actions mean nothing until gh can reach the repository; Refresh stays to try again.
    if (!repo) return [];
    if (this.error) return [iconButton(t, "prs-refresh", I("refresh-cw"), "Try again", cx => this.scanned(cx, true))];
    const gh = args => exec("gh", args, { cwd: repo.root, on: repo.on }).catch(() => {});
    return [
      iconButton(t, "prs-create", I("git-pull-request-create"), "Create a pull request on GitHub", () => gh(["pr", "create", "--web"])),
      iconButton(t, "prs-web", I("external-link"), "Pull requests on GitHub", () => gh(["pr", "list", "--web"])),
      iconButton(t, "prs-refresh", I("refresh-cw"), "Refresh", cx => this.scanned(cx, true)),
    ];
  }

  row(t, pr, current) {
    const st = review(pr), ck = checks(pr);
    const tone = t.dim;
    const ckTone = { pass: t.ansi2, fail: t.ansi1, run: t.ansi3 }[ck];
    const id = `pr-${pr.number}`, hovered = this.hover === id;
    return h_flex().id(id).flex_none().pl(8).pr(6).py(6).gap(9).items_start().rounded(7).cursor_pointer()
      .when(current, el => el.bg(t.selected))
      .hover(s => s.bg(current ? t.selected : t.hover))
      .on_hover((h, cx) => { if (h) this.hover = id; else if (this.hover === id) this.hover = null; cx.notify(); })
      .on_click(() => { openPath(pr.url).catch(() => {}); })
      .tooltip(`${REVIEW[st]}${ck ? ` · ${CHECKS[ck]}` : ""}`)
      .child(svg(I(pr.isDraft ? "git-pull-request-draft" : "git-pull-request")).size(14).flex_none().mt(2)
        .text_color(pr.isDraft ? t.dim : t.muted))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_color(t.foreground).child(pr.title))
        .child(h_flex().gap(5).items_center().text_size(11.5).text_color(t.dim).whitespace_nowrap()
          .child(div().flex_none().child(`#${pr.number}`))
          .child(div().min_w(0).truncate().child(pr.headRefName))
          .child(div().flex_none().child(`· ${pr.author?.login ?? ""} · ${ago(pr.updatedAt)}`))))
      .child(hovered
        ? h_flex().flex_none().children([
          iconButton(t, `${id}-checkout`, I("git-branch"), current ? "This branch is checked out" : "Check out this branch", cx => { if (!current) this.checkout(pr, cx); }, { size: 20, iconSize: 13 }),
          iconButton(t, `${id}-copy`, I("copy"), "Copy link", () => copyText(pr.url).catch(e => fail("Couldn't copy", e)), { size: 20, iconSize: 13 }),
        ])
        : v_flex().flex_none().items_end().gap(3).pt(1)
          .child(div().text_size(11).text_color(tone).child(st === "review" ? "" : REVIEW[st]))
          .when(Boolean(ck), el => el.child(div().size(6).mt(1).rounded(3).bg(ckTone))));
  }

  render(t, cx) {
    if (!this.p.repo) return v_flex().flex_1().child(emptyNote(t, "This folder isn't a Git repository."));
    this.scanned(cx);
    if (this.list === null) return v_flex().flex_1().child(h_flex().px(10).py(8).gap(8).items_center().text_size(12).text_color(t.dim).child(spinner(t, 12)).child("Loading…"));
    const branch = this.p.git?.branch?.head;
    const sorted = [...this.list].sort((a, b) => (b.headRefName === branch) - (a.headRefName === branch));
    return div().flex_1().min_h(0).relative()
      .child(v_flex().id("prs-list").absolute().inset_0().overflow_y_scroll().px(6).pt(2).pb(8).gap(1)
        .children(sorted.map(pr => this.row(t, pr, pr.headRefName === branch)))
        .when(!sorted.length, el => el.child(emptyNote(t, this.error ?? "No open pull requests"))))
      .child(Scrollbar.vertical("prs-list").absolute().inset_0());
  }
}
