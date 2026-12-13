// Source Control's commit graph, as VS Code's Graph section: the current branch and its upstream (or every
// branch), one row per commit with its lane lines, branch tags and subject. A click expands the commit
// (one at a time) to list the files it changed; a file opens that file's change in the commit.
import { div, svg, image, PathBuilder } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, notify } from "herdr";
import { parseGraphLog, graphLayout, parseNameStatus, relTime } from "./git.js";
import { git, openFile, icon, isDark, baseName, dirName, copyText, shownViewerTab } from "./repo.js";
import { I, iconButton, sectionHeader, emptyNote, spinner, look, toneColor, badge, PAGE, moreRow } from "./ui.js";

const ROW = 26, FILE_ROW = 24, LANE = 14, MAX = 200;
// Every row in the panel is laid out and painted on each frame, so the graph starts short.
const GRAPH_PAGE = 50;
const FORMAT = "--format=%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s%x1e";
// Full ref names in %D, so a local "feat/x" isn't mistaken for a remote branch.
const DECORATE = "--decorate=full";

export class Graph {
  constructor(panel) {
    this.p = panel;
    this.open = checking() || localStorage.getItem("graph.open") !== "0";
    this.all = !checking() && localStorage.getItem("graph.all") === "1";
    this.commits = null;
    this.rows = null;
    this.key = null;
    // The expanded commit: { sha, files: null while loading, error, cap }.
    this.expanded = null;
  }

  // A new place: what the graph showed there last time (snapshot()), if anything, until it's checked.
  visit(saved) {
    this.commits = saved?.commits ?? null; this.rows = saved?.rows ?? null; this.key = saved?.key ?? null;
    this.error = saved?.error ?? null; this.expanded = saved?.expanded ?? null; this.cap = saved?.cap ?? null;
  }

  snapshot() {
    return { commits: this.commits, rows: this.rows, key: this.key, error: this.error, expanded: this.expanded, cap: this.cap };
  }

  // After each status scan: reload when HEAD, the upstream or the scope moved.
  scanned(cx) {
    const b = this.p.git?.branch;
    const key = JSON.stringify([this.p.repo?.root, b?.oid, b?.upstream, b?.ahead, b?.behind, this.all]);
    if (this.open && key !== this.key) { this.key = key; this.load(cx); }
  }

