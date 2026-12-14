// Go to a tab (⌘K): a copy of the shipped picker, drawn as the near-black card of Quick Open and the palette,
// with agents' titles for tabs nobody named. Spaces with
// something that needs you come first, quiet spaces (no agent running)
// fold into "earlier". Type to filter, ↑/↓ and Enter to go, ctrl+d to close
// a tab, Esc to leave. Last rows: new work (a tab here, a space on this
// computer or on each connected machine).

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { agents, spaces, terminals, run, hc, theme, settings, props, closeOverlay, openOverlay, shared, setShared } from "herdr";
import { Entrance, popIn } from "./motion.js";
import { prepare, fuzzyMatch } from "./fuzzy.js";

const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Space colors, kept by space id in shared "space.colors": a theme
// color name ("ansi6") or a picked #rrggbb. A space seen without one gets
// the theme color fewest spaces use, once; every mod does the same in the
// same order, so they agree, and adding or renaming spaces moves nothing.
const PROJECT_COLORS = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
function spaceColors() {
  const ids = new Set(spaces().map((p) => p.id));
  const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
  for (const p of spaces()) {
    if (kept[p.id] || p.name === "~") continue;
    const uses = (c) => Object.values(kept).filter((v) => v === c).length;
    kept[p.id] = PROJECT_COLORS.reduce((best, c) => (uses(c) < uses(best) ? c : best));
    changed = true;
  }
  if (changed) setShared("space.colors", kept);
  return kept;
}
function spaceColor(t, p) {
  if (p.name === "~") return t.dim;
  const c = spaceColors()[p.id] ?? PROJECT_COLORS[0];
  return c.startsWith("#") ? c : (MARK[c] ?? t[c]);
}

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

