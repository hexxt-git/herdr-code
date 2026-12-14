// Draws the sidebar sky (shared "hexxt-sidebar.sky", painted by hexxt-sidebar's skyview.js) behind a block.
// The same file is in hexxt-sidebar and hexxt-tabs: mods can't import each other's files. Keep them equal.
//
// The picture is placed in window terms: `left` and `top` are where this block starts, so the
// sidebar's blocks and the tab bar each show their own part of one picture, with no seams.

import { div, image } from "gpui-kit";
import { shared } from "herdr";

const KEY = "hexxt-sidebar.sky";
const FADE_MS = 2600;

// Each copy fades a new picture in over the previous one: the new one starts transparent and a
// moment later is set opaque, which the opacity transition animates.
export class SkyLayer {
  constructor() {
    this.front = null;
    this.back = null;
    this.lit = null;
  }

  render(cx, left, top) {
    const sky = shared(KEY);
    if (!sky?.file || !sky.width) return null;
    const pic = { file: sky.file, width: sky.width, height: sky.height };
    const place = (p) => image(p.file).id(`sky-${p.file}`).absolute().top(-top).left(-left).w(p.width).h(p.height);
    // Screenshot stepping: no fade, which needs drawn frames a covered window doesn't get.
    if (sky.instant) {
      if (this.front?.file !== pic.file) for (let ms = 100; ms <= 3200; ms += 250) cx.timer.after(ms, cx => cx.notify());
      this.front = pic;
      this.lit = pic.file;
      this.back = null;
      return div().absolute().inset_0().overflow_hidden().child(place(pic));
    }
    if (pic.file !== this.front?.file) {
      this.back = this.front;
      this.front = pic;
      cx.timer.after(32, cx => { this.lit = pic.file; cx.notify(); });
      // A new picture loads after the frame that asked for it, and nothing redraws for it then.
      for (const ms of [150, 400, 900, 1800, 3000, 5000]) cx.timer.after(ms, cx => cx.notify());
      cx.timer.after(FADE_MS + 200, cx => { if (this.front === pic) { this.back = null; cx.notify(); } });
    }
    const layer = (p, lit) => place(p).opacity(lit ? 1 : 0).transition("opacity", { duration: FADE_MS, easing: "ease-in-out" });
    return div().absolute().inset_0().overflow_hidden()
      .when(Boolean(this.back), el => el.child(layer(this.back, true)))
      .child(layer(this.front, this.lit === this.front.file));
  }
}
