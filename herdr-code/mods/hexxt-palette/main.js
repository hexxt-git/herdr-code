// The frame's command palette: everything you can do, by name, with its key.
// Places (spaces, tabs) stay in the picker. Fuzzy: your letters in
// order, word starts and runs rank higher. Empty: recent first, then every
// group. Choices are entries of their own ("Layout: Zen"); commands that need
// a name ask for it. Mods add entries of their own with `palette` in their
// mod.json. Enter runs, ↑/↓ move, Esc closes.
// A copy of the frame's palette (frame/palette/main.js, Herdr 0.1.21) drawn as the near-black card of Quick
// Open, the picker and Settings. Diff it against the frame's after a Herdr update. ⌘⇧P opens it.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { exists, readdir, readFile } from "fs/promises";
import { Entrance, popIn } from "./motion.js";
import { prepare, fuzzyMatch } from "./fuzzy.js";
import { appHome, commands, layouts, keys, run, theme, themes, settings, props, closeOverlay, openOverlay, shared, spaces, window as win } from "herdr";

// Page Up/Down moves this many rows.
const SHOWN = 10;
const ROW_H = 32;
const HEAD_H = 26;
const GROUPS = ["Recent", "Tab", "Pane", "Space", "Layout", "Terminal", "Agent", "Window", "Mod", "App"];

// The palette's names for commands: [command, args, group, title, keywords].
const NAMED = [
  ["tab.new", {}, "Tab", "New tab", "tab agent new task"],
  ["mod.open", { name: "hexxt-picker" }, "Tab", "Go to space or tab…", "switch jump find"],
  ["mod.open", { name: "hexxt-files" }, "Tab", "Go to file…", "open quick find"],
  ["tab.rename", {}, "Tab", "Rename tab", "tab"],
  ["tab.close", {}, "Tab", "Close tab", "tab kill"],
  ["tab.next", {}, "Tab", "Next tab", "tab"],
  ["tab.prev", {}, "Tab", "Previous tab", "tab"],
  ["pane.split", { direction: "right" }, "Pane", "Split right", "vertical"],
  ["pane.split", { direction: "down" }, "Pane", "Split down", "horizontal"],
  ["pane.close", {}, "Pane", "Close pane", "kill"],
  ["pane.zoom", {}, "Pane", "Zoom pane", "maximize fullscreen"],
  ...["left", "right", "up", "down"].map((d) => ["pane.go", { direction: d }, "Pane", `Focus pane ${d}`, "move go"]),
  ...["left", "right", "up", "down"].map((d) => ["pane.swap", { direction: d }, "Pane", `Swap pane ${d}`, "move"]),
  ["space.new", {}, "Space", "New space", "workspace"],
  ["space.rename", {}, "Space", "Rename space", "workspace"],
  ["space.close", {}, "Space", "Close space", "workspace kill"],
  ["space.next", {}, "Space", "Next space", "workspace"],
  ["space.prev", {}, "Space", "Previous space", "workspace"],
  ["layout.switch", {}, "Layout", "Next layout", "look switch"],
  ["layout.reset", {}, "Layout", "Reset layout", "new version default restore herdr's"],
  ["layout.clone", {}, "Layout", "Duplicate layout", "clone copy customize"],
  ["mod.clone", {}, "Layout", "Duplicate mod", "clone copy customize"],
  ["terminal.open", {}, "Terminal", "New terminal", "shell"],
  ["terminal.copy", {}, "Terminal", "Copy", "clipboard"],
  ["terminal.paste", {}, "Terminal", "Paste", "clipboard"],
  ["agent.next", {}, "Agent", "Next agent", ""],
  ["agent.prev", {}, "Agent", "Previous agent", ""],
  ["window.minimize", {}, "Window", "Minimize window", ""],
  ["window.maximize", {}, "Window", "Maximize window", "restore"],
  ["window.close", {}, "Window", "Close window", "quit"],
  ["mod.open", { name: "hexxt-settings" }, "App", "Settings", "preferences options config look font theme sound"],
  ["app.help", {}, "App", "Keys", "keybindings shortcuts help"],
  ["app.welcome", {}, "App", "Welcome", "intro start onboarding"],
  ["app.whats_new", {}, "App", "What's new", "release changes news update"],
  ["app.reset", {}, "App", "Reset to the default screen", "escape hatch broken restore"],
  ["app.zoom_in", {}, "App", "Zoom in", "bigger font size"],
  ["app.zoom_out", {}, "App", "Zoom out", "smaller font size"],
  ["app.zoom_reset", {}, "App", "Reset zoom", "font size"],
  ["app.quit", {}, "App", "Quit Herdr", "exit"],
];

