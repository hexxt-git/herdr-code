import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, checking, keys, layout, machines, nextCommand, openOverlay, props, run, settings, spaces, theme, updates, window, shared } from "herdr";
import { Entrance, fadeIn, below, above, segmented } from "./motion.js";
import { SkyPainter } from "./skyview.js";
import { SkyLayer } from "./sky-layer.js";
import { AgentList, groupedBySpace, AGENTS_BUILD } from "./agents.js";
import { SidebarMenu, formatShortcut, icon } from "./menus.js";
import { SpaceList, repaintNewMarks, sharedMark } from "./spaces.js";
import { ServerList, ServerScan, SERVERS_BUILD } from "./servers.js";
import { Spinners, spinnersFor } from "./spinner.js";import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, sidebarMode, rememberWidth, toggleSidebar } from "./sidebar.js";

export default class SheetSide extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu) { this.menu = new SidebarMenu(options, cx); return; }
    this.part = options?.part ?? "spaces";
    const persist = !checking();
    if (this.part === "top" || this.part === "spaces") this.skyLayer = new SkyLayer();
    if (this.part === "top" && persist) {
      this.sky = new SkyPainter(cx);
      cx.spawn(async cx => {
        for (;;) {
          const command = await nextCommand();
          if (command === "sky-tour") this.sky.startTour(cx);
          else if (command === "sky-stop") this.sky.stop(cx);
          else if (command?.startsWith("sky-go-")) this.sky.goto(Number(command.slice(7)), cx);        }
      });
    }
    if (this.part === "spaces") {
      this.spaces = new SpaceList(cx, persist);
      this.scroll = ScrollHandle.new();
    } else if (this.part === "agents") {
      this.agents = new AgentList(cx, persist);
      this.agentsBuild = AGENTS_BUILD;
    } else if (this.part === "servers") {
      this.servers = new ServerList(cx);
      this.serversBuild = SERVERS_BUILD;
    } else if (this.part === "foot") {
      this.serverScan = new ServerScan(cx, "servers");
      this.serversBuild = SERVERS_BUILD;
    }
    if (this.part === "spaces" || this.part === "agents") this.spinners = new Spinners(cx);
  }

  button(t, id, glyph, label, action, color = t.dim) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7)
      .text_color(color).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(label)
      .on_mouse_down("left", this.press).on_click(action).child(icon(glyph, 15));
  }

  // Popups open from the control that was pressed: its bounds, kept from the press for the click.
  press = (e, cx) => {
    cx.stop_propagation();
    this.anchor = e.bounds;
  };

  search(t, mac, width) {
    const hint = formatShortcut(keys().find(k => k.section === "global" && k.action === "mod.open:hexxt-palette")?.keys, mac);
    return h_flex().id("sheet-search").h(28).flex_1().min_w(0).items_center().px(9).gap(8).rounded(7)
      .bg(t.hover).text_color(settings().dark ? "#ffffffb0" : t.muted).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("mod.open", { name: "hexxt-palette" }))
      .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child("Search or run"))
      .when(Boolean(hint) && width >= 210, el => el.child(div().flex_none().text_size(11).child(hint)));
  }

  top(t, narrow, mac, width) {
    const label = narrow ? "Expand sidebar" : sidebarMode() === "hide" ? "Hide sidebar" : "Fold sidebar";
    const toggle = this.button(t, "sheet-sidebar-toggle", "sidebar", label, toggleSidebar, settings().dark ? "#ffffffb0" : t.muted);
    const hasLights = mac && !window()?.fullscreen;
    if (narrow) {
      // The bottom expand button stays clear of the native title bar at any zoom.
      const rail = h_flex().size_full().justify_center();
      return hasLights && window()?.titlebar === "none" ? rail : rail.pt(11).items_center().child(toggle);
    }

    // The window buttons take this row's left side, so the search field sits under them.
    // pt(11): the row's middle meets the tab labels' (46 - 35/2), one line across the top.
    if (hasLights) return h_flex().size_full().pt(11).pr(8).items_center().justify_end().child(toggle);
    return h_flex().size_full().pt(11).pl(10).pr(8).gap(3).items_center().child(this.search(t, mac, width)).child(toggle);
  }

  // "Agents 12": the window has no status row to count them. Grouped by space, no
  // "Needs you" group says how many need you, so the heading does.
  agentsTitle(t) {
    const list = agents();
    const needs = groupedBySpace() ? list.filter(a => a.status === "blocked").length : 0;
    return h_flex().gap(6).items_center().child("Agents")
      .when(list.length > 0, el => el.child(div().text_color(t.dim).opacity(0.8).child(String(list.length))))
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
  }

  heading(t, title) {
    return h_flex().h(30).flex_none().px(8).items_center().justify_between()
      .text_size(11.5).font_medium().text_color(t.dim).child(title);
  }

  footer(t, narrow) {
    const machine = spaces().find(s => s.active)?.machine ?? null;
    const label = machine ?? "This computer";
    // Opens upward from the footer, as tall as its rows (the menu scrolls past nine).
    const rows = new Set([null, ...spaces().map(s => s.machine ?? null), ...machines().map(m => m.name ?? null)]).size + 2;
    const height = Math.min(310, rows * 31 + 12);
    const openMachines = () => openOverlay({ mod: "hexxt-sidebar", kind: "popup", frame: "none", width: 220, height,
      at: above(this.anchor, 220, height), props: { menu: "machines", from: "bottom" } });
    const { app, mode } = updates();
    const settings = this.button(t, "sheet-settings", "settings", "Settings", () => openOverlay({ mod: "hexxt-settings", kind: "dialog", frame: "none", width: 820, props: { frameless: true } }))
      .relative().when(Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading))), el => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.foreground)));
    if (narrow) return h_flex().size_full().items_center().justify_center()
      .child(this.button(t, "sheet-machines", machine ? "server" : "monitor", label, openMachines).w(22))
      .child(settings.w(22));

    // A hairline like the one over Agents: a long list ends here instead of running into the footer.
    return h_flex().size_full().px(8).items_center().justify_between().border_t(1).border_color(t.border)
      .child(h_flex().id("sheet-machines").h(28).min_w(0).px(8).gap(9).items_center().rounded(7)
        .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_mouse_down("left", this.press).on_click(openMachines)
        .child(icon(machine ? "server" : "monitor", 15))
        .child(div().min_w(0).truncate().child(label)).child(icon("chevron-down", 13)))
      .child(settings);
  }

  revealSpace() {
    if (this.spaces.activeAt >= 0) this.scroll.scroll_to_item(this.spaces.activeAt);
  }

  cancelSpaceDrag(cx) {
    if (this.spaces.pressed === null) return;
    this.spaces.pressed = this.spaces.over = null;
    cx.notify();
  }

  spaceList(t, narrow, mac, width) {
    const searchRow = mac && !narrow && !window()?.fullscreen;
    const allSpaces = spaces();
    const spaceRows = this.spaces.rows(t, narrow, allSpaces);
    const active = allSpaces.find(s => s.active)?.id;
    if (active !== this.revealed || this.spaces.activeAt !== this.revealedAt || this.narrow !== narrow) {
      this.revealed = active;
      this.revealedAt = this.spaces.activeAt;
      this.narrow = narrow;
      this.revealSpace();
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
      })
      .when(searchRow, el => el.child(h_flex().flex_none().px(8).child(this.search(t, mac, width))))
      .child(this.heading(t, narrow ? "" : "Spaces").mt(1).mx(narrow ? 0 : 8)
        .when(narrow, el => el.justify_center().px(0))
        .child(this.button(t, "sheet-new-space", "plus", "New space", () => run("space.new"))))
      .child(v_flex().id("sheet-spaces").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .on_size_change((_size, cx) => {
          if (this.spaces.activeAt < 0) return;
          this.revealSpace();
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
        .children(spaceRows));
  }

  // Agents | Graveyard, once anything has ended; the count of agents needing you stays beside it.
  agentsTabs(t, view) {
    const list = agents();
    const needs = groupedBySpace() ? list.filter(a => a.status === "blocked").length : 0;
    return h_flex().gap(8).items_center()
      .child(segmented(this, t, {
        id: "agents-view",
        items: [{ key: "agents", label: "Agents", count: list.length }, { key: "graveyard", label: "Graveyard", count: this.agents.graveyard.graves.length }],
        current: view,
        onSelect: (next, cx) => { this.agentView = next; localStorage.setItem("agents.view", next); cx.notify(); },
      }))
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
  }

  agentList(t, narrow) {
    const grouped = groupedBySpace();
    const sort = this.button(t, "sheet-agent-sort", grouped ? "layers" : "clock",
      `Sort agents: ${grouped ? "Grouped by space" : "Priority"}`,
      () => openOverlay({ mod: "hexxt-sidebar", kind: "popup", frame: "none", width: 210, height: 84, at: below(this.anchor, 210, "end"), props: { menu: "sort" } }));
    const graves = this.agents.graveyard.graves.length > 0;
    this.agentView ??= localStorage.getItem("agents.view") === "graveyard" ? "graveyard" : "agents";
    const view = graves && !narrow ? this.agentView : "agents";
    if (view === "graveyard") this.agents.graveyard.watch(agents(), null);
    const heading = graves
      ? h_flex().h(32).flex_none().mx(8).mt(5).pr(8).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .child(this.agentsTabs(t, view)).when(view === "agents", el => el.child(sort))
      : this.heading(t, this.agentsTitle(t)).mx(8).mt(6).child(sort);
    return v_flex().size_full().min_h(0).text_size(13)
      .when(!narrow, el => el.child(heading))
      .when(!narrow && view === "agents" && agents().length === 0, el => el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child("Agents show up here once they report their status.")))
      .child(v_flex().id(`sheet-${view}`).flex_1().min_h(0).px(narrow ? 0 : 8).when(narrow, el => el.pt(8).gap(2))
        .overflow_y_scrollbar().mode("hover")
        .children(view === "graveyard" ? this.agents.graveyard.rows(t) : this.agents.rows(t, narrow, sharedMark)))
      .when(narrow, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("sheet-agents-expand").text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Expand sidebar")
          .accessibility_label("Expand sidebar").on_click(toggleSidebar).child(svg("mods/hexxt-sidebar/chevrons-right.svg").size(14)))));
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.menu.render(t);
    if (this.agents && this.agentsBuild !== AGENTS_BUILD) {
      this.agents = new AgentList(cx, !checking());
      this.agentsBuild = AGENTS_BUILD;
    }
    if ((this.part === "servers" || this.part === "foot") && this.serversBuild !== SERVERS_BUILD) {
      this.serversBuild = SERVERS_BUILD;
      if (this.part === "servers") this.servers = new ServerList(cx);
      else this.serverScan = new ServerScan(cx, "servers");
    }
    spinnersFor(this.spinners ?? null);
    if (!checking()) repaintNewMarks(cx);
    // The tab row publishes the sidebar's size (hexxt-tabs); reading layout() would redraw the sidebar on
    // every frame of a drag or fold anywhere in the window.
    const geometry = shared("layout.facts");
    const root = geometry ? null : layout();
    const node = geometry ? { size: { px: geometry.sidebar.px ?? undefined }, hidden: geometry.sidebar.hidden } : findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);
    if (this.part === "top" && root) rememberWidth(root, node);
    const topPx = geometry ? geometry.top : findNode(root, "sidebar-top")?.size?.px;
    const mac = window()?.platform === "macos";
    // Over the sky the theme's greys are too faint: everything drawn on it uses lighter ones.
    const onSky = settings().dark ? { ...t, dim: "#ffffffa0", muted: "#ffffffcc", tile: "#171717", tileBorder: "#2a2a2a" } : t;
    // The sidebar's width snaps between rail and full; what it shows fades in after.
    this.fold ??= new Entrance();
    this.fold.watch(`${narrow}|${Boolean(node?.hidden)}`, cx);
    const fold = el => fadeIn(div().id(`side-fold-${this.part}`).size_full().child(el), this.fold);
    switch (this.part) {
      case "top": return this.withSky(cx, width, 0, fold(this.top(onSky, narrow, mac, width)));
      case "foot": return fold(this.footer(t, narrow));
      case "agents": return this.agents ? fold(this.agentList(t, narrow)) : div().size_full();
      case "servers": return fold(this.servers?.rows(t, narrow) ?? div().size_full());
      default: return this.withSky(cx, width, topPx ?? 46,
        this.spaces ? fold(this.spaceList(onSky, narrow, mac, width)) : div().size_full());
    }
  }

  // The sky sits behind the content; `offset`: how far below the sidebar's top this block starts.
  withSky(cx, width, offset, content) {
    this.sky?.setWidth(width, cx);
    const sky = this.skyLayer?.render(cx, 0, offset);
    if (!sky) return content;
    return div().size_full().relative().overflow_hidden().child(sky).child(content);
  }
}
