import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { shared, setShared, settings } from "herdr";
import { Entrance, fadeIn } from "./motion.js";

// A drag grip drawn over the top centre of a side panel: dots that appear when the pointer is near. Press it and
// release over another panel to swap their places; the tab row takes the request from shared "panel.swap".
// The panel under the pointer works out for itself that it is the drop target from the window-wide mouse events
// (a release is not delivered to a different panel's view). `host` is the panel's view; its root must be `.relative()`.
const HEIGHT_SETTLE_MS = 150;
const inside = (point, bounds) =>
  Boolean(point && bounds && point.x >= 0 && point.y >= 0 && point.x <= bounds.width && point.y <= bounds.height);

export function panelGrip(host, id, t) {
  const drag = shared("panel.drag");
  const source = drag === id;
  const target = Boolean(drag) && !source;
  const hot = Boolean(host.gripHot);
  const over = target && Boolean(host.dropHot);
  const dot = () => div().size(3).rounded(2).bg(source ? t.foreground : t.muted);
  const row = () => h_flex().gap(3).child(dot()).child(dot()).child(dot());
  return div().id(`panel-drag-${id}`).absolute().inset_0()
    // hexxt-tabs needs real heights to fold a panel without resizing the ones below it. A setShared redraws
    // every mod, so a height goes out only once it has held still (not on each frame of a fold or a drag).
    .on_size_change((size, cx) => {
      const zoom = settings().zoom, px = Math.round(size.height / zoom), width = Math.round(size.width / zoom);
      const seq = host.heightSeq = (host.heightSeq ?? 0) + 1;
      cx.timer.after(HEIGHT_SETTLE_MS, () => {
        if (seq !== host.heightSeq) return;
        const heights = shared("panels.heights") ?? {};
        if (heights[id] !== px) setShared("panels.heights", { ...heights, [id]: px });
      });
      if (width !== host.panelWidth) { host.panelWidth = width; cx.notify(); }
    })
    .on_window_mouse_move((e, cx) => {
      const now = Boolean(shared("panel.drag")) && inside(e.local_position, e.bounds);
      if (now === Boolean(host.dropHot)) return;
      host.dropHot = now;
      cx.notify();
    })
    .on_window_mouse_up("left", (e, cx) => {
      const from = shared("panel.drag");
      if (!from) return;
      const here = e.local_position && e.bounds ? inside(e.local_position, e.bounds) : Boolean(host.dropHot);
      host.dropHot = false;
      if (here && from !== id) setShared("panel.swap", { a: from, b: id, n: Date.now() });
      cx.timer.after(120, () => {
        if (shared("panel.drag")) setShared("panel.drag", null);
      });
    })
    .when(over, (el) => el.child(
      div().absolute().inset_0().rounded(11).border_1().border_color(t.muted).bg(t.hover)))
    .child(
      h_flex().absolute().top(0).left(0).right(0).h(16).justify_center()
        .child(
          h_flex().id(`grip-${id}`).w(40).h(16).items_center().justify_center().cursor_pointer()
            .on_hover((hovered, cx) => {
              host.gripHot = hovered;
              cx.notify();
            })
            .on_mouse_down("left", (_e, cx) => {
              cx.stop_propagation();
              setShared("panel.drag", id);
            })
            .child(v_flex().gap(3).opacity(hot || source ? 1 : target ? 0 : 0).child(row()).child(row())),
        ),
    );
}

// Folded panels, by panel id, in shared "panels.collapsed". The tab row shrinks a folded panel's block to
// COLLAPSED_HEIGHT (keep it in step with hexxt-tabs); the panel draws only its title line.
export const COLLAPSED_HEIGHT = 34;
// Past this width (points, measured by panelGrip into host.panelWidth) a panel switches to its wide layout.
export const WIDE = 560;
export const isWide = (host) => (host.panelWidth ?? 0) >= WIDE;
// Splits items into rows of `columns` for a grid (gpui has no grid layout).
export function rows(items, columns) {
  const out = [];
  for (let i = 0; i < items.length; i += columns) out.push(items.slice(i, i + columns));
  return out;
}
export const isCollapsed = (id) => (shared("panels.collapsed") ?? []).includes(id);

function toggleCollapsed(id) {
  const list = shared("panels.collapsed") ?? [];
  setShared("panels.collapsed", list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
}

// The panel's name: a click folds the panel to its title line, or opens it again.
export function panelTitle(id, name, t) {
  const folded = isCollapsed(id);
  return h_flex().id(`panel-title-${id}`).h(24).px(6).ml(-6).gap(5).flex_none().items_center().rounded(6).cursor_pointer()
    .text_size(12.5).font_medium().text_color(t.foreground).hover((s) => s.bg(t.hover))
    .accessibility_label(folded ? `Expand ${name}` : `Collapse ${name}`)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { toggleCollapsed(id); cx.notify(); })
    .child(name)
    .child(svg(`mods/hexxt-files/chevron-${folded ? "right" : "down"}.svg`).size(11).text_color(t.dim));
}


// The panel's block snaps open or shut; what the panel draws fades in after it's shown. Folding and
// opening again don't fade: the title stays put through them.
export function panelFade(host, id, content, cx) {
  host.fade ??= new Entrance();
  host.fade.watch(String((shared("panels.shown") ?? [id]).includes(id)), cx);
  return fadeIn(div().id(`panel-fade-${id}`).size_full().child(content), host.fade);
}

// A folded panel: its title on one line, still draggable by the grip.
export function collapsedPanel(host, id, name, t) {
  return h_flex().id(`panel-${id}-collapsed`).relative().size_full().px(14).items_center().text_color(t.foreground)
    .child(panelTitle(id, name, t))
    .child(panelGrip(host, id, t));
}
