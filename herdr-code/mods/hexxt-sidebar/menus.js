import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { closeOverlay, exec, keys, machines, openOverlay, panes, props, run, setShared, shared, spaces, window, settings } from "herdr";
import { coreMachines, DEFAULT_COLOR, PALETTE, markFill, place } from "./spaces.js";
import { Entrance, popIn } from "./motion.js";

// Near-black panel with hairlines in dark appearances; light ones take the theme's own colours.
const look = t => settings().dark
  ? { panel: "#050505", line: "#ffffff12", divider: "#ffffff0d", selected: "#ffffff12", hover: "#ffffff0f", text: "#e5e5e5", icon: "#8b8b8b", hint: "#6b6b6b" }
  : { panel: t.popover, line: t.border, divider: t.border, selected: t.selected, hover: t.hover, text: t.foreground, icon: t.muted, hint: t.dim };
export function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export function icon(name, size) {
  return svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

export class SidebarMenu {
  constructor(options, cx) {
    this.options = options;
    this.at = 0;
    this.colors = false;
    this.entrance = new Entrance(cx);
    this.focus = cx.focus_handle();
    this.focus.focus();
    if (options.menu !== "space") {
      this.scroll = ScrollHandle.new();
      cx.spawn(async cx => {
        try { this.coreMachines = await coreMachines(); cx.notify(); } catch {}
      });
      return;
    }
    const space = spaces().find(s => s.id === options.space);
    const cwd = space && place(space, panes());
    if (!cwd) return;
    cx.spawn(async cx => {
      try {
        const on = space.machine;
        const [top, common] = await Promise.all([
          exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
          exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
        ]);
        if (top.code === 0 && common.code === 0) {
          this.git = common.stdout.replace(/\n$/, "") === `${top.stdout.replace(/\n$/, "")}/.git` ? "main" : "linked";
          cx.notify();
        }
      } catch {}
    });
  }

  machines() {
    const close = () => closeOverlay(props().overlay);
    const active = spaces().find(s => s.active)?.machine ?? null;
    const next = machinesFromSpaces();
    const names = new Set([...machines(), ...(this.coreMachines ?? [])].map(m => m.name).filter(Boolean));
    for (const remote of [...names].sort()) {
      if (!next.has(remote)) next.set(remote, null);
    }
    return [
      ...[...next].map(([name, space]) => ({
        label: name ?? "This computer", icon: name ? "server" : "monitor", checked: name === active,
        action: () => {
          close();
          if (space) run("space.select", { id: space.id });
          else run("space.new", { machine: name ?? "" });
        },
      })),
      { label: "Add machine", icon: "plus", action: () => { close(); openOverlay({ mod: "hexxt-machine-add", kind: "dialog", frame: "none", width: 560, props: { frameless: true } }); } },
      { label: "Manage machines", icon: "settings", action: () => { close(); openOverlay({ mod: "hexxt-settings", kind: "dialog", frame: "none", width: 820, props: { frameless: true, section: "machines" } }); } },
    ];
  }

  spaceItems() {
    const { space: id } = this.options;
    const command = (label, icon, name) => ({ label, icon, hint: formatShortcut(keys().find(b => b.section === "global"
      && (b.action === name || b.action === `${name}:${id}`))?.keys, window()?.platform === "macos"), action: () => {
      closeOverlay(props().overlay);
      // Rename asks in hexxt-prompt, the dark card, rather than Herdr's own prompt.
      if (name === "space.rename") openOverlay({ mod: "hexxt-prompt", kind: "dialog", frame: "none", width: 380, height: 150,
        props: { title: "Rename space", value: spaces().find(s => s.id === id)?.name ?? "", command: { name, args: { id } } } });
      // Close asks in hexxt-confirm (hexxt-tabs opens it), not Herdr's own confirm.
      else if (name === "space.close") { setShared("space.close-request", id); run("hexxt-tabs.close-space"); }
      else run(name, { id });
    } });
    const worktree = (label, action) => ({ label, icon: "git-branch", action: () => {
      closeOverlay(props().overlay);
      openOverlay({ mod: "hexxt-worktree", kind: "dialog", frame: "none",
        ...(action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
        props: { frameless: true, space: id, action } });
    } });
    return [
      command("Rename", "square-pen", "space.rename"),
      ...(this.git ? [worktree("New worktree", "new"), worktree("Open worktree", "open")] : []),
      ...(this.git === "linked" ? [worktree("Remove worktree", "remove")] : []),
      { label: "Color", icon: "circle-check", action: () => { this.colors = !this.colors; this.colorAt = -1; } },
      ...this.logoItems(id),
      { ...command("Close", "x", "space.close"), separated: true },
    ];
  }

  // Logo items write space-logos.json. The sidebar does the work (SpaceList.logoRequest):
  // this popup closes at once, which would cancel a file picker or a write started here.
  logoItems(id) {
    const space = spaces().find(s => s.id === id);
    if (!space || space.machine) return [];
    const ask = action => () => { setShared("space.logo-request", { space: id, action }); closeOverlay(props().overlay); };
    return [
      { label: "Choose logo…", icon: "folder", action: ask("pick") },
      { label: "Use letter tile", icon: "square", action: ask("none") },
      { label: "Use project logo", icon: "file-text", action: ask("auto") },
      { label: "Edit logo settings", icon: "settings", action: ask("edit") },
    ];
  }

  chooseColor(token) {
    const id = this.options.space;
    if (spaces().some(s => s.id === id)) setShared("space.colors", { ...(shared("space.colors") ?? {}), [id]: token });
    closeOverlay(props().overlay);
  }

  // The agents list's order (shared "agents.sort", as the agents mod reads it).
  sortItems() {
    const on = shared("agents.sort") ?? "priority";
    const pick = id => () => { setShared("agents.sort", id); closeOverlay(props().overlay); };
    return [
      { label: "Priority", icon: "clock", checked: on === "priority", action: pick("priority") },
      { label: "Grouped by space", icon: "layers", checked: on === "grouped", action: pick("grouped") },
    ];
  }

  render(t) {
    const menu = this.options.menu === "space" ? this.spaceItems() : this.options.menu === "sort" ? this.sortItems() : this.machines();
    const selected = shared("space.colors")?.[this.options.space] ?? DEFAULT_COLOR;
    const l = look(t);
    const from = this.options.from;
    const card = popIn(v_flex(), this.entrance, from).id("sheet-side-menu").track_focus(this.focus).w_full().min_h(0).p(5).rounded(14).bg(l.panel).border_1().border_color(l.line).shadow_lg().text_size(12.8)
      .when(Boolean(this.scroll) && menu.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.colors) { this.colors = false; this.colorAt = -1; }
          else closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.colorAt = -1;
          this.at = (this.at + (e.key === "down" ? 1 : menu.length - 1)) % menu.length;
          this.scroll?.scroll_to_item(this.at);
        } else if (this.colors && (e.key === "left" || e.key === "right")) {
          const count = PALETTE.length;
          this.colorAt = this.colorAt < 0 ? (e.key === "right" ? 0 : count - 1)
            : (this.colorAt + (e.key === "right" ? 1 : count - 1)) % count;
        } else if (e.key === "enter") {
          if (this.colors && this.colorAt >= 0) this.chooseColor(PALETTE[this.colorAt][0]);
          else menu[this.at]?.action(cx);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(menu.flatMap((item, i) => {
        const color = item.label === "Color";
        const row = h_flex().id(`menu-item-${i}`).h(31).px(9).gap(10).rounded(9).items_center().flex_none()
          .text_color(l.text).when(i === this.at, el => el.bg(l.selected)).hover(s => s.bg(l.hover)).cursor_pointer()
          .accessibility_label(item.hint ? `${item.label}, ${item.hint}` : item.checked ? `${item.label}, selected` : item.label)
          .on_click((_e, cx) => {
            this.at = i;
            item.action(cx);
            cx.notify();
          })
          .child(icon(item.icon, 14).text_color(l.icon))
          .child(div().flex_1().truncate().child(item.label))
          .when(Boolean(item.hint), el => el.child(div().flex_none().text_size(11).text_color(l.hint).child(item.hint)))
          .when(item.checked, el => el.child(icon("check", 14)))
          .when(color, el => el.child(icon(`chevron-${this.colors ? "down" : "right"}`, 11).text_color(t.dim)));
        if (item.separated) return [v_flex().flex_none().child(div().mx(7).my(4).h(1).bg(l.divider)).child(row)];
        if (!color || !this.colors) return [row];
        return [row, h_flex().h(33).px(6).gap(3).items_center().children(PALETTE.map(([token, name], j) =>
          h_flex().id(`swatch-${token}`).size(28).items_center().justify_center().rounded(5)
            .tooltip(name).cursor_pointer().hover(s => s.bg(t.hover))
            .when(j === this.colorAt, el => el.bg(t.selected))
            .on_click(() => this.chooseColor(token))
            .child(h_flex().size(16).items_center().justify_center().rounded(4).bg(markFill(t, token))
              .when(token === selected, el => el.child(icon("check", 11).text_color(t.chrome))))))];
      }));
    // Opening upward, the card sits on the popup's bottom edge, next to the button.
    return from === "bottom" ? v_flex().size_full().justify_end().child(card) : card;
  }
}

function machinesFromSpaces() {
  const result = new Map([[null, null]]);
  for (const space of spaces()) {
    const name = space.machine ?? null;
    if (!result.get(name) || space.active) result.set(name, space);
  }
  return result;
}