  load(cx) {
    const repo = this.p.repo, b = this.p.git?.branch;
    if (!repo || this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        // Not --all: that takes in refs/stash and the stash's own internal commits.
        const scope = this.all ? ["HEAD", "--branches", "--remotes", "--tags"] : ["HEAD", ...(b?.upstream ? ["@{upstream}"] : [])];
        const r = await git(repo.root, repo.on, ["log", "--topo-order", DECORATE, "-n", String(MAX), FORMAT, ...scope, "--"]);
        if (this.p.repo !== repo) return;
        if (r.code !== 0) { this.error = r.stderr.includes("does not have any commits") ? "No commits yet" : r.stderr.trim().split("\n")[0]; this.commits = []; this.rows = []; return; }
        this.error = null;
        this.commits = parseGraphLog(r.stdout);
        this.rows = graphLayout(this.commits);
        if (this.expanded && !this.commits.some(c => c.sha === this.expanded.sha)) this.expanded = null;
      } catch (e) { this.error = String(e?.message ?? e); }
      finally { this.loading = false; cx.notify(); }
    });
  }

  toggle(cx) {
    this.open = !this.open;
    if (!checking()) localStorage.setItem("graph.open", this.open ? "1" : "0");
    if (this.open) { this.key = null; this.scanned(cx); }
    cx.notify();
  }

  setScope(all, cx) {
    this.all = all;
    if (!checking()) localStorage.setItem("graph.all", all ? "1" : "0");
    this.key = null;
    this.scanned(cx);
    cx.notify();
  }

  // Opens a commit's file list, closing the one open before; a second click closes it.
  expand(c, cx) {
    if (this.expanded?.sha === c.sha) { this.expanded = null; cx.notify(); return; }
    const repo = this.p.repo, entry = { sha: c.sha, files: null, error: null, cap: PAGE };
    this.expanded = entry;
    cx.notify();
    cx.spawn(async cx => {
      try {
        // Merges list what they brought in over their first parent, as the commit view shows them.
        const r = await git(repo.root, repo.on, ["show", "--format=", "--name-status", "-z", "-M", "--first-parent", "-m", c.sha, "--"], 30000);
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || "git show failed");
        entry.files = parseNameStatus(r.stdout);
      } catch (e) { entry.error = String(e?.message ?? e); entry.files = []; }
      finally { cx.notify(); }
    });
  }

  openCommit(c, keep) {
    const repo = this.p.repo;
    openFile({ path: `${repo.root}/#${c.sha}`, on: repo.on, root: repo.root, keep, view: "commit",
      props: { commit: c.sha }, name: c.sha.slice(0, 7), icon: icon("x.diff", false, false), paneName: `${c.sha.slice(0, 7)}  ·  ${c.subject}` });
  }

  // One file's change in the commit, in the temporary tab (or a kept one).
  openChange(c, item, keep) {
    const repo = this.p.repo, short = c.sha.slice(0, 7);
    openFile({ path: `${repo.root}/${item.path}#${c.sha}`, on: repo.on, root: repo.root, keep, view: "commit",
      props: { commit: c.sha, file: item.path, ...(item.orig ? { orig: item.orig } : {}) },
      name: `${baseName(item.path)} · ${short}`, icon: icon(item.path, false, false),
      paneName: `${item.path.split("/").join("  ›  ")}  ·  ${short}  ·  ${c.subject}` });
  }

  copySha(c) {
    copyText(c.sha).catch(() => {});
    notify({ title: "Commit id copied", body: c.sha, level: "success", timeout: 2500 });
  }

  // One row's lines and dot, painted at lane positions.
  cell(t, row, c, colors) {
    const color = lane => colors[lane % colors.length];
    const x = lane => lane * LANE + LANE / 2;
    const paths = row.segs.map(s => {
      const x1 = x(s.from), y1 = s.y1 * ROW, x2 = x(s.to), y2 = s.y2 * ROW;
      // Straight lane lines (most of a graph) are plain boxes; only bends are paths, which cost more to draw.
      if (x1 === x2) return div().absolute().top(y1).h(y2 - y1).left(x1 - 0.8).w(1.6).bg(color(s.lane));
      // One quarter ellipse across the whole gap and half row (0.5523: the cubic's circle handle), so a
      // bend turns evenly however many lanes it crosses. Into a commit it leaves its lane downwards and
      // meets the dot from the side; out of one it leaves the dot sideways and arrives in its lane downwards.
      const b = PathBuilder.stroke(1.6).move_to(x1, y1), k = 0.5523;
      if (y1 === 0) b.cubic_bezier_to(x2, y2, x1, y1 + (y2 - y1) * k, x2 - (x2 - x1) * k, y2);
      else b.cubic_bezier_to(x2, y2, x1 + (x2 - x1) * k, y1, x2, y2 - (y2 - y1) * k);
      return globalThis.window.paint_path(b.build(), color(s.lane)).absolute().top(0).left(0).size_full();
    });
    const merge = c.parents.length > 1, dot = c.head ? 10 : merge ? 8 : 7;
    const at = color(row.col);
    return div().relative().w(Math.max(1, row.width) * LANE).h(ROW).flex_none()
      .children(paths)
      .child(div().absolute().size(dot).rounded(dot / 2).top(ROW / 2 - dot / 2).left(x(row.col) - dot / 2)
        .when(c.head || merge, el => el.border_2().border_color(at).bg(t.background))
        .when(!c.head && !merge, el => el.bg(at)));
  }

  // The lanes leaving a commit's row, carried straight down through its expanded file rows.
  through(t, row, colors) {
    const seen = new Set();
    const lines = row.segs.filter(s => s.y2 === 1 && !seen.has(s.to) && seen.add(s.to))
      .map(s => div().absolute().top(0).bottom(0).w(1.6).left(s.to * LANE + LANE / 2 - 0.8).bg(colors[s.lane % colors.length]));
    return div().relative().w(Math.max(1, row.width) * LANE).h_full().flex_none().children(lines);
  }

  badge(t, ref, color) {
    const tag = ref.kind === "tag", remote = ref.kind === "remote", name = ref.name;
    return h_flex().h(17).flex_none().px(5).gap(3).items_center().rounded(5).text_size(10.5)
      .bg(look(t).field).text_color(t.muted).max_w(96)
      .child(svg(I(tag ? "tag" : remote ? "cloud" : "git-branch")).size(10).flex_none().text_color(color))
      .child(div().min_w(0).truncate().child(name));
  }

  // The expanded commit's files.
  details(t, c, row, colors, shown) {
    const e = this.expanded, repo = this.p.repo;
    const line = (id, h) => h_flex().id(id).h(h).flex_none().pl(6).pr(6).gap(6).items_center().rounded(6).child(this.through(t, row, colors));
    const out = [];
    if (!e.files) return [line(`graph-wait-${c.sha}`, FILE_ROW).child(spinner(t, 12))];
    if (e.error || !e.files.length) return [line(`graph-none-${c.sha}`, FILE_ROW).text_size(12).text_color(t.dim).child(e.error ?? "No file changes")];
    for (const item of e.files.slice(0, e.cap)) {
      const name = baseName(item.path), dir = dirName(item.path);
      const on = shown?.view === "commit" && shown.commit === c.sha && shown.path === `${repo.root}/${item.path}#${c.sha}`;
      out.push(line(`graph-file-${c.sha}-${item.path}`, FILE_ROW).cursor_pointer()
        .when(on, el => el.bg(t.selected)).hover(s => s.bg(on ? t.selected : t.hover))
        .when(Boolean(item.orig), el => el.tooltip(`${item.orig} → ${item.path}`))
        .on_click((ev, cx) => { cx.stop_propagation(); this.openChange(c, item, ev.click_count >= 2); })
        .child(image(icon(item.path, false, false, isDark(t))).size(16).flex_none())
        .child(h_flex().flex_1().min_w(0).gap(6).items_baseline()
          .child(div().flex_none().max_w_full().truncate().text_color(toneColor(t, item.tone)).when(Boolean(item.strike), el => el.line_through()).child(name))
          .when(Boolean(dir), el => el.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dir))))
        .child(badge(t, item.letter, item.tone)));
    }
    const more = Math.min(PAGE, e.files.length - e.cap);
    if (more > 0) out.push(moreRow(t, `graph-more-${c.sha}`, `Showing ${e.cap} of ${e.files.length} · show ${more} more`, () => { e.cap += PAGE; }));
    return out;
  }

  render(t, cx) {
    const header = sectionHeader(t, {
      id: "scm-group-graph", label: this.all ? "Graph · all branches" : "Graph", open: this.open, hovered: this.hover,
      onHover: (h, cx) => { this.hover = h; cx.notify(); },
      onToggle: cx => this.toggle(cx),
      actions: [
        ...(this.expanded ? [iconButton(t, "graph-collapse", I("list-collapse"), "Collapse commit", cx => { this.expanded = null; cx.notify(); }, { size: 20, iconSize: 13 })] : []),
        iconButton(t, "graph-scope", I("git-branch"), this.all ? "Show the current branch only" : "Show all branches", cx => this.setScope(!this.all, cx), { size: 20, iconSize: 13 }),
      ],
    });
    if (!this.open) return [header];
    if (!this.rows) return [header, h_flex().h(ROW).px(10).child(spinner(t, 12))];
    if (this.error || !this.rows.length) return [header, emptyNote(t, this.error ?? "No commits")];
    const colors = [t.ansi4, t.ansi3, t.ansi5, t.ansi2, t.ansi1, t.ansi6];
    const branch = this.p.git?.branch?.head;
    const shown = shownViewerTab();
    const rows = [];
    const cap = this.cap ?? GRAPH_PAGE;
    this.commits.slice(0, cap).forEach((c, i) => {
      const row = this.rows[i], color = colors[row.col % colors.length];
      const open = this.expanded?.sha === c.sha, hovered = this.rowHover === c.sha;
      // The current branch first; one tag shown, the rest counted (and listed in the tooltip).
      const mine = r => r.kind === "branch" && r.name === branch;
      const refs = [...c.refs].sort((a, b) => mine(b) - mine(a));
      const actions = [
        ...(hovered ? [iconButton(t, `graph-${c.sha}-copy`, I("copy"), "Copy commit id", () => this.copySha(c), { size: 20, iconSize: 13 })] : []),
        iconButton(t, `graph-${c.sha}-open`, I("files"), "Open all changes", (cx, e) => this.openCommit(c, e?.click_count >= 2), { size: 20, iconSize: 13 }),
      ];
      const showActions = hovered || open;
      rows.push(h_flex().id(`graph-${c.sha}`).h(ROW).flex_none().pl(6).pr(6).gap(6).items_center().rounded(6).cursor_pointer()
        .when(open, el => el.bg(t.selected)).hover(s => s.bg(open ? t.selected : t.hover))
        .on_hover((h, cx) => { if (h) this.rowHover = c.sha; else if (this.rowHover === c.sha) this.rowHover = null; cx.notify(); })
        .tooltip(`${c.sha.slice(0, 7)} · ${c.author} · ${relTime(c.time)}${refs.length ? `\n${refs.map(r => r.name).join(", ")}` : ""}\n${c.subject}`)
        .on_click((_e, cx) => this.expand(c, cx))
        .child(this.cell(t, row, c, colors))
        .child(div().flex_1().min_w(0).truncate().text_color(c.head || open ? t.foreground : t.muted).when(c.head, el => el.font_medium()).child(c.subject))
        .when(showActions, el => el.child(h_flex().flex_none().children(actions)))
        .when(!showActions, el => el.children(refs.slice(0, 1).map(r => this.badge(t, r, color)))
          .when(refs.length > 1, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`+${refs.length - 1}`)))));
      if (open) rows.push(...this.details(t, c, row, colors, shown));
    });
    const more = Math.min(GRAPH_PAGE, this.commits.length - cap);
    if (more > 0) return [header, ...rows, moreRow(t, "graph-more", `Showing ${cap} of ${this.commits.length} commits · show ${more} more`, () => { this.cap = cap + GRAPH_PAGE; })];
    return [header, ...rows, ...(this.commits.length >= MAX ? [emptyNote(t, `Showing the latest ${MAX} commits`)] : [])];
  }
}
