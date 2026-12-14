// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, window, terminals, spaces, panes, exec, checking, settings, shared, setShared } from "herdr";
import { Entrance, popIn } from "./motion.js";
import { copyText } from "./sys.js";

// Near-black panel with hairlines in dark appearances; light ones take the theme's own colours.
const look = t => settings().dark
  ? { panel: "#050505", line: "#ffffff12", divider: "#ffffff0d", selected: "#ffffff12", hover: "#ffffff0f", text: "#e5e5e5", icon: "#8b8b8b", hint: "#6b6b6b" }
  : { panel: t.popover, line: t.border, divider: t.border, selected: t.selected, hover: t.hover, text: t.foreground, icon: t.muted, hint: t.dim };

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      return [
        ...(inTab
          ? [
              ["Rename", "pane.rename", { pane: tg.pane }],
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ...(shared("viewer.tabs")?.[tg.id]?.path ? [["Copy path", "copy-path", { path: shared("viewer.tabs")[tg.id].path }]] : []),
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id, viaTabs: true }],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keys", "app.help", {}],
      ];
  }
}

function menuIcon(command, args) {
  if (command === "copy-path") return "mods/hexxt-files/i/copy.svg";
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

function formatShortcut(keys, mac) {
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

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

// The same rename card as hexxt-tabs' (hexxt-prompt runs the command with the name).
function rename(title, value, name, args) {
  openOverlay({ mod: "hexxt-prompt", kind: "dialog", frame: "none", width: 380, height: 150,
    props: { title, value: value ?? "", command: { name, args } } });
}

export default class Menu extends View {
  init(_props, cx) {
    // Herdr opens the terminal menu in its own frame; reopen it frameless at the pointer.
    const first = props();
    if (!checking() && first && !first.frameless) {
      const { overlay, ...rest } = first;
      closeOverlay(overlay);
      openOverlay({ mod: "hexxt-menu", kind: "popup", frame: "none", width: 220, props: { ...rest, frameless: true } });
      this.gone = true;
      return;
    }
    this.at = 0;
    this.git = null;
    this.entrance = new Entrance(cx);
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  choose(i, cx) {
    const it = items(props(), this.git)[i];
    if (!it) return;
    closeOverlay(props()?.overlay);
    // The tab bar's close asks before dropping unsaved file edits or running programs.
    if (it[2]?.viaTabs) { setShared("tab.close-request", it[2].id); run("hexxt-tabs.close"); }
    // Renames ask in hexxt-prompt, not Herdr's own prompt.
    else if (it[1] === "copy-path") copyText(it[2].path).catch(() => {});
    else if (it[1] === "tab.rename") { setShared("tab.rename-request", it[2].id); run("hexxt-tabs.rename"); }
    else if (it[1] === "space.close") { setShared("space.close-request", it[2].id); run("hexxt-tabs.close-space"); }
    else if (it[1] === "space.rename") rename("Rename space", spaces().find(s => s.id === it[2].id)?.name, "space.rename", it[2]);
    else if (it[1] === "pane.rename") rename("Rename pane", panes().find(p => p.id === it[2].pane)?.name, "pane.rename", it[2]);
    else if (it[1] === "worktree") openOverlay({ mod: "hexxt-worktree", kind: "dialog", frame: "none", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: { frameless: true, ...it[2] } });
    else run(it[1], it[2]);
  }

  render(cx) {
    if (this.gone) return div();
    const t = theme(), l = look(t);
    const list = items(props(), this.git);
    return popIn(v_flex(), this.entrance, props()?.from)
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .rounded(14)
      .bg(l.panel)
      .border_1()
      .border_color(l.line)
      .shadow_lg()
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && (it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(l.divider)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(9)
            .gap(10)
            .rounded(9)
            .items_center()
            .justify_between()
            .text_color(l.text)
            .when(i === this.at, (el) => el.bg(l.selected))
            .hover((s) => s.bg(l.hover))
            .accessibility_label(shortcut(it[1], it[2]) ? `${it[0]}, ${shortcut(it[1], it[2])}` : it[0])
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(l.icon))
            .child(div().flex_1().child(it[0]))
            .child(div().text_size(11).text_color(l.hint).child(shortcut(it[1], it[2])))),
        ),
      );
  }
}
