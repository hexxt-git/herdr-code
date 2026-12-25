// Opens one file in a tab: code and text in an editor; images, video, audio, PDF and CSV in viewers.
// The Files panel (hexxt-files) opens these with props { path, on, root }.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, props, theme, settings, nextCommand, panes, spaces, run, checking, shared, setShared, window, openOverlay, focused } from "herdr";
import { kindOf, baseName, pruneCache, iconButton, message } from "./util.js";
import { openPath, revealPath } from "./sys.js";
import { TextKind } from "./text.js";
import { ImageKind } from "./image.js";
import { PdfKind } from "./pdf.js";
import { CsvKind } from "./csv.js";
import { AudioKind, VideoKind } from "./media.js";
import { MarkdownKind } from "./markdown.js";
import { TreeKind } from "./data.js";
import { SqliteKind } from "./sqlite.js";
import { ArchiveKind } from "./archive.js";
import { FontKind } from "./font.js";
import { HexKind } from "./hex.js";
import { DiffKind } from "./diff.js";
import { OfficeKind } from "./office.js";
import { GitDiffKind, CommitKind } from "./gitkinds.js";
import { PrKind } from "./prkind.js";
import { FolderKind } from "./folder.js";

const KINDS = {
  text: TextKind, markdown: MarkdownKind, image: ImageKind, pdf: PdfKind, csv: CsvKind, audio: AudioKind, video: VideoKind,
  tree: TreeKind, sqlite: SqliteKind, archive: ArchiveKind, font: FontKind, hex: HexKind, diff: DiffKind, office: OfficeKind,
  gitdiff: GitDiffKind, commit: CommitKind, pr: PrKind, folder: FolderKind,
};
// Props { view: "diff" | "commit" | "pr" } show a Git or GitHub view rather than the file; { dir: true } a folder.
const firstKind = p => p.dir ? "folder" : p.view === "diff" ? "gitdiff" : p.view === "commit" ? "commit" : p.view === "pr" ? "pr" : kindOf(p.path);
// New each time this source loads. A reload keeps the view but stops its tasks and timers,
// so a copy that sees a different build restarts what it was doing.
const BUILD = Symbol("build");

export default class Viewer extends View {
  init(_props, cx) {
    const p = props();
    this.props = p ?? {};
    this.path = p?.path ?? null;
    this.on = p?.on ?? null;
    this.root = p?.root ?? null;
    this.size = { width: 0, height: 0 };
    this.focus = cx.focus_handle();
    this.build = BUILD;
    this.gotoSeen = shared("viewer.goto")?.n ?? 0;
    this.modeSeen = shared("viewer.mode")?.n ?? 0;
    this.renameSeen = shared("viewer.rename")?.n ?? 0;
    pruneCache();
    if (this.path) this.switchKind(firstKind(this.props), cx);
    this.listen(cx);
    this.startTicker(cx);
  }

  // One clock for the whole view, four times a second, restarted by revive() after a reload.
  // Periodic work lives here as impl.tick(cx, n, shown), which says whether to redraw. `shown` is
  // false while the window is covered or hidden: polling waits then, but a track still has to end
  // on time.
  startTicker(cx) {
    const me = Symbol("ticker");
    this.ticker = me;
    let n = 0;
    cx.timer.every(250, cx => {
      if (this.ticker !== me) return;
      n++;
      const shown = this.onScreen();
      if (shown && !this.wasShown) this.impl?.revisit?.();
      this.wasShown = shown;
      // Picture bursts are short, so they run hidden too; a view left stale while hidden stays stale.
      let redraw = this.redraws > 0;
      if (redraw) this.redraws--;
      try {
        if (this.impl?.tick?.(cx, n, shown)) {
          if (shown) redraw = true; else this.owed = true;
        }
      } catch (e) {
        console.log(`viewer tick: ${e?.message ?? e}`);
      }
      if (shown && this.owed) { this.owed = false; redraw = true; }
      if (redraw) cx.notify();
    });
  }

  // Whether this copy's tab is the one shown. Copies in background tabs stay alive, and polling from
  // all of them adds up, so they wait until shown. A viewer with no record in viewer.tabs counts as shown.
  onScreen() {
    if (window()?.visible === false) return false;
    const tabs = shared("viewer.tabs");
    if (!tabs) return true;
    const view = this.props.view ?? null;
    let mine = false;
    const tab = focused()?.tab;
    for (const id in tabs) {
      const e = tabs[id];
      if (e.path !== this.path || (e.view ?? null) !== view) continue;
      if (id === tab) return true;
      mine = true;
    }
    return !mine;
  }

