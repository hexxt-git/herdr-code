// Calories, macros and meals from the meal tracker bot's read-only API, by day or by week (click the date).
// The URL and key live in ~/.config/meal-tracker/api.json: { "url": ".../telegram-webhook/api", "key": "mt_..." }.
// Days are cached by date in localStorage, so a day seen once shows at once, even after a restart.
import { View, div, svg, PathBuilder } from "gpui-kit";
import { panelGrip, panelTitle, isCollapsed, collapsedPanel, isWide, rows, panelFade } from "./grip.js";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { home, readTextFile, theme, window, settings, checking, shared } from "herdr";

const REFRESH_MS = 5 * 60_000;
const MAX_DAYS_AGO = 30;
const DAY_MS = 86_400_000;
// The bot can still change meals logged in the last 24 hours, so today and yesterday go stale quickly.
const STALE_RECENT_MS = 60_000;
const STALE_OLD_MS = 30 * 60_000;
const CONFIG = () => `${home()}/.config/meal-tracker/api.json`;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MACROS = [["p", "Protein", "protein_g"], ["c", "Carbs", "carbs_g"], ["f", "Fat", "fat_g"]];
// Hex alpha appended to the theme foreground: one grey per macro ring, fading inward.
const MACRO_ALPHA = ["c0", "8a", "55"];
const RING_SIZE = 108;

const num = (n) => Math.round(n).toLocaleString("en-US");
const grams = (n) => `${Math.round(n)}g`;
const shiftDate = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

export default class Meals extends View {
  init(_props, cx) {
    this.view = "day";
    this.daysAgo = 0;
    this.error = null;
    this.loading = false;
    this.failedAt = 0;
    this.open = new Set();
    this.widths = {};
    this.offset = Number(localStorage.getItem("offset") ?? 0);
    this.days = {};
    try { this.days = JSON.parse(localStorage.getItem("days") ?? "{}"); } catch {}
    if (checking()) return;
    cx.timer.every(REFRESH_MS, (cx) => {
      if (window()?.visible !== false) cx.notify();
    });
    this.ensure(cx, [0, 6]);
  }

  today() {
    return new Date(Date.now() + this.offset * 60_000).toISOString().slice(0, 10);
  }

  dateFor(n) {
    return shiftDate(this.today(), -n);
  }

  // Days ago (newest, oldest) of the Sun–Sat week holding the selected day; the newest can be in the future.
  weekRange() {
    const sunday = this.daysAgo + weekday(this.dateFor(this.daysAgo));
    return [sunday - 6, sunday];
  }

  stale(n) {
    const entry = this.days[this.dateFor(n)];
    if (!entry) return true;
    return Date.now() - entry.at > (n <= 1 ? STALE_RECENT_MS : STALE_OLD_MS);
  }