// Commands that act on something you point at (ids, terminals): not for a list.
const HIDDEN = new Set([
  "space.move", "tab.move", "space.select", "tab.select", "pane.focus", "terminal.keep",
  "terminal.park", "terminal.kill", "terminal.show", "agent.focus", "layout.set", "layout.toggle",
  "layout.show", "layout.hide", "layout.resize", "layout.select", "mod.open", "overlay.close",
  "tab.settle", "tab.unsettle",
  "app.palette", "app.hide", "app.hide_others", "app.show_all", "app.theme", "app.settings",
]);

function titleOf(name) {
  const [noun, verb] = name.split(".");
  return { group: noun.charAt(0).toUpperCase() + noun.slice(1), title: `${verb.replace(/_/g, " ")} ${noun}`.replace(/^./, (c) => c.toUpperCase()) };
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// The `palette` list of each mods/<name>/mod.json; unreadable ones are skipped.
export async function modPalettes(root) {
  const dir = `${root}/mods`;
  const found = [];
  let names;
  try {
    names = new Set((await readdir(dir)).filter((n) => !n.startsWith(".")).sort());
  } catch {
    return found;
  }
  for (const mod of names) {
    try {
      const list = JSON.parse(await readFile(`${dir}/${mod}/mod.json`, "utf8")).palette;
      if (!Array.isArray(list)) continue;
      for (const p of list) {
        if (!isObject(p)) continue;
        if (p.command === "mod.open") {
          const name = p.args?.name;
          try {
            if (!names.has(name) || !await exists(`${dir}/${name}/main.js`)) continue;
          } catch {
            continue;
          }
        }
        found.push({ ...p, mod });
      }
    } catch {}
  }
  return found;
}

const TARGET_ARGS = new Set(["id", "pane", "space", "terminal", "target"]);

// Check the manifest shape here; the command still checks its arguments and live targets.
function modEntry(p, known) {
  if (typeof p.title !== "string" || !p.title.trim() || typeof p.command !== "string") return null;
  const args = p.args ?? {};
  if (!isObject(args)) return null;
  const c = known.get(p.command);
  if (c) {
    const names = c.args.map((a) => a.name);
    for (const [k, v] of Object.entries(args)) {
      if (!names.includes(k) || (TARGET_ARGS.has(k) && v != null && typeof v !== "string")) return null;
    }
    for (const { name, required } of c.args) {
      if (!required || (name === "name" && p.command.endsWith(".rename") && args.name == null)) continue;
      if (args[name] == null || (typeof args[name] === "string" && !args[name].trim())) return null;
    }
  } else {
    const at = p.command.indexOf(".");
    if (at < 1 || p.command.slice(0, at) !== p.mod || !p.command.slice(at + 1).trim() || Object.keys(args).length) return null;
  }
  const group = typeof p.group === "string" ? p.group.trim() : "";
  return {
    name: p.command, args, group: group && group !== "Recent" ? group : "Mod",
    title: p.title, words: `${typeof p.words === "string" ? p.words : ""} ${p.mod}`,
    modArgs: c?.args,
  };
}

function entryId(name, args) {
  return `${name}:${JSON.stringify(args, (_k, value) =>
    isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])) : value)}`;
}

// Every entry for the state we're in now.
function entries(mods = []) {
  const known = new Map(commands().map((c) => [c.name, c]));
  const mac = win()?.platform === "macos";
  const list = NAMED.filter(([n]) => known.has(n))
    .filter(([n]) => !(mac && n.startsWith("window.")))
    .map(([name, args, group, title, words]) => ({ name, args, group, title, words }));
  const shown = layouts();
  for (const l of shown) {
    const t = { main: "Herdr", terminals: "Terminals", win98: "Herdr 98" }[l] ?? l.charAt(0).toUpperCase() + l.slice(1);
    list.push({ name: "layout.switch", args: { name: l }, group: "Layout", title: `Layout: ${t}`, words: `look ${l}` });
  }
  // `app.theme` sets the half of its theme's lightness, so only the themes
  // that can show now are offered: dark ones in a dark window, light ones in a
  // light one. A theme named like a layout is that layout's own (as in Settings).
  const dark = Boolean(settings().dark);
  for (const { name, light } of themes()) {
    if (Boolean(light) === dark || (name !== shared("layout") && shown.includes(name)) || HIDDEN_THEMES.includes(name)) continue;
    list.push({ name: "app.theme", args: { name }, group: "App", title: `Theme: ${name.replace(/-/g, " ")}`, words: "colors look" });
  }
  // Anything new in the app shows up too, until it gets a better name here.
  const named = new Set(NAMED.map(([n]) => n));
  for (const c of known.values()) {
    if (named.has(c.name) || HIDDEN.has(c.name) || c.args.some((a) => a.required && a.name !== "name")) continue;
    list.push({ name: c.name, args: {}, ...titleOf(c.name), words: c.about });
  }
  const all = list.map((e) => ({ ...e, id: `${e.name}:${JSON.stringify(e.args)}` }));
  if (!mods.length) return all;
  const have = new Set(all.map((e) => entryId(e.name, e.args)));
  for (const p of mods) {
    const e = modEntry(p, known);
    const id = e && entryId(e.name, e.args);
    if (!e || have.has(id)) continue;
    have.add(id);
    all.push({ ...e, id });
  }
  return all;
}

// The global key whose action runs the same command and arguments.
// The themes Settings hides (keep in step with hexxt-settings' HIDDEN_THEMES).
const HIDDEN_THEMES = ["graphite", "ink", "moss", "atom-one-dark"];

export function keyOf(e, bound) {
  const [first, ...other] = Object.keys(e.args);
  const value = e.args[first];
  let want = first === undefined ? e.name : null;
  if (typeof value === "string" || typeof value === "number") {
    const numericIndex = e.modArgs?.some((a) => a.name === "index") && /^\+?\d+$/.test(String(value));
    const shorthand = numericIndex
      ? first === "index" && Number.isSafeInteger(value) && value >= 0
      : first === e.modArgs?.[0]?.name && typeof value === "string";
    if (!e.modArgs || (!other.length && shorthand)) want = `${e.name}:${value}`;
  }
  // The shown layout's own keys win over global ones (⌘P is Quick Open in herdr-code, not the picker).
  const mine = `layout:${shared("layout") ?? ""}`;
  const taken = new Set(bound.filter((b) => b.section === mine).map((b) => b.keys));
  const live = [...bound.filter((b) => b.section === mine), ...bound.filter((b) => b.section === "global" && !taken.has(b.keys))];
  for (const { keys, action } of live) {
    if (action === want) return keys;
    if (e.modArgs && action.startsWith("{")) {
      try {
        const { command, args = {} } = JSON.parse(action);
        if (command === e.name && entryId(command, args) === e.id) return keys;
      } catch {}
    }
  }
  return null;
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

// The near-black card of Quick Open, the menus and Settings.
function look(t) {
  return settings().dark
    ? { panel: "#050505", line: "#ffffff12", selected: "#ffffff12", hover: "#ffffff0f", field: "#ffffff0f", text: "#e5e5e5", icon: "#8b8b8b", hint: "#6b6b6b" }
    : { panel: t.popover, line: t.border, selected: t.selected, hover: t.hover, field: t.hover, text: t.foreground, icon: t.muted, hint: t.dim };
}

export default class Palette extends View {
  init(_props, cx) {
    // mod.open (⌘⇧P) opens this in a frame: reopen it frameless, over the whole window.
    if (!props()?.card && props()?.overlay) {
      closeOverlay(props().overlay);
      openOverlay({ mod: "hexxt-palette", kind: "popup", frame: "none", width: 1, height: 1, at: { x: 0, y: 0 }, props: { card: true } });
      this.gone = true;
      return;
    }
    this.list = ScrollHandle.new();
    this.query = "";
    this.input = InputState.new({ placeholder: "Type a command…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); this.at = 0; cx.notify(); });
    this.input.on("submit", () => this.go(this.rows()[this.at]?.e));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.at = 0;
    this.recent = JSON.parse(localStorage.getItem("recent") ?? "[]");
    this.entrance = new Entrance(cx);
    this.handle = cx.focus_handle();
    this.mods = [];
    cx.spawn(async (cx) => {
      const mods = await modPalettes(appHome());
      if (!mods.length) return;
      this.mods = mods;
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  go(e) {
    if (!e) return;
    this.recent = [e.id, ...this.recent.filter((r) => r !== e.id)].slice(0, 20);
    localStorage.setItem("recent", JSON.stringify(this.recent));
    this.close();
    // Renames ask in hexxt-prompt, the same dark card as the rest.
    if (e.name === "tab.rename" && !e.args.name) { run("hexxt-tabs.rename"); return; }
    // Close space asks in hexxt-confirm, which hexxt-tabs opens for the shown space.
    if (e.name === "space.close" && !e.args.confirmed) { run("hexxt-tabs.close-space"); return; }
    if (e.name === "space.rename" && !e.args.name) {
      const space = spaces().find((s) => s.active);
      if (space) openOverlay({ mod: "hexxt-prompt", kind: "dialog", frame: "none", width: 380, height: 150,
        props: { title: "Rename space", value: space.name ?? "", command: { name: "space.rename", args: { id: space.id } } } });
      return;
    }
    if (e.name === "mod.clone" && !e.args.name) {
      openOverlay({ mod: "hexxt-prompt", kind: "dialog", frame: "none", width: 380, height: 172, props: {
        title: "Duplicate mod", hint: "Mod to copy; creates <name>-copy", label: "Duplicate",
        command: { name: "mod.clone", args: {} },
      } });
    } else {
      run(e.name, e.name === "layout.clone" && !e.args.name ? { name: shared("layout") ?? "main" } : e.args);
    }
  }

  // The rows to show: grouped when empty, ranked while typing.
  rows() {
    const all = entries(this.mods);
    const q = this.query.trim().toLowerCase().replace(/\s+/g, "");
    if (!q) {
      const recent = this.recent.map((id) => all.find((e) => e.id === id)).filter(Boolean).slice(0, 5);
      const rest = GROUPS.slice(1).flatMap((g) => all.filter((e) => e.group === g && !recent.includes(e)));
      const others = all.filter((e) => !GROUPS.includes(e.group) && !recent.includes(e));
      return [...recent.map((e) => ({ e, head: "Recent" })), ...[...rest, ...others].map((e) => ({ e, head: e.group }))];
    }
    // Ranked once per query (and set of commands), not on every redraw.
    const key = `${this.query.trim().toLowerCase()}\n${all.length}`;
    if (this.ranked?.key === key) return this.ranked.rows;
    const query = prepare(this.query.trim());
    const recency = (e) => { const i = this.recent.indexOf(e.id); return i < 0 ? 99 : i; };
    const rows = all
      .map((e) => {
        // The title, else the title with the command's group, name and keywords after it (title first, so its
        // matched letters still light up).
        const title = fuzzyMatch(query, e.title);
        const more = title ? null : fuzzyMatch(query, `${e.title} ${e.group} ${e.name} ${e.words}`);
        const best = title ?? (more && { score: more.score - 4, positions: more.positions.filter((i) => i < e.title.length) });
        return best && { e, score: best.score, hits: best.positions };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score || recency(a.e) - recency(b.e));
    this.ranked = { key, rows };
    return rows;
  }

  title(t, l, text, hits, on) {
    if (!hits?.length) return div().min_w(0).truncate().text_color(on ? l.text : t.muted).child(text);
    const parts = [];
    let cur = "";
    let lit = false;
    [...text].forEach((ch, i) => {
      const h = hits.includes(i);
      if (h !== lit && cur) {
        parts.push([cur, lit]);
        cur = "";
      }
      lit = h;
      cur += ch;
    });
    if (cur) parts.push([cur, lit]);
    return h_flex().min_w(0).overflow_hidden().children(parts.map(([s, h]) => div().flex_none().text_color(h ? l.text : on ? l.text : t.muted).when(h, (d) => d.font_semibold()).child(s.replace(/ /g, " "))));
  }

  render(cx) {
    if (this.gone) return div();
    const t = theme(), l = look(t);
    const rows = this.rows();
    const bound = keys();
    const mac = win()?.platform === "macos";
    this.at = Math.max(0, Math.min(this.at, rows.length - 1));
    const items = [];
    // The list's children, so a keyboard move can bring the selected row (and its group's title) into view.
    this.rowIndex = [];
    rows.forEach((r, i) => {
      const head = !this.query && (i === 0 || r.head !== rows[i - 1].head);
      if (head) items.push(div().h(HEAD_H).flex_none().px(10).pt(8).text_size(11).text_color(l.hint).child(r.head));
      this.rowIndex[i] = items.length;
      const on = i === this.at;
      const k = keyOf(r.e, bound);
      items.push(h_flex().id(`pl-${i}`).h(ROW_H).flex_none().px(10).gap(10).items_center().rounded(9).cursor_pointer()
        .when(on, (el) => el.bg(l.selected)).hover((s) => s.bg(on ? l.selected : l.hover))
        .on_click(() => this.go(r.e))
        .child(div().flex_1().min_w(0).child(this.title(t, l, r.e.title, r.hits, on)))
        .when(Boolean(this.query), (el) => el.child(div().flex_none().text_size(11).text_color(l.hint).child(r.e.group)))
        .when(Boolean(k), (el) => el.child(div().flex_none().px(5).h(18).flex().items_center().rounded(5).bg(l.field).text_size(11).text_color(l.icon).child(formatShortcut(k, mac)))));
    });
    const card = popIn(v_flex(), this.entrance).id("palette-card").w(620).max_h(480).flex_none().p(6).gap(4).rounded(14).bg(l.panel).border_1().border_color(l.line).shadow_lg()
      .text_size(13)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().h(36).flex_none().px(10).gap(9).items_center().rounded(9).bg(l.field)
        .child(svg(mac ? "frame/palette/command.svg" : "mods/hexxt-files/i/search.svg").size(14).flex_none().text_color(l.icon))
        .child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(l.text)))
      .child(rows.length
        ? v_flex().id("palette-rows").flex_shrink(1).min_h(0).overflow_y_scrollbar().track_scroll(this.list).children(items)
        : div().px(10).py(8).text_color(l.hint).child(`Nothing matches “${this.query}”. Spaces and tabs are in ⌘K.`));
    return div().id("palette").size_full().flex().flex_col().items_center().pt(64)
      .track_focus(this.handle)
      .on_mouse_down("left", () => this.close())
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        // Stops at the ends: wrapping jumps out of sight.
        if (k === "down") this.at = Math.min(this.at + 1, rows.length - 1);
        else if (k === "up") this.at = Math.max(this.at - 1, 0);
        else if (k === "pagedown") this.at = Math.min(this.at + SHOWN, rows.length - 1);
        else if (k === "pageup") this.at = Math.max(this.at - SHOWN, 0);
        else return;
        const at = this.rowIndex[this.at] ?? 0;
        // A group's first row brings its title along.
        this.list.scroll_to_item(at > 0 && !this.query && this.rowIndex[this.at - 1] !== at - 1 ? at - 1 : at);
        cx.stop_propagation();
        cx.notify();
      })
      .child(card);
  }
}
