// Herdr opens this mod in its own fixed toast frame, which can't move. So the framed copy closes at once and
// shows the notification in one frameless window: first full-window and invisible, only to learn the window's
// size, then centred against the top edge. Several notifications stack as a deck: the newest in front, two
// narrower slivers peeking out below it.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, run, theme, checking, focused, shared, setShared, writeTextFile, appHome, panes, agents, terminals, settings } from "herdr";

// Near-black cards with hairlines in dark appearances; light ones take the theme's own colours.
const look = t => settings().dark
  ? { panel: "#050505", line: "#ffffff12", tile: "#ffffff0f", chip: "#ffffff12", title: "#f5f5f5", text: "#e5e5e5", body: "#8b8b8b", hint: "#6b6b6b", back: ["#050505", "#141414", "#1f1f1f"] }
  : { panel: t.popover, line: t.border, tile: t.hover, chip: t.selected, title: t.foreground, text: t.foreground, body: t.muted, hint: t.dim, back: [t.popover, t.raised, t.surface] };

const W = 560, H = 66;
// The longest any notification stays; a shorter `timeout` is kept.
const STAY = 15000;
const STATUS = { success: "done", warning: "blocked", error: "blocked", info: "muted" };

// Herdr's own agent notifications carry no icon: find the program from the click action's target, else by the
// program name the title starts with ("Claude Code finished").
function programOf(p) {
  const a = p.action?.args ?? {};
  const ids = [a.terminal, a.pane, a.id, a.address].filter(Boolean);
  const all = [...panes(), ...agents(), ...terminals()];
  const hit = all.find((x) => ids.includes(x.terminal) || ids.includes(x.pane) || ids.includes(x.address));
  if (hit?.program?.icon) return hit.program;
  return all.map((x) => x.program).find((g) => g?.icon && (p.title ?? "").startsWith(g.name)) ?? null;
}

function mark(p, tone) {
  if (p.icon) return image(p.icon).size(20);
  const g = programOf(p);
  if (!g) return div().size(8).rounded(4).bg(tone);
  return g.tint ? svg(g.icon).size(20).text_color(g.color ?? look(theme()).text) : image(g.icon).size(20);
}

function banner(p, t, count = 1) {
  const tone = t[STATUS[p.level] ?? "accent"] ?? t.accent, l = look(t);
  return h_flex().size_full().px(16).gap(12).items_center().rounded_b(20).bg(l.panel).border_b(1).border_l(1).border_r(1).border_color(l.line)
    .accessibility_label([p.title, (p.body ?? "").split("\n", 1)[0]].filter(Boolean).join(": "))
    .child(h_flex().size(40).flex_none().rounded(11).items_center().justify_center().bg(l.tile)
      .child(mark(p, tone)))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(div().truncate().font_semibold().text_size(15).text_color(l.title).child(p.title ?? ""))
      .when(Boolean(p.body), (el) => el.child(h_flex().gap(7).items_center()
        .child(div().size(6).rounded(3).flex_none().bg(tone))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(l.body).child((p.body ?? "").split("\n", 1)[0])))))
    .when(count > 1, (el) => el.child(div().flex_none().text_size(12).text_color(l.hint).child(`+${count - 1}`)))
    .when(Boolean(p.action?.name), (el) => el.child(div().flex_none().px(14).py(6).rounded(10).bg(l.chip)
      .text_size(12.5).font_medium().text_color(l.text).child("Open")));
}

const DEPTH = [
  { inset: 0, drop: 0 },
  { inset: 14, drop: 7 },
  { inset: 28, drop: 14 },
];
const STACK_H = H + DEPTH[2].drop;
// One window shows every notification: the first arrival opens it (the host), later ones join shared "toast.queue".
let host = null;
let nextId = 0;

const queue = () => shared("toast.queue") ?? [];

