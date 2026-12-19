import { View, div, svg, PathBuilder } from "gpui-kit";
import { panelGrip, panelTitle, isCollapsed, collapsedPanel, isWide, rows, panelFade } from "./grip.js";
import { v_flex, h_flex } from "gpui-base";
import { exec, home, theme, window, settings, checking, notify } from "herdr";
const PROVIDERS = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["agy", "Antigravity"],
];

const barColor = (t, pct) => (pct >= 90 ? t.blocked : t.muted);
const pctColor = (t, pct) => (pct >= 90 ? t.blocked : t.foreground);
const pctText = (w) => (w.pct == null ? "??" : `${Math.round(Math.max(0, Math.min(100, w.pct)))}%`);
const windowsOf = (a) => (a.windows?.length ? a.windows : [{ label: "??", pct: null }]);
const busiest = (windows) => windows.reduce((m, w) => ((w.pct ?? -1) > (m.pct ?? -1) ? w : m));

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

  // The right-hand columns every row shares: percentage and reset countdown.
  tail(t, w) {
    return [
      div().w(36).flex_none().whitespace_nowrap().text_right().text_color(pctColor(t, w.pct ?? 0)).child(pctText(w)),
      div().w(56).flex_none().whitespace_nowrap().text_right().text_color(t.dim).child(w.countdown ?? ""),
    ];
  }

  // The active account: its email, then one row per window.
  hero(t, { key, a }) {
    return v_flex().gap(2).px(6).text_size(12)
      .child(h_flex().h(24).gap(6).items_center()
        .child(div().min_w(0).truncate().text_color(t.foreground).child(a.email ?? `#${a.number}`))
        .child(div().flex_1())
        .when(Boolean(a.plan?.label), (el) => el.child(div().flex_none().text_color(t.dim).child(a.plan.label))))
      .children(windowsOf(a).map((w, i) => h_flex().h(22).gap(8).items_center()
        .child(div().w(40).flex_none().whitespace_nowrap().text_color(t.dim).child(windowLabel(w)))
        .child(this.track(t, `hero-${key}-${a.number}-${w.id ?? i}`, w, 4))
        .children(this.tail(t, w))));
  }

  // Any other account on one line, by its busiest window; a click asks to switch to it.
  otherRow(t, { key, title, a }, heroKey) {
    const id = `${key}-${a.number}`;
    const confirming = this.pending === id;
    const top = busiest(windowsOf(a));
    const button = (name, label, color, action) =>
      div().id(`${name}-${id}`).px(8).py(2).rounded(5).text_size(11).text_color(color)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
        .child(label);
    return h_flex().id(`acct-${id}`).h(28).px(6).gap(8).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.ask(id, a, cx))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(a.email ?? `#${a.number}`))
      .when(key !== heroKey, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(title)))
      .when(confirming, (el) => el
        .child(button("cancel", "Cancel", t.muted, (cx) => { this.pending = null; cx.notify(); }))
        .child(button("switch", "Switch", t.foreground, (cx) => { this.pending = null; this.switchTo(key, a.number, cx); })))
      .when(!confirming, (el) => el
        .child(div().flex_none().text_size(12).text_color(t.dim).child(windowLabel(top)))
        .child(this.track(t, `row-${id}`, top, 4).w(48).flex_none())
        .children(this.tail(t, top).map((el) => el.text_size(12))));
  }

  // Wide: one usage window as a ring.
  gauge(t, w, size = 64, stroke = 6) {
    const unknown = w.pct == null;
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
    return v_flex().items_center().gap(4).flex_1().min_w(0)
      .child(div().relative().size(size).flex_none()
        .child(paint(arc(360), t.raised))
        .when(!unknown && pct > 0.5, (el) => el.child(paint(arc(pct * 3.6), barColor(t, pct))))
        .child(v_flex().absolute().inset_0().items_center().justify_center()
          .child(div().text_size(14).font_semibold().text_color(pctColor(t, pct)).child(pctText(w)))))
      .child(div().text_size(11).whitespace_nowrap().text_color(t.muted).child(windowLabel(w)))
      .child(div().text_size(10.5).whitespace_nowrap().text_color(t.dim).child(w.countdown ?? " "));
  }

  // Wide: an account as a tile, its windows as rings. A click asks to switch, as in the list.
  accountTile(t, provider, providerName, a) {
    const id = `${provider}-${a.number}`;
    const confirming = this.pending === id;
    const windows = a.windows?.length ? a.windows : [{ label: "??", pct: null }];
    const button = (name, label, color, action) =>
      div().id(`${name}-${id}`).px(8).py(2).rounded(5).text_size(11).text_color(color)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
        .child(label);
    return v_flex().id(`tile-${id}`).flex_1().min_w(0).gap(12).p(14).rounded(12)
      .bg(t.canvas)
      .when(!a.active, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.ask(id, a, cx))
      .child(h_flex().h(20).gap(6).items_center().text_size(11)
        .child(div().text_color(t.muted).child(providerName))
        .child(div().text_color(t.dim).child(`#${a.number}`))
        .child(div().flex_1())
        .when(Boolean(a.plan?.label), (el) => el.child(div().text_color(t.dim).child(a.plan.label))))
      .child(h_flex().gap(8).items_center().min_w(0)
        .child(div().size(7).flex_none().rounded(4).when(a.active, (el) => el.bg(t.foreground)).when(!a.active, (el) => el.border_1().border_color(t.dim)))
        .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(a.email ?? ""))
        .when(confirming, (el) => el.child(div().flex_1())
          .child(button("cancel", "Cancel", t.muted, (cx) => { this.pending = null; cx.notify(); }))
          .child(button("switch", "Switch", t.foreground, (cx) => { this.pending = null; this.switchTo(provider, a.number, cx); }))))
      .child(h_flex().gap(4).items_start().children(windows.map((w) => this.gauge(t, w))));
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
    const sections = [];
    if (isWide(this)) {
      // Wide: every provider's accounts in one grid of tiles, at least 260 points each.
      const tiles = PROVIDERS.flatMap(([key, title]) => (this.data?.[key]?.accounts ?? []).map((a) => this.accountTile(t, key, title, a)));
      const columns = Math.max(1, Math.min(tiles.length, Math.floor(((this.panelWidth ?? 0) - 24) / 260)));
      sections.push(v_flex().gap(10).children(rows(tiles, columns).map((row) => h_flex().gap(10).items_stretch()
        .children(row)
        .children(Array.from({ length: columns - row.length }, () => div().flex_1())))));
    } else {
      const all = PROVIDERS.flatMap(([key, title]) => (this.data?.[key]?.accounts ?? []).map((a) => ({ key, title, a })));
      const hero = all.find((x) => x.a.active) ?? all[0];
      const others = all.filter((x) => x !== hero);
      if (hero) sections.push(this.hero(t, hero));
      if (others.length) sections.push(v_flex().gap(2)
        .child(div().h(1).mx(6).mb(6).bg(t.border))
        .children(others.map((x) => this.otherRow(t, x, hero.key))));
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
      .child(v_flex().id("ccswap-list").flex_1().gap(14).pt(4).overflow_y_scrollbar().children(sections))
      .child(panelGrip(this, "accounts", t));
  }
}
