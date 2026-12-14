// Extra dimming behind a dialog. Overlay windows sit above the layout and below dialogs, so a
// translucent window over the whole app deepens Herdr's own dialog backdrop. A dialog opens it as
// a frameless window larger than the app (Herdr clips it) with props { token }, after setting
// shared "scrim.token" to the same value, and clears that on close. A scrim whose token is no
// longer current closes itself: a dialog reloaded by a save never gets close(), and its
// reopened copy sets a new token.

import { View, div } from "gpui-kit";
import { props, shared, closeOverlay } from "herdr";

export default class Scrim extends View {
  init(_props, cx) {
    this.shown = false;
    cx.timer.after(16, (cx) => { this.shown = true; cx.notify(); });
  }

  render(cx) {
    const p = props() ?? {};
    if (!p.token || shared("scrim.token") !== p.token) {
      if (!this.closing && p.overlay) {
        this.closing = true;
        cx.timer.after(0, () => closeOverlay(p.overlay));
      }
      return div();
    }
    return div().id("hexxt-scrim").size_full().bg("#000000").opacity(this.shown ? 0.32 : 0).transition("opacity", 160)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation());
  }
}
