import { View, div, svg, image, PathBuilder } from "gpui-kit";
import { panelGrip, panelTitle, isCollapsed, collapsedPanel, isWide, rows, panelFade } from "./grip.js";
import { v_flex, h_flex } from "gpui-base";
import { exec, home, theme, window, settings, checking, notify } from "herdr";

const PROVIDERS = [
  ["claude", "Claude Code", "icons/claude.svg"],
  ["codex", "Codex", "icons/codex.svg"],
  ["agy", "Antigravity", "icons/antigravity.svg"],
];

const barColor = (t, pct) => (pct >= 90 ? t.blocked : t.muted);
const pctColor = (t, pct) => (pct >= 90 ? t.blocked : t.foreground);
const pctText = (w) => (w.pct == null ? "??" : `${Math.round(Math.max(0, Math.min(100, w.pct)))}%`);
// Shared limits first, shortest first; limits for one model or model group last.
const isExtra = (w) => Boolean(w.scope?.model) || w.scope?.group === "Claude and GPT models";
const windowsOf = (a) => (a.windows?.length
  ? [...a.windows].sort((x, y) => isExtra(x) - isExtra(y) || (x.durationS ?? 0) - (y.durationS ?? 0))
  : [{ label: "??", pct: null }]);

const AGY_GROUPS = { "Gemini Models": "", "Claude and GPT models": "GPT " };

const durationLabel = (w) => {
  const s = w.durationS;
  if (!s) return String(w.id ?? "").split("/").pop().replace(/^weekly$/, "7d");
  return s % 86400 === 0 ? `${s / 86400}d` : `${Math.round(s / 3600)}h`;
};

const windowLabel = (w) => {
  const group = AGY_GROUPS[w.scope?.group];
  if (group !== undefined) return `${group}${durationLabel(w)}`;
  return (w.label ?? w.id) + (typeof w.scope === "string" ? ` ${w.scope}` : "");
};

