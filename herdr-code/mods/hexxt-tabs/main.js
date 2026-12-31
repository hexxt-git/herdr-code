import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, checking, run, nextCommand, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, layoutOptions, settings } from "herdr";
import { SkyLayer } from "./sky-layer.js";
import { Spinners, spinnersFor, spinner } from "./spinner.js";import { Entrance, popIn, below } from "./motion.js";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";


// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

// Source Control is a mode of the Files panel.
const PANELS = ["files", "accounts", "meals", "tailscale"];
const PANEL_NAMES = { files: "File system", accounts: "Accounts", meals: "Nutrition", tailscale: "Tailscale" };
const PANEL_ICONS = { files: "mods/files/file.svg", accounts: "mods/accounts/accounts.svg", meals: "mods/meals/meals.svg", tailscale: "mods/tailscale/tailscale.svg" };
// A folded panel (shared "panels.collapsed", set by the panel's title) keeps only its title line: the
// panels' grip.js COLLAPSED_HEIGHT. PANEL_MIN is the layout's min height for an open panel.
const COLLAPSED_HEIGHT = 34, PANEL_MIN = 120;
const FOLD_MS = 220, FRAME_MS = 8;
const collapsedPanels = () => shared("panels.collapsed") ?? [];
const shownPanels = () => shared("panels.shown") ?? [];
const enabledPanels = () => [...(shared("workspace.panels") ?? ["files"]).filter(id => PANELS.includes(id)), "accounts", "meals", "tailscale"];
// Folds a side panel to its title line, or opens it again. The last open one stays open.
function foldPanel(id) {
  const folded = collapsedPanels();
  if (folded.includes(id)) setShared("panels.collapsed", folded.filter(x => x !== id));
  else if (shownPanels().some(x => x !== id && !folded.includes(x))) setShared("panels.collapsed", [...folded, id]);
}

// Herdr's own rename prompt doesn't match the rest: ask in hexxt-prompt, which runs tab.rename with the name.
function renameTab(tab) {
  openOverlay({ mod: "hexxt-prompt", kind: "dialog", frame: "none", width: 380, height: 150,
    props: { title: "Rename tab", value: tab.name ?? "", command: { name: "tab.rename", args: { id: tab.id } } } });
}

// The panels turned on, in stack order (top first).
function readOpen() {
  try {
    const open = JSON.parse(localStorage.getItem("panels.open") ?? "[]");
    if (Array.isArray(open)) return [...new Set(open.filter((id) => PANELS.includes(id)))];
  } catch {}
  return [];
}

