// Asks before something destructive, in the same dark card as hexxt-toast. Opened as a frameless dialog with
// props { title, detail, program?, confirm? (the button's label), command: { name, args } }. Enter confirms, Esc cancels.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { Entrance, riseIn } from "./motion.js";
import { run, props, openOverlay, closeOverlay, checking, shared, setShared, theme, settings } from "herdr";

const SCRIM = { mod: "hexxt-scrim", kind: "window", frame: "none", width: 8000, height: 8000, at: { x: 0, y: 0 } };
const OPEN_AT_MOST = 10 * 60 * 1000;

// Near-black card with hairlines in dark appearances; light ones take the theme's own colours.
const look = t => settings().dark
  ? { panel: "#050505", line: "#ffffff12", tile: "#ffffff0f", chip: "#ffffff12", title: "#f5f5f5", text: "#e5e5e5", body: "#8b8b8b", solid: "#f5f5f5", solidText: "#050505" }
  : { panel: t.popover, line: t.border, tile: t.hover, chip: t.selected, title: t.foreground, text: t.foreground, body: t.muted, solid: t.solid, solidText: t.solid_foreground };

// g: a program ({ icon, tint?, color? }) or a space mark ({ letter, fill }: a letter tile, or a dot without letter).
function mark(g, t) {
  if (g?.letter) return h_flex().size(22).rounded(6).bg(g.fill).items_center().justify_center()
    .text_size(12).font_bold().text_color("#ffffff").child(g.letter);
  if (g?.fill) return div().size(10).rounded(5).bg(g.fill);
  if (!g?.icon) return div().size(8).rounded(4).bg(t.blocked);
  return g.tint ? svg(g.icon).size(20).text_color(g.color ?? look(t).text) : image(g.icon).size(20);
}

export default class MyConfirm extends View {
  init(_props, cx) {
    this.entrance = new Entrance(cx);
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    // One card at a time: asked again while one is up (⌘W held or pressed repeatedly), this copy closes
    // at once. A mark older than OPEN_AT_MOST is taken as left over from a card that never cleared it.
    const open = shared("confirm.open");
    if (open && open.id !== props().overlay && Date.now() - open.at < OPEN_AT_MOST) {
      this.dup = true;
      closeOverlay(props().overlay);
      return;
    }
    setShared("confirm.open", { id: props().overlay, at: Date.now() });
    const token = `${Date.now()}-${Math.random()}`;
    setShared("scrim.token", token);
    this.scrim = openOverlay({ ...SCRIM, props: { token } });
  }

  close() {
    if (this.dup) return;
    if (shared("confirm.open")?.id === props()?.overlay) setShared("confirm.open", null);
    if (!this.scrim) return;
    closeOverlay(this.scrim);
    this.scrim = null;
    setShared("scrim.token", null);
  }

  yes() {
    const p = props();
    closeOverlay(p.overlay);
    run(p.command.name, p.command.args ?? {});
  }

  render(_cx) {
    if (this.dup) return div();
    const t = theme(), l = look(t);
    const p = props() ?? {};
    const button = (id, label, bg, fg, onClick, hint) =>
      div().id(id).px(14).py(6).rounded(10).bg(bg).text_size(12.5).font_medium().text_color(fg)
        .cursor_pointer().hover((s) => s.opacity(0.85)).accessibility_label(`${label} (${hint})`).on_click(onClick).child(label);
    return riseIn(v_flex(), this.entrance).id("hexxt-confirm").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.yes();
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(16).gap(14).rounded(20).bg(l.panel).border_1().border_color(l.line)
      .child(h_flex().gap(12).items_start()
        .child(h_flex().size(40).flex_none().rounded(11).items_center().justify_center().bg(l.tile).child(mark(p.program, t)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().font_semibold().text_size(15).text_color(l.title).child(p.title ?? "Are you sure?"))
          .child(div().text_size(12.5).text_color(l.body).child(p.detail ?? ""))))
      .child(div().flex_1())
      .child(h_flex().justify_end().gap(8)
        .child(button("no", "Cancel", l.chip, l.text, () => closeOverlay(props().overlay), "Esc"))
        .child(button("yes", p.confirm ?? "Confirm", l.solid, l.solidText, () => this.yes(), "Enter")));
  }
}