  // Fetches days ago `from`..`to` if any are missing or stale; a missing day pulls in a whole week from there.
  ensure(cx, [from, to], force = false) {
    from = Math.max(0, from);
    to = Math.min(MAX_DAYS_AGO, to);
    if (this.loading || from > to) return;
    const wanted = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const missing = wanted.some((n) => !this.days[this.dateFor(n)]);
    if (!force && (!wanted.some((n) => this.stale(n)) || Date.now() - this.failedAt < STALE_RECENT_MS)) return;
    if (missing) to = Math.min(MAX_DAYS_AGO, Math.max(to, from + 6));
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(CONFIG()).catch(() => null);
        const conf = text ? JSON.parse(text) : null;
        if (!conf?.url || !conf?.key) {
          this.unset = true;
          this.error = null;
          return;
        }
        this.unset = false;
        const r = await fetch(`${conf.url}/days?days_ago=${from}&count=${to - from + 1}`, { headers: { authorization: `Bearer ${conf.key}` } });
        const body = await r.json().catch(() => null);
        if (!r.ok) {
          this.error = r.status === 401 ? "Key not accepted: make a new one in the bot" : r.status === 429 ? "Rate limited, try again later" : body?.error ?? `HTTP ${r.status}`;
          return;
        }
        const at = Date.now();
        for (const day of body.days) this.days[day.date] = { at, day };
        this.offset = body.days[0]?.offset_minutes ?? this.offset;
        this.error = null;
        this.save();
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.failedAt = this.error ? Date.now() : 0;
        this.loading = false;
        cx.notify();
      }
    });
  }

  save() {
    const keep = this.dateFor(MAX_DAYS_AGO + 7);
    for (const date of Object.keys(this.days)) if (date < keep) delete this.days[date];
    localStorage.setItem("days", JSON.stringify(this.days));
    localStorage.setItem("offset", String(this.offset));
  }

  shown() {
    return this.view === "week" ? this.weekRange() : [this.daysAgo, this.daysAgo];
  }

  go(cx, delta) {
    const step = this.view === "week" ? 7 : 1;
    this.daysAgo = Math.min(MAX_DAYS_AGO, Math.max(0, this.daysAgo + delta * step));
    cx.notify();
  }

  // Past a goal: a miss on a cut or at maintenance, the point of a bulk. Extra protein is never a miss.
  overColor(t, objective, key, color) {
    if (key === "p") return color;
    return objective === "gain" ? t.accent : t.blocked;
  }

  bar(t, key, value, goal, color, height) {
    const width = this.widths[key] ?? 0;
    const ratio = goal > 0 ? Math.min(1, value / goal) : 0;
    return div().id(`bar-${key}`).flex_1().min_w(0).h(height).rounded(height / 2).bg(t.raised)
      .on_size_change((size, cx) => {
        const w = Math.round(size.width / settings().zoom);
        if (w > 0 && w !== this.widths[key]) { this.widths[key] = w; cx.notify(); }
      })
      .child(div().h(height).rounded(height / 2).w(Math.round(width * ratio)).bg(color));
  }

  // The summary fits the panel's height (reported by the grip): a short panel shrinks the rings instead of
  // cutting them off. Its padding is 16, under the 32 pt header.
  ringSize() {
    const height = (shared("panels.heights") ?? {}).meals;
    return height ? Math.max(52, Math.min(RING_SIZE, height - 48)) : RING_SIZE;
  }

  // Concentric rings, outermost first, each filled clockwise to its ratio.
  rings(t, items, size = RING_SIZE, stroke = 5, step = 8) {
    const paint = (path, c) => globalThis.window.paint_path(path, c).absolute().top(0).left(0).size_full();
    const arc = (radius, sweep) => {
      const r = (radius / size) * 100;
      const point = (deg) => {
        const a = (deg * Math.PI) / 180;
        return [`${50 + r * Math.sin(a)}%`, `${50 - r * Math.cos(a)}%`];
      };
      // Large-arc segments render off-centre, so the sweep is split into pieces of at most 90°.
      const end = Math.min(sweep, 359.99);
      let p = PathBuilder.stroke(stroke).move_to(...point(0));
      for (let d = Math.min(90, end); ; d = Math.min(d + 90, end)) {
        p = p.arc_to(`${r}%`, `${r}%`, 0, false, true, ...point(d));
        if (d >= end) break;
      }
      return p.build();
    };
    return div().relative().size(size).flex_none().children(items.flatMap(({ ratio, color }, i) => {
      const radius = size / 2 - stroke / 2 - i * step;
      return ratio > 0.005 ? [paint(arc(radius, 360), t.raised), paint(arc(radius, ratio * 360), color)] : [paint(arc(radius, 360), t.raised)];
    }));
  }

  // Calories as the outer ring, macros inside it; `note` replaces the kcal-left line (the week's average shows how many days).
  summary(t, totals, goals, note) {
    const goal = goals?.kcal ?? 0;
    const objective = goals?.objective;
    const tone = (key, value, target, color) => (target && value > target ? this.overColor(t, objective, key, color) : color);
    const ratio = (value, target) => (target > 0 ? Math.min(1, value / target) : 0);
    const macros = MACROS.map(([key, label, field], i) => ({
      label, value: totals[field], goal: goals?.[field],
      color: tone(key, totals[field], goals?.[field], t.foreground + MACRO_ALPHA[i]),
    }));
    const size = this.ringSize(), tight = size < RING_SIZE;
    const scale = size / RING_SIZE;
    const rings = this.rings(t, [
      { ratio: ratio(totals.kcal, goal), color: tone("kcal", totals.kcal, goal, t.foreground) },
      ...macros.map((m) => ({ ratio: ratio(m.value, m.goal), color: m.color })),
    ], size, 5 * scale, 8 * scale);
    const text = v_flex().flex_1().min_w(0)
      .child(h_flex().gap(4).text_size(tight ? 13 : 14).text_color(t.muted)
        .child(div().text_color(tone("kcal", totals.kcal, goal, t.foreground)).child(num(totals.kcal)))
        .child(div().child(goal ? `of ${num(goal)} kcal` : "kcal"))
        .when(Boolean(note), (el) => el.child(div().child(`· ${note}`))))
      .child(v_flex().gap(tight ? 1 : 4).pt(tight ? 4 : 10).children(macros.map((m) => h_flex().gap(8).items_center().text_size(tight ? 11.5 : 12)
        .child(div().size(7).rounded(4).flex_none().bg(m.color))
        .child(div().w(52).flex_none().text_color(t.muted).child(m.label))
        .child(div().min_w(0).truncate().text_color(t.dim).child(m.goal ? `${Math.round(m.value)} / ${m.goal} g` : grams(m.value))))));
    return h_flex().gap(20).px(14).pt(4).pb(12).items_center().child(rings).child(text);
  }

  card(t, m) {
    const open = this.open.has(m.id);
    const chip = (text) => div().px(6).py(1).rounded(10).bg(t.raised).text_color(t.muted).text_size(10.5).flex_none().child(text);
    return v_flex().id(`meal-${m.id}`).flex_none().rounded(10).p(10).gap(6).bg(t.canvas).cursor_pointer()
      .hover((s) => s.bg(t.chrome))
      .on_click((_e, cx) => { open ? this.open.delete(m.id) : this.open.add(m.id); cx.notify(); })
      .child(h_flex().gap(8).items_start()
        .child(div().flex_none().pt(1).text_size(11).text_color(t.dim).child(m.time))
        .child(div().flex_1().min_w(0).font_medium().when(!open, (el) => el.truncate()).child(m.description))
        .child(div().flex_none().text_size(12).text_color(t.foreground).child(`${num(m.kcal)}`))
        .child(svg(`mods/hexxt-files/chevron-${open ? "down" : "right"}.svg`).flex_none().mt(2).size(12).text_color(t.dim)))
      .child(h_flex().gap(5).pl(40)
        .child(chip(`P ${grams(m.protein_g)}`))
        .child(chip(`C ${grams(m.carbs_g)}`))
        .child(chip(`F ${grams(m.fat_g)}`)))
      .when(open, (el) => el
        .child(v_flex().gap(4).pt(4).pl(40).children(m.items.map((i, n) =>
          h_flex().id(`item-${m.id}-${n}`).gap(8).items_start().text_size(11.5)
            .child(v_flex().flex_1().min_w(0)
              .child(div().text_color(t.foreground).child(i.name))
              .child(div().text_size(10.5).text_color(t.dim).child(`${i.portion} · P ${grams(i.protein_g)} C ${grams(i.carbs_g)} F ${grams(i.fat_g)}`)))
            .child(div().flex_none().text_color(t.muted).child(num(i.kcal))))))
        .when(Boolean(m.note), (el) => el.child(div().pl(40).text_size(11).text_color(t.dim).child(`“${m.note}”`))));
  }

  // Wide: cards in columns of at least 300 points, each row as tall as its tallest card.
  grid(cards) {
    if (!isWide(this)) return cards;
    const columns = Math.max(2, Math.floor(((this.panelWidth ?? 0) - 16) / 300));
    return rows(cards, columns).map((row) => h_flex().gap(8).items_start()
      .children(row.map((c) => div().flex_1().min_w(0).child(c)))
      .children(Array.from({ length: columns - row.length }, () => div().flex_1())));
  }

  dayBody(t, d) {
    const allOpen = d.meals.length > 0 && d.meals.every((m) => this.open.has(m.id));
    return [
      this.summary(t, d.totals, d.goals),
      h_flex().px(14).pb(4).items_center()
        .child(div().text_size(11.5).text_color(t.muted).child(`${d.meals.length} meal${d.meals.length === 1 ? "" : "s"}`))
        .child(div().flex_1())
        .when(d.meals.length > 0, (el) => el.child(this.link(t, "meals-all", svg(`mods/hexxt-files/i/${allOpen ? "chevrons-down-up" : "chevrons-up-down"}.svg`).size(13), (cx) => {
          if (allOpen) this.open.clear(); else for (const m of d.meals) this.open.add(m.id);
          cx.notify();
        }, true, true).tooltip(allOpen ? "Collapse all" : "Expand all"))),
      d.meals.length
        ? v_flex().gap(8).px(8).pb(8).children(this.grid(d.meals.map((m) => this.card(t, m))))
        : div().px(14).text_size(12).text_color(t.dim).child("Nothing logged"),
    ];
  }

  weekBody(t) {
    const [newest, oldest] = this.weekRange();
    const rows = [];
    for (let n = oldest; n >= newest; n--) rows.push({ n, entry: n >= 0 ? this.days[this.dateFor(n)] : null });
    const logged = rows.map((r) => r.entry?.day).filter((d) => d?.meals.length);
    const goals = rows.find((r) => r.entry)?.entry.day.goals ?? null;
    const avg = (key) => (logged.length ? logged.reduce((s, d) => s + d.totals[key], 0) / logged.length : 0);
    const totals = { kcal: avg("kcal"), protein_g: avg("protein_g"), carbs_g: avg("carbs_g"), fat_g: avg("fat_g") };
    const note = logged.length ? `avg of ${logged.length} day${logged.length === 1 ? "" : "s"}` : "nothing logged";
    const goal = goals?.kcal ?? 0;
    const summary = rows.some((r) => r.entry) ? this.summary(t, totals, goals, note) : this.skeletonSummary(t);
    if (isWide(this)) return [summary, this.weekChart(t, rows, goal)];
    return [
      summary,
      v_flex().gap(2).px(8).pb(8).children(rows.map(({ n, entry }) => {
        const date = this.dateFor(n);
        const d = entry?.day;
        const has = d?.meals.length > 0;
        const selected = n === this.daysAgo;
        return h_flex().id(`week-${date}`).h(30).px(6).gap(8).items_center().rounded(7)
          .when(n >= 0, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.daysAgo = n; this.view = "day"; cx.notify(); }))
          .when(selected, (el) => el.bg(t.selected))
          .child(div().w(46).flex_none().text_size(11.5).text_color(n === 0 ? t.foreground : t.muted)
            .child(`${WEEKDAYS[weekday(date)]} ${Number(date.slice(8))}`))
          .child(has
            ? this.bar(t, `w-${date}`, d.totals.kcal, goal || 2500, d.goals?.kcal && d.totals.kcal > d.goals.kcal ? this.overColor(t, d.goals.objective, "kcal") : t.muted, 5)
            : n >= 0 && !entry ? div().flex_1().h(5).rounded(3).bg(t.raised) : div().flex_1())
          .child(div().w(44).flex_none().text_right().text_size(11.5).text_color(has ? t.foreground : t.dim)
            .child(has ? num(d.totals.kcal) : n >= 0 && entry ? "–" : ""))
          .child(div().w(40).flex_none().text_right().text_size(11).text_color(t.dim)
            .child(has ? `P ${Math.round(d.totals.protein_g)}` : ""));
      })),
    ];
  }

  // The wide week: a column per day, filled up to its calories against the goal (the line is the goal).
  weekChart(t, days, goal) {
    const H = 140, top = Math.max(goal || 2500, ...days.map((r) => r.entry?.day?.totals.kcal ?? 0)) * 1.05;
    const goalAt = goal ? Math.round((H * goal) / top) : null;
    return h_flex().gap(8).px(14).pb(14).items_end().children(days.map(({ n, entry }) => {
      const date = this.dateFor(n);
      const d = entry?.day;
      const has = d?.meals.length > 0;
      const over = has && d.goals?.kcal && d.totals.kcal > d.goals.kcal;
      const fill = has ? Math.max(4, Math.round((H * d.totals.kcal) / top)) : 0;
      return v_flex().id(`week-${date}`).flex_1().min_w(0).gap(6).items_center().py(6).rounded(9)
        .when(n >= 0, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.daysAgo = n; this.view = "day"; cx.notify(); }))
        .when(n === this.daysAgo, (el) => el.bg(t.selected))
        .child(div().text_size(11.5).text_color(has ? t.foreground : t.dim).child(has ? num(d.totals.kcal) : n >= 0 && entry ? "–" : ""))
        .child(div().relative().w(28).h(H).rounded(7).bg(n >= 0 && entry ? t.raised : "#00000000").overflow_hidden()
          .when(has, (el) => el.child(div().absolute().bottom(0).left(0).right(0).h(fill).rounded(7)
            .bg(over ? this.overColor(t, d.goals.objective, "kcal") : t.muted)))
          .when(goalAt !== null && n >= 0, (el) => el.child(div().absolute().left(0).right(0).bottom(goalAt).h(1).bg(t.foreground).opacity(0.35))))
        .child(div().text_size(11).text_color(n === 0 ? t.foreground : t.muted).child(`${WEEKDAYS[weekday(date)]} ${Number(date.slice(8))}`))
        .child(div().text_size(10.5).text_color(t.dim).child(has ? `P ${Math.round(d.totals.protein_g)}` : ""));
    }));
  }

  // The summary's shapes, solid and without numbers, for a view with nothing cached yet.
  skeletonSummary(t) {
    const block = (w, h) => div().w(w).h(h).rounded(h / 2).bg(t.raised).flex_none();
    return h_flex().gap(20).px(14).pt(4).pb(12).items_center()
      .child(div().size(this.ringSize()).rounded(this.ringSize() / 2).bg(t.raised).flex_none())
      .child(v_flex().flex_1().gap(8)
        .child(block(150, 10))
        .child(block(110, 9)).child(block(110, 9)).child(block(110, 9)));
  }

  skeletonDay(t) {
    const block = (w, h) => div().w(w).h(h).rounded(h / 2).bg(t.raised).flex_none();
    const card = (w) => v_flex().flex_none().rounded(10).p(10).gap(8).bg(t.canvas)
      .child(h_flex().gap(8).items_center().child(block(30, 9)).child(block(w, 11)).child(div().flex_1()).child(block(28, 11)))
      .child(h_flex().gap(5).pl(38).child(block(38, 14)).child(block(38, 14)).child(block(38, 14)));
    return [
      this.skeletonSummary(t),
      v_flex().gap(8).px(8).pb(8).child(card(150)).child(card(110)).child(card(170)),
    ];
  }

  link(t, id, text, action, enabled = true, square = false) {
    return div().id(id).h(22).px(square ? 0 : 8).when(square, (el) => el.w(22).text_size(15)).when(!square, (el) => el.text_size(11))
      .flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(enabled ? t.muted : t.dim).opacity(enabled ? 1 : 0.4)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { if (enabled) action(cx); })
      .child(text);
  }

  render(cx) {
    return panelFade(this, "meals", this.body(cx), cx);
  }

  body(cx) {
    const t = theme();
    if (isCollapsed("meals")) return collapsedPanel(this, "meals", "Nutrition", t);
    if (!checking()) this.ensure(cx, this.shown());
    const week = this.view === "week";
    const d = this.days[this.dateFor(this.daysAgo)]?.day;
    const [newest, oldest] = this.weekRange();
    const title = week
      ? newest <= 0 ? "This week" : `Week of ${Number(this.dateFor(oldest).slice(8))} ${this.days[this.dateFor(oldest)]?.day.label.slice(-3) ?? ""}`
      : this.daysAgo === 0 ? "Today" : this.daysAgo === 1 ? "Yesterday" : d?.label ?? this.dateFor(this.daysAgo);
    const canNext = week ? newest > 0 : this.daysAgo > 0;
    const canPrev = week ? oldest < MAX_DAYS_AGO : this.daysAgo < MAX_DAYS_AGO;
    const body = week ? this.weekBody(t) : d ? this.dayBody(t, d) : this.error ? [] : this.skeletonDay(t);
    // No ~/.config/meal-tracker/api.json yet: say so and how, instead of an empty day and dead controls.
    if (this.unset) return v_flex().id("meals").size_full().min_h(0).px(14).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(32).flex_none().items_center().child(panelTitle("meals", "Nutrition", t)))
      .child(v_flex().gap(6).pt(4).text_size(12).text_color(t.dim)
        .child(div().text_color(t.muted).child("Not set up"))
        .child(div().child(`Put the bot's API URL and key (bot Settings → API access) in ${CONFIG().replace(home(), "~")}:`))
        .child(div().font_family(settings().font_family ?? "Menlo").text_size(11.5).child('{ "url": "…/telegram-webhook/api", "key": "mt_…" }'))
        .child(div().id("meals-recheck").mt(4).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => this.ensure(cx, this.shown(), true)).child("Check again")));
    return v_flex().id("meals").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .child(h_flex().h(32).flex_none().px(14).gap(4).items_center().text_size(12.5)
        .child(panelTitle("meals", "Nutrition", t))
        .child(h_flex().id("meals-date").ml(2).px(6).h(22).gap(4).items_center().rounded(6).cursor_pointer()
          .text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(week ? "Show the day" : "Show the week")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { this.view = week ? "day" : "week"; cx.notify(); })
          .child(title)
          .child(svg("mods/hexxt-files/chevron-down.svg").size(11)))
        .child(div().flex_1())
        .child(this.link(t, "meals-prev", svg("mods/workspace-chrome/chevron-left.svg").size(13), (cx) => this.go(cx, 1), canPrev, true))
        .child(this.link(t, "meals-next", svg("mods/workspace-chrome/chevron-right.svg").size(13), (cx) => this.go(cx, -1), canNext, true))
        .child(this.link(t, "meals-reload", this.loading ? svg("mods/workspace-chrome/spinner.svg").size(12).spin(900) : svg("mods/hexxt-files/i/refresh-cw.svg").size(13), (cx) => { if (!this.loading) this.ensure(cx, this.shown(), true); }, true, true).tooltip("Refresh")))
      .when(Boolean(this.error), (el) => el.child(div().px(14).pb(8).text_size(12).text_color(t.blocked).child(this.error)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("meals-list").absolute().inset_0().overflow_y_scroll().children(body))
        .child(Scrollbar.vertical("meals-list").absolute().inset_0()))
      .child(panelGrip(this, "meals", t));
  }
}
