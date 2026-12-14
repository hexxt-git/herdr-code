// A one-line text prompt (rename a tab or a space), in the near-black card of the confirm dialog. Opened as a
// frameless dialog with props { title, value?, hint?, label?, command: { name, args } }: Save runs the command
// with `name` set to the text. Or { share, args? }: Save sets shared `share` to { ...args, name, n }.
// Enter saves, Esc cancels.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { Entrance, riseIn } from "./motion.js";
import { run, props, closeOverlay, theme, settings, setShared } from "herdr";

const look = t => settings().dark
  ? { panel: "#050505", line: "#ffffff12", field: "#ffffff0f", fieldOn: "#ffffff12", chip: "#ffffff12", title: "#f5f5f5", text: "#e5e5e5", hint: "#6b6b6b", solid: "#f5f5f5", solidText: "#050505" }
  : { panel: t.popover, line: t.border, field: t.hover, fieldOn: t.selected, chip: t.selected, title: t.foreground, text: t.foreground, hint: t.dim, solid: t.solid, solidText: t.solid_foreground };

export default class MyPrompt extends View {
  init(_props, cx) {
    this.entrance = new Entrance(cx);
    const value = props()?.value ?? "";
    this.input = InputState.new({ value });
    if (value) this.input.set_selected_range({ start: 0, end: value.length });
    this.input.on("submit", () => this.submit());
    this.focused = true;
    this.input.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.input.focus();
    cx.timer.after(400, () => this.input.focus());
  }

  submit() {
    const p = props();
    const name = this.input.value().trim();
    closeOverlay(p.overlay);
    if (!name) return;
    // Mod commands carry no arguments: a mod can ask for the answer in shared state instead.
    if (p.share) setShared(p.share, { ...(p.args ?? {}), name, n: Date.now() });
    else run(p.command.name, { ...(p.command.args ?? {}), name });
  }

  render() {
    const t = theme(), l = look(t), p = props() ?? {};
    const button = (id, text, primary, action) => div().id(id).px(14).py(6).rounded(10).bg(primary ? l.solid : l.chip)
      .text_size(12.5).font_medium().text_color(primary ? l.solidText : l.text).cursor_pointer().hover(s => s.opacity(0.85))
      .on_click(action).child(text);
    return riseIn(v_flex(), this.entrance).id("hexxt-prompt").size_full().min_h(0).p(16).gap(12).rounded(20).bg(l.panel).border_1().border_color(l.line)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(div().font_semibold().text_size(15).text_color(l.title).child(p.title ?? "Rename"))
      .child(h_flex().h(36).px(11).items_center().rounded(9).bg(this.focused ? l.fieldOn : l.field)
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(l.text)))
      .when(Boolean(p.hint), el => el.child(div().text_size(11.5).text_color(l.hint).child(p.hint)))
      .child(div().flex_1())
      .child(h_flex().justify_end().gap(8)
        .child(button("pm-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("pm-save", p.label ?? "Save", true, () => this.submit())));
  }
}
