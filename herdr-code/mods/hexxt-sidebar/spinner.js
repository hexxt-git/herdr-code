// The working spinner, as a retained view of its own (the same file is in hexxt-sidebar and hexxt-tabs; keep
// them equal). An animation redraws the view that holds it on every frame: drawn inline, one spinner
// made the whole sidebar or tab bar lay out and paint again ~30 times a second for as long as an agent
// worked. In its own view, each frame redraws only the icon.
import { View, svg } from "gpui-kit";
import { theme } from "herdr";

const ICON = "mods/workspace-chrome/spinner.svg";

class Spinner extends View {
  render() {
    return svg(ICON).size(12).flex_none().text_color(theme().working).spin(900);
  }
}

// Views can't be made while rendering, so a copy makes a pool in init and hands them out per render:
// call `reset()` at the top of render, then `take()` for each spinner drawn. Past the pool's size a
// spinner is drawn still.
export class Spinners {
  constructor(cx, count = 24) {
    this.pool = Array.from({ length: count }, () => cx.new(Spinner));
    this.at = 0;
  }

  reset() {
    this.at = 0;
  }

  take(t) {
    return this.pool[this.at++] ?? svg(ICON).size(12).flex_none().text_color(t.working);
  }
}

// The pool of the copy rendering now: its render calls `spinnersFor(pool)` first, and row helpers anywhere
// in the mod call `spinner(t)`. Renders don't interleave, so one module variable is enough.
let current = null;
export function spinnersFor(pool) {
  current = pool;
  pool?.reset();
}
export function spinner(t) {
  return current ? current.take(t) : svg(ICON).size(12).flex_none().text_color(t.working);
}
