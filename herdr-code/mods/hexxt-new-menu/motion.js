// Entrances, run natively by `.transition`. The same file is in every personal mod that animates
// (mods can't import each other's files): keep the copies equal.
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
