// Switch or create a branch: a popup with a filter, local branches by recent use, then remote ones.
// The switch runs here, keeping the popup open until Git answers, so a refusal shows where you typed.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, checking } from "herdr";
import { parseBranches, shortTime } from "./git.js";
import { git, gitDo } from "./repo.js";
import { I, look, spinner, pressed } from "./ui.js";
import { Entrance, popIn, riseIn, below } from "./motion.js";

// From a click it drops from the branch name; from a key (`centered`), in the middle of the window.
export function openBranches({ root, on, centered = false }) {
  const at = centered ? undefined : below(pressed.bounds, 380);
  openOverlay({ mod: "hexxt-files", kind: centered ? "dialog" : "popup", frame: "none", width: 380, height: 440, ...(at ? { at } : {}), props: { kind: "branches", root, on, centered } });
}

const FORMAT = "%(refname)%1f%(refname:short)%1f%(upstream:short)%1f%(upstream:track)%1f%(HEAD)%1f%(committerdate:unix)%1f%(contents:subject)";

export class BranchPicker {
  constructor(cx) {
    this.input = InputState.new({ placeholder: "Switch to a branch, or type a new name" });
    this.input.on("change", (_e, cx) => { this.at = 0; this.error = null; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.choose(this.items()[this.at], cx));
    this.input.focus();
    cx.timer.after(60, () => this.input.focus());
    this.scroll = ScrollHandle.new();
    this.entrance = new Entrance(cx);
    this.at = 0;
    this.branches = null;
    const { root, on } = props() ?? {};
    if (root && !checking()) cx.spawn(async cx => {
      try {
        const r = await git(root, on, ["for-each-ref", "--sort=-committerdate", `--format=${FORMAT}`, "refs/heads", "refs/remotes"]);
        this.branches = r.code === 0 ? parseBranches(r.stdout) : [];
        // Enter right away goes to the branch after the current one, the usual way back.
        if (!this.input.value() && this.items()[0]?.current && this.items().length > 1) this.at = 1;
      } catch (e) { this.branches = []; this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  items() {
    const q = this.input.value().trim();
    const all = this.branches ?? [];
    const local = all.filter(b => !b.remote), names = new Set(local.map(b => b.name));
    const hit = b => !q || b.name.toLowerCase().includes(q.toLowerCase());
    const out = [];
    if (q && !names.has(q) && /^[^\s~^:?*[\\]+$/.test(q)) out.push({ create: q });
    // The current branch first; the rest by when they last changed.
    out.push(...local.filter(b => b.current && hit(b)), ...local.filter(b => !b.current && hit(b)));
    // A remote branch already checked out locally under the same name is that local branch.
    out.push(...all.filter(b => b.remote && !names.has(b.name.slice(b.name.indexOf("/") + 1)) && hit(b)));
    return out;
  }

  choose(item, cx) {
    if (!item || this.busy) return;
    const { root, on } = props();
    const args = item.create ? ["switch", "-c", item.create]
      : item.remote ? ["switch", "--track", item.name]
      : item.current ? null : ["switch", item.name];
    if (!args) { closeOverlay(props().overlay); return; }
    this.busy = item.create ?? item.name;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await gitDo(root, on, args);
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e).replace(/^error: /, "").split("\n").slice(0, 4).join("\n");
        this.busy = null;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme(), l = look(t);
    const items = this.items();
    this.at = Math.min(this.at, Math.max(0, items.length - 1));
    const firstRemote = items.findIndex(b => b.remote);
    const firstLocal = items.findIndex(b => !b.create && !b.remote);
    const rows = [];
    items.forEach((b, i) => {
      if (i === firstLocal) rows.push(div().px(9).pt(6).pb(2).text_size(11).text_color(l.hint).child("Branches"));
      if (i === firstRemote) rows.push(div().px(9).pt(8).pb(2).text_size(11).text_color(l.hint).child("Remote branches"));
      const name = b.create ? `Create branch “${b.create}”` : b.name;
      rows.push(h_flex().id(`br-${i}`).h(30).flex_none().px(9).gap(9).rounded(9).items_center().cursor_pointer()
        .text_color(l.text).when(i === this.at, el => el.bg(l.selected)).hover(s => s.bg(l.hover))
        .on_click((_e, cx) => { this.at = i; this.choose(b, cx); })
        .child(svg(I(b.create ? "plus" : "git-branch")).size(13).flex_none().text_color(l.icon))
        .child(div().flex_1().min_w(0).truncate().when(Boolean(b.current), el => el.font_medium()).child(name))
        .when(this.busy && (b.create ?? b.name) === this.busy, el => el.child(spinner(t, 12)))
        .when(!this.busy && Boolean(b.track), el => el.child(div().flex_none().text_size(11).text_color(l.hint).child(b.track.replace(/[[\]]/g, ""))))
        .when(!b.create && !b.track, el => el.child(div().flex_none().text_size(11).text_color(l.hint).child(b.current ? "current" : shortTime(b.date)))));
    });
    // The card hugs its rows; the rest of the overlay is see-through and closes it like a click outside.
    const card = (props()?.centered ? riseIn : popIn)(v_flex(), this.entrance).id("branches-card").w_full().max_h_full().p(5).gap(4).rounded(14).bg(l.panel).border_1().border_color(l.line).text_size(12.8)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    return div().id("branches").size_full().on_mouse_down("left", () => closeOverlay(props().overlay)).child(card
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "down") this.at = Math.min(items.length - 1, this.at + 1);
        else if (e.key === "up") this.at = Math.max(0, this.at - 1);
        else return;
        this.scroll.scroll_to_item(this.at + (this.at >= firstLocal && firstLocal >= 0 ? 1 : 0) + (this.at >= firstRemote && firstRemote >= 0 ? 1 : 0));
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(34).flex_none().px(9).gap(8).items_center().rounded(9).bg(settingsInput(t))
        .child(svg(I("git-branch")).size(14).flex_none().text_color(l.icon))
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(l.text)))
      .when(Boolean(this.error), el => el.child(div().mx(4).px(8).py(6).rounded(8).bg(`${t.ansi1}22`).text_size(11.5).text_color(l.text).child(this.error)))
      .child(v_flex().id("branch-list").flex_shrink(1).min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).children(rows)
        .when(this.branches === null, el => el.child(h_flex().p(10).gap(8).items_center().text_color(l.hint).child(spinner(t)).child("Loading branches…")))
        .when(this.branches !== null && !items.length, el => el.child(div().p(10).text_color(l.hint).child("No branch matches")))));
  }
}

const settingsInput = t => look(t).hover;