export default class CcswapWatch extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.barWidths = {};
    this.pending = null;
    if (checking()) return;
    // ccswap costs ~150 ms of CPU a run and usage moves slowly: once a minute, while the window is in front.
    cx.timer.every(60000, (cx) => {
      if (window()?.visible !== false && window()?.active !== false) this.refresh(cx);
    });
    this.refresh(cx);
  }

  refresh(cx, manual = false) {
    if (this.refreshing) return;
    this.refreshing = true;
    if (manual) cx.notify();
    cx.spawn(async (cx) => {
      const before = `${this.raw}|${this.error}`;
      try {
        const r = await exec(`${home()}/.local/bin/ccswap`, ["list", "--json"], { timeout: 20000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `ccswap list exited with ${r.code}`);
        if (r.stdout !== this.raw) this.data = JSON.parse(r.stdout);
        this.raw = r.stdout;
        this.error = null;
      } catch (e) {
        this.error = /ENOENT|not found|No such file/i.test(String(e?.message ?? e))
          ? "Not set up: install ccswap at ~/.local/bin/ccswap (see the herdr-config README)"
          : String(e?.message ?? e);
      } finally {
        this.refreshing = false;
      }
      if (manual || `${this.raw}|${this.error}` !== before) cx.notify();
    });
  }

  switchTo(provider, number, cx) {
    const args = provider === "claude" ? ["switch", String(number)] : [provider, "switch", String(number)];
    cx.spawn(async (cx) => {
      let failed = null;
      try {
        const r = await exec(`${home()}/.local/bin/ccswap`, args, { timeout: 20000 });
        if (r.code !== 0) failed = (r.stderr || r.stdout).trim() || `ccswap switch exited with ${r.code}`;
      } catch (e) {
        failed = String(e?.message ?? e);
      }
      if (failed) notify({ title: "Couldn't switch account", body: failed, level: "error" });
      this.refresh(cx);
    });
  }

  track(t, key, w, height) {
    const width = this.barWidths[key] ?? 0;
    const pct = Math.max(0, Math.min(100, w.pct ?? 0));
    return div().id(`track-${key}`).relative().flex_1().min_w(0).h(height).rounded(height / 2).bg(t.raised)
      .on_size_change((size, cx) => {
        const next = Math.round(size.width / settings().zoom);
        if (next > 0 && next !== this.barWidths[key]) {
          this.barWidths[key] = next;
          cx.notify();
        }
      })
      .when(w.pct != null && pct > 0, (el) =>
        el.child(div().absolute().top(0).left(0).h(height).rounded(height / 2).w(Math.round((width * pct) / 100)).bg(barColor(t, pct))));
  }

  logo(icon, size) {
    return div().size(size).flex_none().child(image(icon).size(size));
  }

  confirmButtons(t, provider, a) {
    const id = `${provider}-${a.number}`;
    const button = (name, label, color, action) =>
      div().id(`${name}-${id}`).flex_none().px(8).py(2).rounded(5).text_size(11).text_color(color)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
        .child(label);
    return [
      button("cancel", "Cancel", t.muted, (cx) => { this.pending = null; cx.notify(); }),
      button("switch", "Switch", t.foreground, (cx) => { this.pending = null; this.switchTo(provider, a.number, cx); }),
    ];
  }

  // The logo, the whole email and the plan; an account that isn't in use is grey.
  heading(t, { key, title, icon, a }) {
    const confirming = this.pending === `${key}-${a.number}`;
    return h_flex().h(20).gap(8).items_center().text_size(12)
      .child(this.logo(icon, 16))
      .child(div().flex_1().min_w(0).truncate().text_color(a.active ? t.foreground : t.muted).child(a.email ?? `#${a.number}`))
      .when(confirming, (el) => el.children(this.confirmButtons(t, key, a)))
      .when(!confirming, (el) => el.child(div().flex_none().text_color(t.dim).child(a.plan?.label ?? title)));
  }

  // An account's clickable box; a click on one not in use asks to switch to it.
  accountBox(t, { key, a }) {
    const id = `${key}-${a.number}`;
    return v_flex().id(`acct-${id}`).flex_none().px(6).py(4).rounded(8)
      .when(!a.active, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.ask(id, a, cx));
  }

  // Narrow: the heading, then every usage window side by side.
  accountColumns(t, x) {
    return this.accountBox(t, x).gap(5)
      .child(this.heading(t, x))
      .child(h_flex().gap(12).children(windowsOf(x.a).map((w, i) => v_flex().flex_1().min_w(0).gap(4)
        .child(h_flex().text_size(11).whitespace_nowrap()
          .child(div().text_color(t.muted).child(windowLabel(w)))
          .child(div().flex_1())
          .child(div().text_color(pctColor(t, w.pct ?? 0)).child(pctText(w))))
        .child(h_flex().h(4).child(this.track(t, `${x.key}-${x.a.number}-${w.id ?? i}`, w, 4)))
        .child(div().h(14).text_size(10.5).whitespace_nowrap().text_color(t.dim).child(w.countdown ?? "")))));
  }

  ring(t, w, size, stroke) {
    const pct = Math.max(0, Math.min(100, w.pct ?? 0));
    const r = ((size / 2 - stroke / 2) / size) * 100;
    const point = (deg) => {
      const a = (deg * Math.PI) / 180;
      return [`${50 + r * Math.sin(a)}%`, `${50 - r * Math.cos(a)}%`];
    };
    const arc = (sweep) => {
      const p = PathBuilder.stroke(stroke).move_to(...point(0));
      if (sweep >= 359.9) return p.arc_to(`${r}%`, `${r}%`, 0, false, true, ...point(180)).arc_to(`${r}%`, `${r}%`, 0, false, true, ...point(359.99)).build();
      return p.arc_to(`${r}%`, `${r}%`, 0, sweep > 180, true, ...point(sweep)).build();
    };
    const paint = (path, c) => globalThis.window.paint_path(path, c).absolute().top(0).left(0).size_full();
    return div().relative().size(size).flex_none()
      .child(paint(arc(360), t.raised))
      .when(pct > 0.5, (el) => el.child(paint(arc(pct * 3.6), barColor(t, pct))));
  }

  // Wide: one usage window as a ring with its percentage inside.
  gauge(t, w) {
    return v_flex().items_center().gap(4).flex_1().min_w(0)
      .child(this.ring(t, w, 64, 6)
        .child(v_flex().absolute().inset_0().items_center().justify_center()
          .child(div().text_size(14).font_semibold().text_color(pctColor(t, w.pct ?? 0)).child(pctText(w)))))
      .child(div().text_size(11).whitespace_nowrap().text_color(t.muted).child(windowLabel(w)))
      .child(div().text_size(10.5).whitespace_nowrap().text_color(t.dim).child(w.countdown ?? " "));
  }

  // Wide: an account as a tile, its windows as rings. A click asks to switch, as in the list.
  accountTile(t, { key: provider, title, icon, a }) {
    const id = `${provider}-${a.number}`;
    const confirming = this.pending === id;
    return v_flex().id(`tile-${id}`).flex_1().min_w(0).gap(12).p(14).rounded(12)
      .bg(t.canvas)
      .when(!a.active, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.ask(id, a, cx))
      .child(h_flex().h(20).gap(6).items_center().text_size(11)
        .child(this.logo(icon, 16))
        .child(div().text_color(t.muted).child(title))
        .child(div().text_color(t.dim).child(`#${a.number}`))
        .child(div().flex_1())
        .when(Boolean(a.plan?.label), (el) => el.child(div().text_color(t.dim).child(a.plan.label))))
      .child(h_flex().gap(8).items_center().min_w(0)
        .child(div().size(7).flex_none().rounded(4).when(a.active, (el) => el.bg(t.foreground)).when(!a.active, (el) => el.border_1().border_color(t.dim)))
        .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(a.email ?? ""))
        .when(confirming, (el) => el.child(div().flex_1())
          .children(this.confirmButtons(t, provider, a))))
      .child(h_flex().gap(4).items_start().children(windowsOf(a).map((w) => this.gauge(t, w))));
  }

  ask(id, a, cx) {
    if (a.active) return;
    this.pending = id;
    cx.timer.after(5000, (cx) => {
      if (this.pending !== id) return;
      this.pending = null;
      cx.notify();
    });
    cx.notify();
  }

  render(cx) {
    return panelFade(this, "accounts", this.body(), cx);
  }

  body() {
    const t = theme();
    if (isCollapsed("accounts")) return collapsedPanel(this, "accounts", "Accounts", t);
    const all = PROVIDERS.flatMap(([key, title, icon]) => (this.data?.[key]?.accounts ?? []).map((a) => ({ key, title, icon, a })));
    const sections = [];
    if (isWide(this)) {
      // Wide: every provider's accounts in one grid of tiles, at least 260 points each.
      const tiles = all.map((x) => this.accountTile(t, x));
      const columns = Math.max(1, Math.min(tiles.length, Math.floor(((this.panelWidth ?? 0) - 24) / 260)));
      sections.push(v_flex().gap(10).children(rows(tiles, columns).map((row) => h_flex().gap(10).items_stretch()
        .children(row)
        .children(Array.from({ length: columns - row.length }, () => div().flex_1())))));
    } else {
      sections.push(v_flex().gap(4).children(all.map((x) => this.accountColumns(t, x))));
    }

    return v_flex().relative().size_full().px(12).pb(12)
      .child(h_flex().h(32).flex_none().px(2).items_center()
        .child(panelTitle("accounts", "Accounts", t))
        .child(div().flex_1())
        .child(div().id("accounts-reload").size(22).flex().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.refresh(cx, true))
          .tooltip("Refresh")
          .child(this.refreshing ? svg("mods/workspace-chrome/spinner.svg").size(12).spin(900) : svg("mods/hexxt-files/i/refresh-cw.svg").size(13))))
      .when(this.error, (el) => el.child(div().text_size(12).text_color(this.error.startsWith("Not set up") ? t.dim : t.blocked).child(this.error)))
      .when(!this.data && !this.error, (el) => el.child(div().text_size(12).text_color(t.dim).child("Loading…")))
      .child(v_flex().id("ccswap-list").flex_1().min_h(0).pt(2).overflow_y_scroll().children(sections))
      .child(panelGrip(this, "accounts", t));
  }
}
