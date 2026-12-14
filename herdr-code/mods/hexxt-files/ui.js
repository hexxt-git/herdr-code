import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings } from "herdr";

export const I = name => `mods/hexxt-files/i/${name}.svg`;

// Git colours, as the hexxt VS Code theme's gitDecoration.* (which are these theme slots).
export function toneColor(t, tone) {
  switch (tone) {
    case "modified": return t.ansi3;
    case "added": case "untracked": case "renamed": return t.ansi2;
    case "deleted": case "conflict": return t.ansi1;
    case "submodule": return t.ansi4;
    case "ignored": return t.dim;
    default: return t.foreground;
  }
}

const stop = (_e, cx) => cx.stop_propagation();

// The last button pressed in this mod: a menu it opens drops from it (menu.js).
export const pressed = { bounds: null };
export const press = (e, cx) => { cx.stop_propagation(); pressed.bounds = e.bounds ?? null; };

// A quiet square icon button: dim until hovered.
export function iconButton(t, id, icon, label, action, { size = 22, iconSize = 14, on = false, disabled = false } = {}) {
  return div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(6)
    .text_color(disabled ? t.dim : on ? t.foreground : t.muted)
    .when(on, el => el.bg(t.selected))
    .when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((e, cx) => { cx.stop_propagation(); action(cx, e); }))
    .when(disabled, el => el.opacity(0.5))
    .tooltip(label).accessibility_label(label)
    .on_mouse_down("left", press)
    .child(svg(icon).size(iconSize));
}

// The near-black menu look of the personal menus; light appearances use the theme.
export function look(t) {
  return settings().dark
    ? { panel: "#050505", line: "#ffffff12", divider: "#ffffff0d", selected: "#ffffff12", hover: "#ffffff0f", text: "#e5e5e5", icon: "#8b8b8b", hint: "#6b6b6b", field: "#ffffff0f", fieldFocus: "#ffffff12" }
    : { panel: t.popover, line: t.border, divider: t.border, selected: t.selected, hover: t.hover, text: t.foreground, icon: t.muted, hint: t.dim, field: t.raised, fieldFocus: t.hover };
}

export function menuRow(t, { id, icon, label, hint, selected, danger, disabled, onClick }) {
  const l = look(t);
  return h_flex().id(id).h(30).px(9).gap(10).flex_none().rounded(9).items_center()
    .text_color(disabled ? l.hint : danger ? t.ansi1 : l.text)
    .when(selected, el => el.bg(l.selected))
    .when(!disabled, el => el.cursor_pointer().hover(s => s.bg(l.hover)).on_click((_e, cx) => onClick(cx)))
    .accessibility_label(hint ? `${label}, ${hint}` : label)
    .on_mouse_down("left", stop)
    .child(icon ? svg(icon).size(14).flex_none().text_color(danger ? t.ansi1 : l.icon) : div().w(14).flex_none())
    .child(div().flex_1().min_w(0).truncate().child(label))
    .when(Boolean(hint), el => el.child(div().flex_none().text_size(11).text_color(l.hint).child(hint)));
}

export const menuDivider = t => div().mx(7).my(4).h(1).flex_none().bg(look(t).divider);
export const menuLabel = (t, text) => div().px(9).pt(6).pb(3).text_size(11).text_color(look(t).hint).child(text);

// The letter on the right of a changed file.
export const badge = (t, letter, tone) => div().w(12).flex_none().text_right().text_size(11).font_medium().text_color(toneColor(t, tone)).child(letter);

// A folder holding changes: a small dot in the colour of its most urgent descendant.
export const folderDot = (t, tone) => h_flex().w(12).flex_none().justify_end().child(div().size(5).rounded(3).bg(toneColor(t, tone)));

// A small count pill.
export const count = (t, n) => div().px(5).h(15).flex().items_center().rounded(8).bg(t.raised).text_size(10).font_medium().text_color(t.muted).child(String(n));

// A collapsible section heading, VS Code's "Staged Changes 3" with actions on hover.
export function sectionHeader(t, { id, label, n, open, onToggle, actions = [], hovered, onHover }) {
  return h_flex().id(id).h(24).flex_none().pl(4).pr(6).gap(4).items_center().rounded(6).cursor_pointer()
    .hover(s => s.bg(t.hover))
    .on_hover((h, cx) => onHover?.(h, cx))
    .on_click((_e, cx) => onToggle(cx))
    .child(svg(I(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim))
    .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.muted).child(label))
    .when(hovered, el => el.children(actions))
    .when(n !== undefined, el => el.child(count(t, n)));
}

export function emptyNote(t, text) {
  return div().px(10).py(8).text_size(12).text_color(t.dim).child(text);
}

// Herdr stops a render that runs longer than about 50 ms, and a hundred rows take about 15:
// long lists draw PAGE rows at a time, with this row at the end for the next page.
export const PAGE = 100;
export function moreRow(t, id, label, onMore) {
  return h_flex().id(id).h(24).flex_none().px(10).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.dim)
    .hover(s => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => { onMore(); cx.notify(); })
    .child(label);
}

export const spinner = (t, size = 12) => svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(t.muted).spin(900);

export { stop };
export { v_flex, h_flex };