  // A picture file Herdr hasn't shown before paints only on a later frame, with nothing to say when:
  // 10–20 s later for a newly written one. The view redraws for the next 30 s, or `ticks` × 250 ms.
  pictureAdded(ticks = 120) {
    this.redraws = Math.max(this.redraws ?? 0, ticks);
  }

  listen(cx) {
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") (this.impl?.focusTarget?.() ?? this.focus).focus();
        // ⌘B is bound here for Markdown bold; anywhere else it keeps folding the sidebar.
        else if (c === "bold" && this.kind !== "markdown") {
          if (shared("layout") === "herdr-code") run("hexxt-tabs.sidebar");
          else run("layout.toggle", { id: "sidebar" });
        }
        // ⌘K is Markdown's link; anywhere else it opens Go to.
        else if (c === "link" && this.kind !== "markdown") run("mod.open", { name: "hexxt-picker" });
        else if (c === "confirm") { const job = this.confirming; this.confirming = null; job?.(cx); }
        else this.impl?.command?.(c, cx);
        cx.notify();
      }
    });
  }

  revive(cx) {
    this.build = BUILD;
    this.listen(cx);
    this.startTicker(cx);
    if (this.impl && !this.impl.loaded) this.startLoad(cx);
  }

  switchKind(kind, cx) {
    this.impl?.close?.();
    this.kind = kind;
    this.impl = new KINDS[kind](this);
    if (cx) this.startLoad(cx);
    else this.pendingLoad = true;
  }

  // Loads run as their own task: its cx stays valid across the awaits inside.
  startLoad(cx) {
    const impl = this.impl;
    cx.spawn(async cx => { await impl.load(cx); impl.loaded = true; cx.notify(); });
  }

  // A pane mod isn't told its pane id. The Files panel names the panes it opens; for any other
  // way in, the one unnamed viewer pane is this new copy, so it takes the file's name.
  nameOwnPane() {
    if (this.named || !this.path || checking()) return;
    const unnamed = panes().filter(p => p.mod === "viewer" && !p.name);
    if (unnamed.length > 1) return;
    this.named = true;
    if (unnamed.length !== 1) return;
    this.own = { pane: unnamed[0].pane, tab: unnamed[0].tab };
    run("pane.rename", { pane: this.own.pane, name: baseName(this.path) });
  }

  // Shows another file in this same tab (the next image in its folder, say), keeping the tab's
  // name, the pane's path and the Files panel's record of the tab in step.
  showFile(path, cx) {
    this.retarget(path);
    this.switchKind(kindOf(path), cx);
  }

  // Points this tab at another path (`extra` joins its viewer.tabs record). The shown tab wins when two
  // tabs have the same path: that is the one being used.
  retarget(path, extra = {}) {
    const old = this.path, tabs = shared("viewer.tabs") ?? {}, shownTab = focused()?.tab;
    const tabId = tabs[shownTab]?.path === old ? shownTab : Object.keys(tabs).find(id => tabs[id].path === old);
    this.path = path;
    if (tabId) {
      setShared("viewer.tabs", { ...tabs, [tabId]: { ...tabs[tabId], path, ...extra } });
      run("tab.rename", { id: tabId, name: baseName(path) });
      const pane = panes().find(p => p.mod === "viewer" && p.tab === tabId);
      const root = tabs[tabId].root;
      const rel = root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : baseName(path);
      if (pane) run("pane.rename", { pane: pane.pane, name: rel.split("/").join("  ›  ") });
    } else if (this.own) {
      run("tab.rename", { id: this.own.tab, name: baseName(path) });
      run("pane.rename", { pane: this.own.pane, name: baseName(path) });
    }
  }

  async close() {
    this.ticker = null;
    await this.impl?.close?.();
  }

  // Asks with the confirm card; Confirm comes back as the viewer.confirm command and runs `job`.
  confirmThen({ title, detail, label }, job) {
    this.confirming = job;
    openOverlay({ mod: "hexxt-confirm", kind: "dialog", frame: "none", width: 420, height: 168,
      props: { title, detail, confirm: label, program: { icon: `mods/hexxt-files/i/${/delete|trash/i.test(label ?? "") ? "trash-2" : "undo-2"}.svg`, tint: true }, command: { name: "viewer.confirm" } } });
  }

  // From a Git view: the file itself, in its own tab.
  openFileTab(cx) {
    cx.spawn(async () => {
      const tabs = shared("viewer.tabs") ?? {};
      const same = Object.entries(tabs).find(([, e]) => !e.view && e.path === this.path && (e.on ?? null) === this.on);
      if (same) { run("tab.select", { id: same[0] }); return; }
      const space = spaces().find(s => s.active);
      if (!space) return;
      const r = await exec("herdr-app", ["do", "tab.new", "--space", space.id, "--name", baseName(this.path), "--mod", "viewer", "--props", JSON.stringify({ path: this.path, on: this.on, root: this.root })]);
      const made = JSON.parse(r.stdout || "{}");
      if (!made.tab) return;
      const icon = tabs[Object.keys(tabs).find(id => tabs[id].path === this.path)]?.icon;
      setShared("viewer.tabs", { ...(shared("viewer.tabs") ?? {}), [made.tab]: { path: this.path, on: this.on, root: this.root, preview: false, icon } });
    });
  }

  // Another mod asked to move a file's cursor (shared "viewer.goto"), or renamed a file we show
  // (shared "viewer.rename").
  takeRequests(cx) {
    const g = shared("viewer.goto");
    if (g && g.n !== this.gotoSeen) {
      this.gotoSeen = g.n;
      if (g.path === this.path && (g.on ?? null) === this.on && this.impl?.goto && !this.props.view) this.impl.goto(g.line, g.col ?? 1, g.len ?? 0);
    }
    const m = shared("viewer.mode");
    if (m && m.n !== this.modeSeen) {
      this.modeSeen = m.n;
      if (m.path === this.path && (m.on ?? null) === this.on && !this.props.view && this.impl?.git?.repo) this.impl.git.setMode(m.mode, cx);
    }
    const r = shared("viewer.rename");
    if (r && r.n !== this.renameSeen) {
      this.renameSeen = r.n;
      const from = r.from;
      if (this.path && (this.path === from || this.path.startsWith(from + "/"))) {
        const next = r.to + this.path.slice(from.length), tabs = shared("viewer.tabs") ?? {};
        const ids = Object.keys(tabs).filter(id => tabs[id].path === this.path);
        this.path = next;
        if (ids.length) setShared("viewer.tabs", { ...tabs, ...Object.fromEntries(ids.map(id => [id, { ...tabs[id], path: next }])) });
        for (const id of ids) if (!tabs[id].view) run("tab.rename", { id, name: baseName(next) });
        cx.notify();
      }
    }
  }

  render(cx) {
    const t = theme();
    if (this.build !== BUILD) this.revive(cx);
    if (this.pendingLoad) { this.pendingLoad = false; this.startLoad(cx); }
    this.nameOwnPane();
    this.takeRequests(cx);
    if (!this.path) return v_flex().size_full().bg(t.background).child(message(t, "No file", "Open a file from the Files panel."));
    const { left, right } = this.impl.status(t, cx);
    const local = !this.on && this.props.view !== "commit" && this.props.view !== "pr";
    const html = /\.x?html?$/i.test(this.path);
    return v_flex().id("viewer").track_focus(this.focus).size_full().min_h(0).overflow_hidden()
      .bg(t.background).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => this.impl.key?.(e, cx))
      .on_mouse_down("left", () => { if (!this.impl.focusTarget?.()) this.focus.focus(); })
      .child(div().id("viewer-body").relative().flex_1().min_h(0).overflow_hidden()
        .on_size_change((s, cx) => {
          const z = settings().zoom || 1;
          this.size = { width: s.width / z, height: s.height / z };
          cx.notify();
        })
        .child(this.impl.body(t, cx)))
      .child(h_flex().h(26).flex_none().pl(12).pr(6).gap(12).items_center().border_t(1).border_color(t.border)
        .text_size(11.5).text_color(t.dim).whitespace_nowrap()
        // When the bar is narrow the left side gives way; the right holds the mode switch and must stay whole.
        .child(h_flex().flex_shrink(1).min_w(0).gap(12).items_center().overflow_hidden().children(left))
        .child(div().flex_1())
        .child(h_flex().flex_none().gap(12).items_center().children(right))
        .when(local, el => el
          .child(iconButton(t, "reveal", "mods/viewer/reveal.svg", window()?.platform === "macos" ? "Reveal in Finder" : "Show in folder", () => revealPath(this.path).catch(() => {}), 20))
          .child(iconButton(t, "external", `mods/viewer/${html ? "globe" : "external"}.svg`, html ? "Open in browser" : "Open in default app", () => openPath(this.path).catch(() => {}), 20))));
  }
}