export default class Tabs extends View {
  init(_props, cx) {
    // The panel strip keeps the layout (keep()); commands belong to the tab row's copy.
    if (props()?.strip) {
      this.open = readOpen();
      this.swapSeen = shared("panel.swap")?.n ?? 0;
      this.sent = {};
      return;
    }
    this.skyLayer = new SkyLayer();
    if (!props()?.hidden) this.spinners = new Spinners(cx);
    this.open = readOpen();
    this.swapSeen = shared("panel.swap")?.n ?? 0;
    this.sent = {};
    // Opened as the popup listing tabs scrolled out of view.
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new(), entrance: new Entrance(cx) };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    // "hexxt-tabs.close" (⌘W, the tab menu's Close): closes the tab in shared "tab.close-request",
    // else the shown one, asking first as the tab's own close button does.
    // "hexxt-tabs.sidebar" (⌘B): the sidebar button's fold or hide.
    if (!checking()) cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "sidebar") { toggleSidebar(); cx.notify(); continue; }
        // ⌘⇧E, ⌘⇧F, ⌃⇧G: the Files panel in that mode, opened if it's off.
        if (c === "explorer" || c === "search" || c === "scm" || c === "prs") {
          if (!this.open.includes("files")) this.toggle("files");
          if (collapsedPanels().includes("files")) setShared("panels.collapsed", collapsedPanels().filter(id => id !== "files"));
          setShared("files.show", { mode: { explorer: "files", scm: "changes", search: "search", prs: "prs" }[c], n: Date.now() });
          cx.notify();
          continue;
        }
        // F2, the tab's double click and its menu: rename the shown tab (or tab.rename-request's) in hexxt-prompt.
        if (c === "rename") {
          const id = shared("tab.rename-request") ?? spaces().find(s => s.active)?.tabs.find(tab => tab.active)?.id;
          setShared("tab.rename-request", null);
          const tab = spaces().flatMap(s => s.tabs).find(tab => tab.id === id);
          if (tab) renameTab(tab);
          continue;
        }
        // From the palette: show or hide a side panel.
        if (c.startsWith("panel-") && PANELS.includes(c.slice(6))) {
          if (findNode(layout(), "panel-tabs")) foldPanel(c.slice(6));
          else this.toggle(c.slice(6));
          cx.notify();
          continue;
        }
        if (c === "rename-space") {
          const space = spaces().find(s => s.active);
          if (space) openOverlay({ mod: "hexxt-prompt", kind: "dialog", frame: "none", width: 380, height: 150,
            props: { title: "Rename space", value: space.name ?? "", command: { name: "space.rename", args: { id: space.id } } } });
          continue;
        }
        // The sidebar's, the menus' and the palette's Close space: the space in shared "space.close-request".
        if (c === "close-space") {
          const id = shared("space.close-request") ?? spaces().find(s => s.active)?.id;
          setShared("space.close-request", null);
          const space = spaces().find(s => s.id === id);
          if (space) this.closeSpace(space);
          continue;
        }
        if (c !== "close") continue;
        const id = shared("tab.close-request") ?? spaces().find(s => s.active)?.tabs.find(tab => tab.active)?.id;
        setShared("tab.close-request", null);
        const tab = spaces().flatMap(s => s.tabs).find(tab => tab.id === id);
        if (tab) this.closeTab(tab);
        cx.notify();
      }
    });
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
  }

  // The scroll position only settles after layout: look once things have moved.
  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, cx => {
      this.measuring = null;
      // Size observers schedule a fresh measurement when the strip gets space.
      const next = this.hidden(), key = e => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  // Tabs at least partly scrolled out of view on each side, nearest first.
  hidden() {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  saveOpen() {
    if (!checking()) localStorage.setItem("panels.open", JSON.stringify(this.open));
  }

  // A panel turned on joins the bottom of the stack.
  toggle(id) {
    const at = this.open.indexOf(id);
    if (at >= 0) this.open.splice(at, 1);
    else this.open.push(id);
    this.saveOpen();
  }

  // The panel grips ask for two panels to trade places (shared "panel.swap").
  takeSwap() {
    const req = shared("panel.swap");
    if (!req || req.n === this.swapSeen) return;
    this.swapSeen = req.n;
    const a = this.open.indexOf(req.a), b = this.open.indexOf(req.b);
    if (a < 0 || b < 0) return;
    [this.open[a], this.open[b]] = [this.open[b], this.open[a]];
    this.saveOpen();
  }

  // Makes the side column show exactly `visible`, top to bottom: the column's children are put in that order
  // (opened panels first), then each panel is shown or hidden to match. A command is not repeated while it is
  // still landing, and a mismatch that is left is looked at again shortly, so a quick toggle never sticks.
  applyPanels(root, visible, cx) {
    if (this.folding) return;
    const now = Date.now();
    const landing = (key, value) => {
      const last = this.sent[key];
      return last !== undefined && last.value === value && now - last.at < 400;
    };
    const send = (key, value) => {
      this.sent[key] = { value, at: now };
    };
    let again = false;
    const column = findNode(root, "panel");
    const have = (column?.children ?? []).map((c) => c.id);
    const want = [...visible, ...PANELS.filter((id) => !visible.includes(id))].map((id) => `p-${id}`);
    const sameSet = have.length === want.length && want.every((id) => have.includes(id));
    const key = want.join();
    if (sameSet && want.some((id, i) => id !== have[i])) {
      again = true;
      if (!landing("order", key)) {
        send("order", key);
        const tree = JSON.parse(JSON.stringify(root));
        const col = findNode(tree, "panel");
        // Sizes belong to the slots, not the panels: a panel takes the size of the place it moves into.
        // A folded panel keeps its title-line size, and open panels share the open slots' sizes.
        const folded = (c) => collapsedPanels().includes(c.id.slice(2));
        const sizes = col.children.filter((c) => !folded(c)).map((c) => c.size);
        col.children = want.map((id) => col.children.find((c) => c.id === id));
        let slot = 0;
        col.children.forEach((c) => {
          if (folded(c)) return;
          const size = sizes[slot++];
          if (size === undefined) delete c.size;
          else c.size = size;
        });
        run("layout.set", { layout: tree });
      }
    } else {
      const set = (id, shown) => {
        const node = findNode(root, id);
        if (!node || Boolean(node.hidden) !== shown) return;
        again = true;
        if (landing(id, shown)) return;
        send(id, shown);
        run(shown ? "layout.show" : "layout.hide", { id });
      };
      for (const id of PANELS) set(`p-${id}`, visible.includes(id));
      set(findNode(root, "panel-side") ? "panel-side" : "panel", visible.length > 0);
      if (!again) again = this.applyCollapsed(root, landing, send, cx);
    }
    if (again) cx.timer.after(250, (cx) => cx.notify());
  }

  // Folds each panel block in shared "panels.collapsed" to its title line. Its weight goes to the open panels
  // above it (below, if none are above), split by their weights; reopening takes exactly that back. The record,
  // localStorage "panels.folds", is { id: { weight, gifts: { recipient: amount } } }.
  applyCollapsed(root, landing, send, cx) {
    const folded = collapsedPanels();
    const tree = JSON.parse(JSON.stringify(root));
    const column = findNode(tree, "panel")?.children ?? [];
    const node = (id) => column.find((c) => c.id === `p-${id}`);
    const isFolded = (n) => n.size?.px === COLLAPSED_HEIGHT && n.min === COLLAPSED_HEIGHT;
    let folds = {};
    try { folds = JSON.parse(localStorage.getItem("panels.folds") ?? "{}") ?? {}; } catch {}
    let changed = false;
    for (const id of PANELS) {
      const n = node(id);
      if (!n || folded.includes(id) || (n.size?.px === undefined && n.min === PANEL_MIN)) continue;
      const fold = folds[id] ?? { weight: 1, gifts: {} };
      for (const [other, amount] of Object.entries(fold.gifts ?? {})) {
        const o = node(other);
        if (o?.size?.weight !== undefined) o.size.weight = Math.max(0.05, o.size.weight - amount);
        else if (folds[other]) folds[other].weight = Math.max(0.05, folds[other].weight - amount);
      }
      n.size = { weight: fold.weight };
      n.min = PANEL_MIN;
      delete folds[id];
      changed = true;
    }
    for (const id of PANELS) {
      const n = node(id);
      if (!n || !folded.includes(id) || isFolded(n)) continue;
      const weight = n.size?.weight ?? 1, at = column.indexOf(n);
      const open = (c) => !c.hidden && c.size?.weight !== undefined && !isFolded(c) && !folded.includes(c.id.slice(2));
      let takers = column.slice(0, at).filter(open);
      if (!takers.length) takers = column.slice(at + 1).filter(open);
      const total = takers.reduce((sum, c) => sum + c.size.weight, 0);
      // The title line's fixed height comes out of every weighted panel; giving that much less keeps the
      // panels that get nothing at their pixel height. Needs the heights the panels report (grip.js).
      const heights = shared("panels.heights") ?? {};
      const weighted = column.filter((c) => c === n || open(c));
      const space = weighted.reduce((sum, c) => sum + (heights[c.id.slice(2)] ?? NaN), 0);
      const all = weighted.reduce((sum, c) => sum + c.size.weight, 0);
      const share = space > COLLAPSED_HEIGHT ? Math.max(0, weight - COLLAPSED_HEIGHT * all / space) : weight;
      const gifts = {};
      for (const c of takers) {
        const amount = share * c.size.weight / total;
        c.size.weight += amount;
        gifts[c.id.slice(2)] = amount;
      }
      folds[id] = { weight, gifts };
      n.size = { px: COLLAPSED_HEIGHT };
      n.min = COLLAPSED_HEIGHT;
      changed = true;
    }
    if (!changed) return false;
    const key = folded.join();
    if (landing("collapse", key)) return true;
    send("collapse", key);
    if (!checking()) localStorage.setItem("panels.folds", JSON.stringify(folds));
    this.slide(root, tree, cx);
    return true;
  }

  // Moves the side panels from their heights now to `tree`'s over FOLD_MS. The layout has no animation of
  // its own, so each frame sets the column's heights in px (the bottom panel takes what rounding leaves);
  // the last sets `tree` itself. Times come from the clock: a late frame jumps ahead, never slows it.
  slide(root, tree, cx) {
    const heights = shared("panels.heights") ?? {};
    const shown = (findNode(tree, "panel")?.children ?? []).filter(c => !c.hidden);
    const from = Object.fromEntries(shown.map(c => [c.id, heights[c.id.slice(2)]]));
    const total = shown.reduce((sum, c) => sum + from[c.id], 0);
    const fixed = shown.filter(c => c.size?.px !== undefined).reduce((sum, c) => sum + c.size.px, 0);
    const weights = shown.filter(c => c.size?.px === undefined).reduce((sum, c) => sum + (c.size?.weight ?? 1), 0);
    const to = Object.fromEntries(shown.map(c => [c.id, c.size?.px ?? (total - fixed) * (c.size?.weight ?? 1) / weights]));
    if (checking() || shown.length < 2 || !Number.isFinite(total) || !(weights > 0)) {
      run("layout.set", { layout: tree });
      return;
    }
    const start = Date.now(), last = shown[shown.length - 1];
    const moving = shown.filter(c => c !== last && Math.abs(to[c.id] - from[c.id]) >= 1);
    this.folding = true;
    const loose = JSON.parse(JSON.stringify(tree));
    for (const c of findNode(loose, "panel").children) {
      if (c.hidden) continue;
      c.min = COLLAPSED_HEIGHT;
      c.size = c.id === last.id ? { weight: 1 } : { px: from[c.id] };
    }
    run("layout.set", { layout: loose });
    // Owned by no view: it must run to its end, which clears `folding`, even if this copy reloads meanwhile.
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          await cx.sleep(FRAME_MS);
          const p = Math.min(1, (Date.now() - start) / FOLD_MS);
          if (p >= 1) break;
          const e = 1 - (1 - p) ** 3;
          for (const c of moving) run("layout.resize", { id: c.id, px: Math.round((from[c.id] + (to[c.id] - from[c.id]) * e) * 2) / 2 });
        }
        run("layout.set", { layout: tree });
        await cx.sleep(60);
      } finally {
        this.folding = false;
        cx.notify();
      }
    }, { owner: null });
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The tabs over the side panels (layout block "panel-tabs"), in the stack's order: a click folds that
  // panel to its title line or opens it again. The last open panel can't be folded.
  renderStrip(t) {
    const folded = collapsedPanels();
    const ids = shownPanels();
    // Icons alone once a name wouldn't fit its slot.
    const named = (this.stripWidth ?? Infinity) / Math.max(1, ids.length) >= 100;
    return h_flex().id("panel-strip").relative().size_full().gap(8)
      .on_size_change((size, cx) => {
        const width = Math.round(size.width / settings().zoom);
        if (width !== this.stripWidth) { this.stripWidth = width; cx.notify(); }
      })
      .children(ids.map(id => {
      const open = !folded.includes(id), name = PANEL_NAMES[id] ?? id;
      return h_flex().id(`strip-${id}`).flex_1().min_w(0).h_full().px(8).gap(6).items_center().justify_center().rounded(7)
        .bg(t.background).text_size(12.5).text_color(open ? t.foreground : t.dim)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(open ? `Collapse ${name}` : `Expand ${name}`)
        .on_click((_e, cx) => { foldPanel(id); cx.notify(); })
        .when(Boolean(PANEL_ICONS[id]), el => el.child(svg(PANEL_ICONS[id]).size(14).flex_none()))
        .when(named, el => el.child(div().min_w(0).truncate().child(name)))
        .when(!named, el => el.tooltip(name));
    }));
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const tabs = (spaces().find(s => s.active)?.tabs ?? []).filter(tab => this.menu.ids.includes(tab.id));
    const pick = tab => { close(); run("tab.select", { id: tab.id }); };
    // Near-black panel with hairlines in dark appearances; light ones take the theme's own colours.
    const l = settings().dark
      ? { panel: "#050505", line: "#ffffff12", selected: "#ffffff12", hover: "#ffffff0f", text: "#e5e5e5" }
      : { panel: t.popover, line: t.border, selected: t.selected, hover: t.hover, text: t.foreground };
    return popIn(v_flex(), this.menu.entrance).id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(5).rounded(14).bg(l.panel).border_1().border_color(l.line).shadow_lg().text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(9).gap(10).rounded(9).items_center().flex_none()
          .text_color(l.text).when(i === this.menu.at, el => el.bg(l.selected)).hover(s => s.bg(l.hover)).cursor_pointer()
          .accessibility_label(`${label(tab, lead)}${tab.status === "blocked" ? ", needs you" : tab.status === "working" ? ", working" : ""}`)
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
          .when(tab.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])));
      }));
  }

  // Herdr puts a new tab after the selected one; move any tab we haven't seen before to the end of its space.
  // A move asked for right after the tab appears can be dropped (its space's layout is still being written),
  // so a new tab counts as placed only once it is seen last; it is asked again for a few seconds.
  sendNewTabsLast(cx) {
    const first = !this.seenTabs;
    this.seenTabs ??= new Set();
    this.placing ??= new Map();
    const now = Date.now();
    for (const s of spaces()) {
      s.tabs.forEach((tab, i) => {
        if (this.seenTabs.has(tab.id)) return;
        const last = i === s.tabs.length - 1;
        const since = this.placing.get(tab.id);
        if (first || last || (since !== undefined && now - since > 3000)) {
          this.seenTabs.add(tab.id);
          this.placing.delete(tab.id);
          return;
        }
        if (since === undefined) this.placing.set(tab.id, now);
        run("tab.move", { id: tab.id, index: s.tabs.length });
      });
    }
    if (this.placing.size && !this.placingCheck) {
      this.placingCheck = true;
      cx.timer.after(300, cx => { this.placingCheck = false; cx.notify(); });
    }
  }

  closeTab(c) {
    const file = (shared("viewer.tabs") ?? {})[c.id];
    if (file && (shared("viewer.dirty") ?? {})[file.path]) {
      return openOverlay({ mod: "hexxt-confirm", kind: "dialog", frame: "none", width: 420, height: 150, props: {
        title: "Discard unsaved changes?",
        program: { icon: "mods/hexxt-files/i/undo-2.svg", tint: true },
        detail: `${file.path.split("/").pop()} has edits that aren't saved. Closing the tab loses them.`,
        command: { name: "tab.close", args: { id: c.id, confirmed: true } },
      } });
    }
    const space = spaces().find(s => s.tabs.some(tab => tab.id === c.id));
    if (space?.tabs.length === 1) return this.closeSpace(space);
    if (file) return run("tab.close", { id: c.id, confirmed: true });
    const running = panes().filter(p => p.tab === c.id && p.program && !p.program.shell);
    if (!running.length) return run("tab.close", { id: c.id });
    const names = [...new Set(running.map(p => p.program.name))].join(", ");
    openOverlay({ mod: "hexxt-confirm", kind: "dialog", frame: "none", width: 420, height: 150, props: {
      title: "Close tab?",
      program: running[0].program,
      detail: `${names} ${running.length === 1 ? "is" : "are"} still running in this tab and will be stopped.`,
      command: { name: "tab.close", args: { id: c.id, confirmed: true } },
    } });
  }

  // Herdr's own ask (space.close or a last tab.close without confirmed) is the shipped confirm card, so
  // every close of a space asks here and runs confirmed.
  closeSpace(s) {
    const ids = new Set(s.tabs.map(tab => tab.id));
    const inSpace = panes().filter(p => ids.has(p.tab));
    const running = inSpace.filter(p => p.program && !p.program.shell);
    const logo = shared("space.logos")?.[s.id];
    // No logo: the sidebar's letter tile (same strong colours as hexxt-sidebar/spaces.js STRONG), or its colour dot.
    const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
    const color = shared("space.colors")?.[s.id] ?? "ansi6";
    const custom = /^#[0-9a-f]{6}$/i.test(color) ? color : null;
    const letters = layoutOptions().space_marks === "letter";
    const mark = { letter: letters ? ([...s.name][0]?.toUpperCase() ?? "?") : null,
      fill: (letters && STRONG[color]) || custom || theme()[color] || theme().ansi6 };
    const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const names = [...new Set(running.map(p => p.program.name))].join(", ");
    const detail = `${s.name}: ${count(s.tabs.length, "tab")}, ${count(inSpace.filter(p => p.terminal).length, "terminal")}.`
      + (running.length ? ` ${names} ${running.length === 1 ? "is" : "are"} still running and will be stopped.` : "");
    // The card has a fixed height: about 48 characters fit on a detail line, and each extra line needs 18px.
    const lines = Math.max(1, Math.ceil(detail.length / 48));
    openOverlay({ mod: "hexxt-confirm", kind: "dialog", frame: "none", width: 420, height: 132 + 18 * lines, props: {
      title: "Close space?",
      program: logo ? { icon: logo } : mark,
      detail,
      command: { name: "space.close", args: { id: s.id, confirmed: true } },
    } });
  }

  // The layout's upkeep, done by one copy: the strip when the layout has one (its renders are cheap, and
  // layout() redraws whoever reads it on every frame of a fold or a divider drag), else the tab row.
  // Publishes what the tab row and the sidebar need as shared "layout.facts", and returns it.
  keep(root, cx) {
    const sidebar = findNode(root, SIDEBAR.id);
    const facts = {
      layout: shared("layout") ?? null,
      strip: Boolean(findNode(root, "panel-tabs")),
      sidebar: { px: sidebar?.size?.px ?? null, hidden: Boolean(sidebar?.hidden) },
      top: findNode(root, "sidebar-top")?.size?.px ?? null,
      lights: root?.traffic_lights ?? null,
    };
    if (!checking() && JSON.stringify(shared("layout.facts")) !== JSON.stringify(facts)) setShared("layout.facts", facts);
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    const enabled = enabledPanels();
    this.takeSwap();
    // With the strip, panels are never closed, only folded: every enabled one is in the stack.
    if (facts.strip && enabled.some(id => !this.open.includes(id))) {
      this.open = [...this.open, ...enabled.filter(id => !this.open.includes(id))];
      this.saveOpen();
    }
    const visible = this.open.filter((id) => enabled.includes(id));
    // The panels read which of them are shown from here rather than from layout().
    if (!checking() && (shared("panels.shown") ?? []).join() !== visible.join()) setShared("panels.shown", visible);
    this.applyPanels(root, visible, cx);
    return facts;
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    if (props()?.strip) {
      this.keep(layout(), cx);
      return this.renderStrip(t);
    }
    spinnersFor(this.spinners ?? null);
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    this.sendNewTabsLast(cx);
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const w = window();
    const kept = shared("layout.facts");
    const facts = kept?.strip && kept.layout === shared("layout") ? kept : this.keep(layout(), cx);
    const sidebar = { hidden: facts.sidebar.hidden, size: { px: facts.sidebar.px ?? undefined } };
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && facts.lights
      ? Math.max(0, (facts.lights[0] + 64) / settings().zoom - (sidebar.hidden ? 0 : sidebar.size.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = enabledPanels();
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    // Beside the sidebar the first tab sits flush with the sheet's left edge: its rounded corner is the
    // sheet's corner, with no step where the sky shows around it.
    const left = sidebar?.hidden ? Math.max(compact ? 4 : 11, lightsPadding) : lightsPadding;
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("accounts") ? 92 : 0) + (enabled.includes("meals") ? 90 : 0) + (enabled.includes("tailscale") ? 90 : 0) + 12;
    const iconWidths = enabled.filter(panel => PANELS.includes(panel)).length * 44;
    // With the panel column open its own strip holds the panel buttons (renderStrip).
    const strip = facts.strip;
    const panelLabels = !strip && tabRoom >= 110 + panelWidths;
    const panelIcons = !strip && (panelLabels || tabRoom >= 110 + iconWidths);
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    // Popups open from the control that was pressed: its bounds, kept from the press for the click.
    const press = (e, cx) => { cx.stop_propagation(); this.anchor = e.bounds; };
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", press).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/hexxt-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    // Tabs the Files panel opened (mods/viewer): file icon, italic while temporary, a dot while unsaved.
    const files = shared("viewer.tabs") ?? {}, unsaved = shared("viewer.dirty") ?? {};
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const file = files[c.id], dirty = Boolean(file && !file.view && unsaved[file.path]);
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const flush = i === 0 && left === 0;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background)
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        // Solid, so the sky behind the bar doesn't show through.
        .when(!c.active, el => el.bg(t.chrome).hover(s => s.bg(mix(t.chrome, t.foreground, 0.06))))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressed = c.id;
          if (e.click_count !== 2) return;
          if (file?.preview) setShared("viewer.tabs", { ...files, [c.id]: { ...file, preview: false } });
          else renameTab(c);
        })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from && from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "hexxt-menu", kind: "popup", frame: "none", width: 200, props: { tab: "tab", frameless: true, target: { id: c.id, space: space.id } } }); })
        .when(Boolean(file?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6).child(image(file.icon).size(14))))
        .when(!file && Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(320).truncate().when(Boolean(file?.preview), el => el.italic()).child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.muted)))
        .on_hover((hovered, cx) => {
          if (hovered) this.hoverTab = c.id;
          else if (this.hoverTab === c.id) this.hoverTab = null;
          cx.notify();
        })
        .when(!squeeze, el => el.child(div().id(`close-${c.id}`).size(12).flex_none().flex().items_center().justify_center()
          .text_color(c.active ? closeInk ?? t.dim : t.dim).hover(s => s.text_color(ink))
          .accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); this.closeTab(c); })
          .child(this.hoverTab !== c.id && dirty ? div().size(7).rounded(4).bg(ink)
            : this.hoverTab !== c.id && c.status === "working" ? spinner(t)
            : this.hoverTab !== c.id && (c.status === "blocked" || c.status === "done") ? div().size(6).rounded(3).bg(t[c.status])
            : svg("mods/pane/close.svg").size(12))));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(!compact, el => el.pr(4).pl(flush ? 0 : 4))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .child(tab)
        .when(c.active && !compact && !flush, el => el.child(foot("left").left(-5)))
        .when(c.active && !compact, el => el.child(foot("right").right(-5)));
    };
    this.shown = shown;
    const ids = new Set(shown.map(tab => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id)), hiddenRight = this.edges.right.filter(id => ids.has(id));
    // How many tabs are off that side; a click lists them.
    const more = (side, hidden) => div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center().when(side === "left", el => el.mr(4)).when(side === "right", el => el.ml(4).mr(6))
      .child(h_flex().id(`more-${side}`).h(26).px(6).items_center().rounded(7).text_size(11.5)
        .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", press).on_click(() => openOverlay({ mod: "hexxt-tabs", kind: "popup", frame: "none", width: 220,
          height: Math.min(310, hidden.length * 31 + 10), at: below(this.anchor, 220, side === "right" ? "end" : "start"), props: { hidden } }))
        .gap(3)
        .when(side === "left", el => el.child(svg("mods/workspace-chrome/chevron-left.svg").size(11)))
        .child(String(hidden.length))
        .when(side === "right", el => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(11))));
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = side => div().absolute().top(0).h_full().w(36).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());
    const visible = this.open.filter((id) => enabled.includes(id));
    const panelButton = (id, label, icon) => {
      const on = visible.includes(id);
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).text_color(on ? t.foreground : t.dim)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { this.toggle(id); cx.notify(); })
        .child(panelLabels ? label : svg(icon).size(14));
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    // The sidebar's sky runs on behind the tabs; with the sidebar hidden there is no sky to continue.
    const sky = sidebar?.hidden ? null : this.skyLayer.render(cx, sidebar?.size?.px ?? 0, 0);
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .when(Boolean(sky), el => el.child(sky))
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.measure(cx); })
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0, el => el.child(fade("left")))
        .when(hiddenRight.length > 0, el => el.child(fade("right"))))
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => run("tab.new"))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center().gap(2)
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "File system","mods/files/file.svg")))
        .when(panelIcons && enabled.includes("accounts"), el => el.child(panelButton("accounts", "Accounts", "mods/accounts/accounts.svg")))
        .when(panelIcons && enabled.includes("meals"), el => el.child(panelButton("meals", "Nutrition", "mods/meals/meals.svg")))
        .when(panelIcons && enabled.includes("tailscale"), el => el.child(panelButton("tailscale", "Tailscale", "mods/tailscale/tailscale.svg")))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
