// Entrances and the sliding tab switch, run natively by `.transition`. The same file is in every personal
// mod that animates (mods can't import each other's files): keep the copies equal.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { settings } from "herdr";
//
// Herdr animates only opacity, width, height, left and top, and only changes after an element's first
// frame. So an entrance draws its element once in the "from" state, then flips it to rest a frame later.
// Layout blocks (the sidebar, side panels) resize instantly; only what is drawn inside them moves.

export const MS = { pop: 150, dialog: 190, fade: 180, slide: 200 };
const OUT = "ease-out";
const policy = (entrance, duration) => (entrance.done ? { duration, easing: OUT } : 1);

export class Entrance {
  constructor(cx) {
    this.n = 0;
    this.done = false;
    if (cx) this.play(cx);
  }

  // Starts over: the "from" frame is drawn with an instant transition, so it jumps there instead of
  // animating back.
  play(cx) {
    const n = ++this.n;
    this.done = false;
    cx.timer.after(16, (cx) => {
      if (this.n !== n) return;
      this.done = true;
      cx.notify();
    });
  }

  // Plays again whenever `key` changes (a panel shown again, the sidebar folded).
  watch(key, cx) {
    if (this.key === key) return;
    const first = this.key === undefined;
    this.key = key;
    if (first) this.done = true;
    else this.play(cx);
  }
}

// A popup's card: fades in and slides out of the button it came from. `from` is the side the button is
// on: "top" for a menu that drops down, "bottom" for one that opens upward.
export const popIn = (el, entrance, from = "top") =>
  el.relative().top(entrance.done ? 0 : from === "bottom" ? 6 : -6).opacity(entrance.done ? 1 : 0)
    .transition("top", policy(entrance, MS.pop))
    .transition("opacity", policy(entrance, MS.pop));

// A centred dialog: fades in while rising a little.
export const riseIn = (el, entrance) =>
  el.relative().top(entrance.done ? 0 : 8).opacity(entrance.done ? 1 : 0)
    .transition("top", policy(entrance, MS.dialog))
    .transition("opacity", policy(entrance, MS.dialog));

// Content that changed under the same frame (a panel shown again, another section): a quick fade.
// `el` needs a stable id: the transition belongs to it.
export const fadeIn = (el, entrance) =>
  el.opacity(entrance.done ? 1 : 0).transition("opacity", policy(entrance, MS.fade));

// Every either/or tab switch (File system's modes, Servers | Containers, Edit | Diff | Blame, Text | Tree,
// Write | Source, the diff layouts): tabs with one pill that slides to the selected tab. "panel" heads a side
// panel or a sidebar section; "bar" sits in a status bar and takes the bar's text size.
// `host` keeps each tab's measured width between renders (an element can only learn its size after it's
// drawn); until the tabs are measured the selected one draws its own pill. Items: {key, label, count?,
// tooltip?, color?}; `color` is the text colour while not selected.
const SEGMENTS = { panel: { h: 24, radius: 6, size: 12.5 }, bar: { h: 20, radius: 5, size: null } };
const SEGMENT_GAP = 1;

export function segmented(host, t, { id, items, current, onSelect, size = "panel" }) {
  const s = SEGMENTS[size];
  const widths = ((host.segmentWidths ??= {})[id] ??= {});
  const at = items.findIndex((item) => item.key === current);
  const before = items.slice(0, Math.max(0, at)).map((item) => widths[item.key]);
  const measured = at >= 0 && widths[current] !== undefined && before.every((w) => w !== undefined);
  const slide = { duration: MS.slide, easing: OUT };
  const pill = measured && div().id(`${id}-pill`).absolute().top(0).h(s.h).rounded(s.radius).bg(t.selected)
    .left(before.reduce((sum, w) => sum + w + SEGMENT_GAP, 0)).w(widths[current])
    .transition("left", slide).transition("width", slide);
  return h_flex().id(id).relative().h(s.h).flex_none().gap(SEGMENT_GAP).items_center()
    .when(s.size !== null, (el) => el.text_size(s.size))
    .when(Boolean(pill), (el) => el.child(pill))
    .children(items.map((item) => {
      const on = item.key === current;
      return h_flex().id(`${id}-${item.key}`).h(s.h).px(7).gap(5).flex_none().items_center().rounded(s.radius).cursor_pointer()
        .on_size_change((size, cx) => {
          const w = size.width / settings().zoom;
          if (widths[item.key] !== w) { widths[item.key] = w; cx.notify(); }
        })
        .text_color(on ? t.foreground : item.color ?? t.muted).when(on, (el) => el.font_medium())
        .when(on && !measured, (el) => el.bg(t.selected))
        .hover((st) => st.text_color(t.foreground))
        .when(Boolean(item.tooltip), (el) => el.tooltip(item.tooltip))
        .accessibility_label(on ? `${item.label}, shown` : item.label)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { if (!on) onSelect(item.key, cx); })
        .child(item.label)
        .when(item.count > 0, (el) => el.child(div().text_size(10.5).text_color(on ? t.muted : t.dim).child(String(item.count))));
    }));
}

// Where a popup opens under (or over) the button pressed: `bounds` from the press's mouse-down event.
// `align: "end"` lines the popup's right edge up with the button's.
export function below(bounds, width, align = "start") {
  if (!bounds) return undefined;
  const x = align === "end" ? bounds.x + bounds.width - width : bounds.x;
  return { x: Math.max(4, Math.round(x)), y: Math.round(bounds.y + bounds.height + 4) };
}

export function above(bounds, width, height, align = "start") {
  if (!bounds) return undefined;
  const x = align === "end" ? bounds.x + bounds.width - width : bounds.x;
  return { x: Math.max(4, Math.round(x)), y: Math.max(4, Math.round(bounds.y - height - 4)) };
}