// As in hexxt-tabs: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named ("1", or after its program) shows its agent's live title, as the tab row does;
// a name the person gave stays.
export function tabLabel(tab, lead) {
  const prog = lead?.program?.name;
  if (tab.named && tab.name !== prog) return tab.name;
  const live = clean(lead?.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = lead?.program?.agent && live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return telling ? live : prog ?? tab.name;
}

// The near-black card of Quick Open, the menus and Settings.
function look(t) {
  return settings().dark
    ? { panel: "#050505", line: "#ffffff12", selected: "#ffffff12", hover: "#ffffff0f", field: "#ffffff0f", text: "#e5e5e5", icon: "#8b8b8b", hint: "#6b6b6b" }
    : { panel: t.popover, line: t.border, selected: t.selected, hover: t.hover, field: t.hover, text: t.foreground, icon: t.muted, hint: t.dim };
}

export default class Picker extends View {
  init(_props, cx) {
    // mod.open (⌘K) and the space chip open this in a frame: reopen it frameless, over the whole window.
    if (!props()?.card && props()?.overlay) {
      closeOverlay(props().overlay);
      openOverlay({ mod: "hexxt-picker", kind: "popup", frame: "none", width: 1, height: 1, at: { x: 0, y: 0 }, props: { card: true } });
      this.gone = true;
      return;
    }
    this.list = ScrollHandle.new();
    this.filter = "";
    this.input = InputState.new({ placeholder: "Go to a tab, space or agent…" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = this.filter ? Math.max(0, this.rows().filter(r => r.kind !== "head").findIndex(r => r.kind === "ctx")) : 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.go(this.rows().filter(r => r.kind !== "head")[this.at], cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.at = null;
    this.scroll = 0;
    this.showEarlier = false;
    this.machines = [];
    this.entrance = new Entrance(cx);
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => m.state === "connected" && !m.temporary).map((m) => m.name);
      } catch {}
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  rows() {
    const f = this.filter.trim();
    const q = prepare(f);
    const all = agents();
    const live = terminals().filter((x) => x.state === "live");
    const teamOf = (addrs) => {
      let n = 0;
      const walk = (a) => live.filter((x) => x.parent === a).forEach((k) => (n++, walk(k.address)));
      addrs.forEach(walk);
      return n;
    };
    const groups = spaces().map((w) => {
      const ctxs = w.tabs
        .map((ctx) => {
          const mine = all.filter((a) => a.tab === ctx.id);
          const c = { w, ctx, mine, label: tabLabel(ctx, mine[0]), team: teamOf(mine.map((a) => a.address)) };
          if (!f) return c;
          // The tab's label first, so its matched letters can be lit; then the space, tab and agents' names.
          const m = fuzzyMatch(q, [c.label, w.name, ctx.name, ...mine.map((a) => a.program?.name ?? "")].join("  "));
          return m && { ...c, score: m.score, hits: m.positions.filter((i) => i < c.label.length) };
        })
        .filter(Boolean)
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
      return { w, ctxs, best: ctxs[0]?.score ?? -Infinity };
    });
    const out = [];
    const add = (p) => {
      out.push({ kind: "head", w: p.w });
      for (const c of p.ctxs) out.push({ kind: "ctx", ...c });
    };
    if (f) {
      // While typing: spaces in order of their best match, quiet ones included.
      groups.filter((p) => p.ctxs.length).sort((a, b) => b.best - a.best).forEach(add);
    } else {
      const busy = groups.filter((p) => p.w.status && p.ctxs.length);
      const quiet = groups.filter((p) => !p.w.status && p.ctxs.length);
      busy.sort((a, b) => (b.w.status === "blocked") - (a.w.status === "blocked"));
      busy.forEach(add);
      if (quiet.length) {
        out.push({ kind: "earlier", count: quiet.length });
        if (this.showEarlier) quiet.forEach(add);
      }
    }
    out.push({ kind: "new" });
    out.push({ kind: "space", machine: null });
    for (const m of this.machines) out.push({ kind: "space", machine: m });
    return out;
  }

  go(r, cx) {
    if (!r) return;
    if (r.kind === "earlier") {
      this.at = this.rows().filter(r => r.kind !== "head").findIndex(r => r.kind === "earlier");
      this.showEarlier = !this.showEarlier;
      this.input.focus();
      cx.notify();
      return;
    }
    this.close();
    if (r.kind === "ctx") run("tab.select", { id: r.ctx.id });
    else if (r.kind === "new") run("tab.new");
    else if (r.kind === "space") run("space.new", { machine: r.machine ?? "" });
  }

  // The tab's label with the letters a search matched picked out.
  label(l, text, hits, here) {
    const plain = div().flex_1().min_w(0).truncate().text_color(l.text).when(here, (d) => d.font_medium());
    if (!hits?.length) return plain.child(text);
    const lit = new Set(hits), parts = [];
    for (let i = 0; i < text.length;) {
      let j = i;
      while (j < text.length && lit.has(j) === lit.has(i)) j++;
      parts.push(div().flex_none().when(lit.has(i), (d) => d.font_semibold()).child(text.slice(i, j).replace(/ /g, " ")));
      i = j;
    }
    return h_flex().flex_1().min_w(0).overflow_hidden().text_color(l.text).children(parts);
  }

  glyph(t, st) {
    if (st === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    // Drawn dots, as the sidebar's: a ring when idle, filled for a status, a faint speck for a plain tab.
    const size = st ? 7 : 3;
    const dot = div().size(size).rounded(size);
    return h_flex().w(12).flex_none().justify_center()
      .child(st === "idle" ? dot.border_1().border_color(t.dim) : dot.bg(st ? (t[st] ?? t.dim) : "#ffffff30"));
  }

  render(cx) {
    if (this.gone) return div();
    const t = theme(), l = look(t);
    const rows = this.rows();
    const pickable = rows.filter((r) => r.kind !== "head");
    // Opens on where you are.
    if (this.at === null) this.at = Math.max(0, pickable.findIndex((r) => r.kind === "ctx" && r.w.active && r.ctx.active));
    this.at = Math.max(0, Math.min(this.at, pickable.length - 1));
    const sel = pickable[this.at];

    const row = (r) => {
      if (r.kind === "head") {
        return h_flex().h(28).flex_none().px(10).pt(6).gap(8).items_center().text_size(11.5).text_color(l.hint)
          // The sidebar's logo for the space (it shares them in "space.logos"), else the letter tile.
          .child(shared("space.logos")?.[r.w.id]
            ? image(shared("space.logos")[r.w.id]).size(16).rounded(4).flex_none()
            : h_flex().size(16).flex_none().rounded(4).bg(spaceColor(t, r.w)).items_center().justify_center().text_size(9.5).font_bold().text_color("#ffffff").child(spaceAvatar(r.w.name)))
          .child(div().min_w(0).truncate().child(r.w.name));
      }
      const on = r === sel;
      const base = (id) => h_flex().id(id).h(32).flex_none().px(10).gap(10).rounded(9).items_center().cursor_pointer()
        .when(on, (el) => el.bg(l.selected)).hover((s) => s.bg(on ? l.selected : l.hover))
        .on_click((_e, cx) => this.go(r, cx));
      if (r.kind === "earlier") {
        return base("pk-earlier").text_color(l.hint)
          .child(svg(`mods/hexxt-files/i/${this.showEarlier ? "chevron-down" : "chevron-right"}.svg`).size(12).flex_none().text_color(l.icon))
          .child(`${r.count} quiet space${r.count > 1 ? "s" : ""}`);
      }
      if (r.kind === "new" || r.kind === "space") {
        const label = r.kind === "new" ? "New tab" : r.machine ? `New space on ${r.machine}` : "New space";
        return base(r.kind === "new" ? "pk-new" : `pk-space-${r.machine ?? "here"}`).text_color(l.icon)
          .child(svg("mods/hexxt-files/i/plus.svg").size(13).flex_none())
          .child(label);
      }
      const who = r.mine.map((a) => a.program?.name ?? "agent").join(" · ");
      const here = r.w.active && r.ctx.active;
      return base(`pk-${r.ctx.id}`)
        .child(this.glyph(t, r.ctx.status))
        .child(this.label(l, r.label, r.hits, here))
        .when(r.ctx.status === "blocked", (el) => el.child(div().flex_none().text_size(11).text_color(t.blocked).child("needs you")))
        .when(r.ctx.status === "done", (el) => el.child(div().flex_none().text_size(11).text_color(t.done).child("finished")))
        .when(Boolean(who), (el) => el.child(div().flex_none().text_size(11).text_color(l.hint).child(who + (r.team ? `  +${r.team}` : ""))));
    };

    const card = popIn(v_flex(), this.entrance).id("picker-card").w(620).max_h(480).flex_none().p(6).gap(4).rounded(14).bg(l.panel).border_1().border_color(l.line).shadow_lg()
      .text_size(13)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().h(36).flex_none().px(10).gap(9).items_center().rounded(9).bg(l.field)
        .child(svg("mods/hexxt-files/i/search.svg").size(14).flex_none().text_color(l.icon))
        .child(Input.new(this.input).flex_1().h_full().text_size(13.5).text_color(l.text)))
      .child(v_flex().id("pk-list").flex_shrink(1).min_h(0).overflow_y_scrollbar().track_scroll(this.list).children(rows.map(row)));

    return div().id("picker").size_full().flex().flex_col().items_center().pt(64)
      .track_focus(this.handle)
      .on_mouse_down("left", () => this.close())
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down") this.at = Math.min(this.at + 1, pickable.length - 1);
        else if (k === "up") this.at = Math.max(this.at - 1, 0);
        else if (k === "d" && e.modifiers.control) {
          // Through the tab row's close, which asks before dropping unsaved edits or a running program.
          if (sel?.kind === "ctx") {
            this.close();
            setShared("tab.close-request", sel.ctx.id);
            run("hexxt-tabs.close");
          }
        } else return;
        this.list.scroll_to_item(rows.indexOf(pickable[this.at]));
        cx.stop_propagation();
        cx.notify();
      })
      .child(card);
  }
}