export default class Toast extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (checking()) return;
    if (!p.stage) {
      closeOverlay(p.overlay);
      const { overlay: _overlay, ...note } = p;
      writeTextFile(`${appHome()}/data/hexxt-toast-last.json`, JSON.stringify(note, null, 2)).catch(() => {});
      const item = { ...note, id: `${Date.now()}-${nextId++}` };
      setShared("toast.queue", host ? [...queue(), item] : [item]);
      if (!host) {
        host = "opening";
        openOverlay({ mod: "hexxt-toast", kind: "window", frame: "none", width: 1, height: 1, at: { x: 0, y: 0 }, props: { stage: "measure" } });
      }
      return;
    }
    if (p.stage === "measure") return;
    host = p.overlay;
    this.phase = "enter";
    this.entered = new Set();
    this.timers = new Map();
    this.leaving = new Map();
    cx.timer.after(40, (cx) => { this.phase = "shown"; cx.notify(); });
  }

  // Each schedule replaces that notification's last; a hovered stack never drops anything on its own.
  schedule(cx, id, ms) {
    const n = (this.timers.get(id) ?? 0) + 1;
    this.timers.set(id, n);
    cx.timer.after(ms, (cx) => { if (this.timers.get(id) === n && !this.hovered) this.drop(cx, id); });
  }

  // The card slides up and fades first; only then does it leave the queue (and the window, if it was the last).
  drop(cx, id) {
    if (this.leaving.has(id)) return;
    this.timers.delete(id);
    const active = queue().filter((n) => !this.leaving.has(n.id));
    this.leaving.set(id, active.length - 1 - active.findIndex((n) => n.id === id));
    cx.notify();
    cx.timer.after(420, (cx) => {
      this.leaving.delete(id);
      const rest = queue().filter((n) => n.id !== id);
      setShared("toast.queue", rest);
      if (rest.length) return;
      host = null;
      closeOverlay(props().overlay);
    });
  }

  place(size) {
    openOverlay({ mod: "hexxt-toast", kind: "window", frame: "none", width: W, height: STACK_H,
      at: { x: Math.round((size.width - W) / 2), y: 0 }, props: { stage: "show" } });
    closeOverlay(props().overlay);
  }

  card(n, depth, count, cx) {
    const leaving = this.leaving.has(n.id);
    if (leaving) depth = this.leaving.get(n.id);
    const d = DEPTH[Math.min(depth, 2)], l = look(theme());
    const entered = this.entered.has(n.id);
    if (!entered) cx.timer.after(40, (cx) => { this.entered.add(n.id); cx.notify(); });
    if (!leaving && !this.timers.has(n.id)) this.schedule(cx, n.id, Math.min(STAY, n.timeout || STAY) - 400);
    const hidden = this.phase !== "shown" || !entered || leaving;
    const face = depth === 0
      ? banner(n, theme(), count)
      : div().size_full().rounded_b(20).bg(l.back[Math.min(depth, 2)]).border_b(1).border_l(1).border_r(1).border_color(l.line);
    return face.id(`card-${n.id}`).absolute().h(H)
      .left(d.inset).w(W - 2 * d.inset).top(hidden ? -STACK_H - 8 : d.drop)
      .opacity(depth > 2 || leaving ? 0 : 1)
      .transition("top", { duration: 380, easing: "ease-out" }).transition("left", { duration: 300, easing: "ease-out" }).transition("width", { duration: 300, easing: "ease-out" })
      .transition("opacity", 200);
  }

  render(cx) {
    const p = props() ?? {};
    if (p.stage === "measure") {
      return div().id("measure").size_full().on_size_change((size) => {
        if (this.placed) return;
        this.placed = true;
        this.place(size);
      });
    }
    if (p.stage !== "show") return div();
    const q = queue();
    const active = q.filter((n) => !this.leaving.has(n.id));
    const front = active[active.length - 1];
    const f = focused();
    this.seen ??= new Set();
    for (const n of q) {
      const a = n.action?.args ?? {};
      const here = f && ((a.terminal && (a.terminal === f.terminal || a.terminal === f.agent)) || (a.pane && a.pane === f.pane));
      if (here && !this.seen.has(n.id)) {
        this.seen.add(n.id);
        cx.timer.after(0, (cx) => this.drop(cx, n.id));
      }
    }
    return div().id("toast-root").size_full().relative().overflow_hidden().cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_hover((hovered, cx) => {
        this.hovered = hovered;
        if (!hovered) active.forEach((n, i) => this.schedule(cx, n.id, 2000 + (active.length - 1 - i) * 400));
      })
      .on_click((_e, cx) => {
        if (!front) return;
        if (front.action?.name) run(front.action.name, front.action.args ?? {});
        this.drop(cx, front.id);
      })
      .children(q.map((n) => this.card(n, active.length - 1 - active.indexOf(n), active.length, cx)));
  }
}
