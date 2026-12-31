// Controls Tailscale through its CLI, which drives whichever backend runs: the macOS app's network extension
// or a plain tailscaled. Only bare `up` is used: with any flag it demands every non-default setting again.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { exec, theme, window, checking, notify, run, nextCommand, pickFiles } from "herdr";
import { panelGrip, panelTitle, isCollapsed, collapsedPanel, panelFade, rows } from "./grip.js";
import { readStatus, readPrefs, readServe, readPing, ago } from "./model.js";
import { openPath } from "./sys.js";

const CLIS = [["tailscale"], ["/Applications/Tailscale.app/Contents/MacOS/Tailscale"]];
const DAEMON_SOCKET = "/var/run/tailscaled.socket";
const POLL_MS = 15_000;
const LOGIN_MS = 180_000;
const ADMIN = "https://login.tailscale.com/admin/machines";
const BUILD = Symbol("build");
const I = (name) => `mods/hexxt-files/i/${name}.svg`;

export default class Tailscale extends View {
  init() {
    this.status = null;
    this.prefs = null;
    this.serve = [];
    this.pings = {};
    this.busy = new Set();
    this.error = null;
    this.open = null;
    this.confirming = null;
    this.settings = localStorage.getItem("settings") === "open";
  }

  // A saved mod file stops the old build's timers and loops, so render starts them once per build.
  start(cx) {
    if (this.build === BUILD || checking()) return;
    this.build = BUILD;
    this.busy.clear();
    this.refreshing = false;
    cx.timer.every(POLL_MS, (cx) => {
      if (window()?.visible !== false && window()?.active !== false && !isCollapsed("tailscale")) this.refresh(cx);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle") this.toggle(cx);
        if (c === "ping") for (const p of this.status?.peers ?? []) if (p.online) this.ping(p, cx);
      }
    });
    this.refresh(cx);
  }

  async cli(args, timeout = 20_000) {
    let missing = null;
    for (const [cmd, ...first] of this.found ? [this.found] : CLIS) {
      try {
        const r = await exec(cmd, [...first, ...args], { timeout });
        this.found = [cmd, ...first];
        return r;
      } catch (e) {
        if (!/ENOENT|not found|No such file|cannot find/i.test(String(e?.message ?? e))) throw e;
        this.found = null;
        missing = e;
      }
    }
    this.missing = true;
    throw missing;
  }

  async must(args, timeout) {
    const r = await this.cli(args, timeout);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `tailscale ${args[0]} exited with ${r.code}`);
    return r.stdout;
  }

  // `up` on a CLI-only tailscaled needs root until the user is made its operator.
  message(e) {
    const text = String(e?.message ?? e).replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d /, "");
    if (/access denied|--operator|permission denied/i.test(text)) return "Not allowed. Run once in a terminal: sudo tailscale set --operator=$USER";
    if (/failed to connect to local/i.test(text)) return "Tailscale isn't running";
    return text;
  }

  async load() {
    this.missing = false;
    try {
      const [status, prefs, serve, socket] = await Promise.all([
        this.must(["status", "--json"]),
        this.must(["debug", "prefs"]),
        this.must(["serve", "status", "--json"]).catch(() => "{}"),
        exec("test", ["-S", DAEMON_SOCKET]).catch(() => null),
      ]);
      this.status = readStatus(status);
      this.prefs = readPrefs(prefs);
      this.serve = readServe(serve);
      this.daemon = socket?.code === 0;
      this.error = null;
    } catch (e) {
      this.status = null;
      this.error = this.missing ? "Tailscale isn't installed" : this.message(e);
    }
  }

  refresh(cx, manual = false) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.spinning = manual;
    if (manual) cx.notify();
    cx.spawn(async (cx) => {
      const shot = () => JSON.stringify([this.status, this.prefs, this.serve, this.error]);
      const before = shot();
      await this.load();
      this.refreshing = this.spinning = false;
      if (manual || shot() !== before) cx.notify();
    });
  }

  // Runs one change, then reads the real state back: the panel never shows a setting that didn't take.
  act(key, title, work, cx) {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    cx.notify();
    cx.spawn(async (cx) => {
      try { await work(cx); }
      catch (e) { notify({ title, body: this.message(e), level: "error" }); }
      await this.load();
      this.busy.delete(key);
      cx.notify();
    });
  }

  toggle(cx) {
    const state = this.status?.state;
    if (!state) return;
    if (state === "NeedsLogin") return this.login(cx);
    const up = state === "Stopped";
    if (!up) this.pings = {};
    this.act("power", up ? "Couldn't connect" : "Couldn't disconnect", async () => {
      await this.must([up ? "up" : "down"], 30_000);
      if (up) await this.cli(["wait", "--timeout", "10s"]);
    }, cx);
  }

  // `login` blocks until the browser step is done; its link shows up in the status meanwhile.
  login(cx) {
    this.act("power", "Couldn't log in", async (cx) => {
      let done = false, failed = null;
      const waiting = this.must(["login"], LOGIN_MS).catch((e) => { failed = e; }).finally(() => { done = true; });
      for (let opened = false; !done && !opened;) {
        await cx.sleep(700);
        const url = readStatus(await this.must(["status", "--json"])).authURL;
        if (url) { opened = true; await openPath(url); }
      }
      await waiting;
      if (failed) throw failed;
    }, cx);
  }

  set(flag, value, cx) {
    this.act(flag, "Couldn't change the setting", () => this.must(["set", `--${flag}=${value}`]), cx);
  }

  ping(p, cx) {
    const key = `ping-${p.id}`;
    if (this.busy.has(key)) return;
    this.busy.add(key);
    cx.notify();
    cx.spawn(async (cx) => {
      // Exits 1 when the reply was relayed, so the output decides.
      const r = await this.cli(["ping", "--c", "3", "--timeout", "3s", p.ip]).catch(() => null);
      this.pings[p.id] = readPing(r?.stdout ?? "") ?? { failed: true };
      this.busy.delete(key);
      cx.notify();
    });
  }

  send(p, cx) {
    cx.spawn(async (cx) => {
      const files = await pickFiles({ prompt: "Send", multiple: true }).catch(() => null);
      if (!files?.length) return;
      this.act(`send-${p.id}`, `Couldn't send to ${p.name}`, async () => {
        await this.must(["file", "cp", ...files, `${p.ip}:`], 600_000);
        notify({ title: `Sent to ${p.name}`, body: files.length === 1 ? files[0].split("/").pop() : `${files.length} files`, level: "success" });
      }, cx);
    });
  }

  copy(text, cx) {
    cx.write_to_clipboard(text);
    this.copied = text;
    cx.notify();
    cx.timer.after(1200, (cx) => { if (this.copied === text) { this.copied = null; cx.notify(); } });
  }

  spin(size = 12) {
    return svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().spin(900);
  }

  switch(t, id, on, busy, action) {
    return div().id(id).w(36).h(20).p(2).flex_none().flex().rounded(10).cursor_pointer().bg(on ? t.accent : t.raised)
      .when(on, (el) => el.justify_end()).opacity(busy ? 0.5 : 1)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (!busy) action(cx); })
      .child(div().size(16).rounded(8).bg(on ? t.accent_foreground : t.muted));
  }

  button(t, id, label, action, { icon = null, busy = false, color = t.foreground } = {}) {
    return h_flex().id(id).h(34).px(12).gap(8).min_w(0).items_center().justify_center().rounded(8).cursor_pointer().bg(t.raised).text_size(12.5).text_color(color)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); if (!busy) action(cx); })
      .when(busy, (el) => el.child(this.spin(14)))
      .when(!busy && Boolean(icon), (el) => el.child(svg(icon).size(14).flex_none()))
      .child(div().min_w(0).truncate().child(label));
  }

  // Two equal columns; an odd last button takes the whole line.
  grid(buttons) {
    return v_flex().gap(6).children(rows(buttons, 2).map((line) => h_flex().gap(6).children(line.map((b) => b.flex_1()))));
  }

  heading(t, text) {
    return div().px(14).pt(8).pb(2).text_size(11).text_color(t.dim).child(text);
  }

  device(t, p, self = false) {
    const running = this.status.state === "Running";
    const open = this.open === p.id, online = running && p.online;
    const ping = this.pings[p.id], pinging = this.busy.has(`ping-${p.id}`);
    const note = self ? "This Mac"
      : !running ? ""
      : !p.online ? (p.lastSeen ? `seen ${ago(Date.now() - p.lastSeen)} ago` : "offline")
      : ping?.failed ? "no reply"
      : ping ? `${ping.time} ${ping.relay ? `via ${ping.relay}` : "direct"}` : p.os;
    const shell = !self && online && !/android|ios|tvos/i.test(p.os);
    const actions = open ? [
      this.button(t, `ip-${p.id}`, this.copied === p.ip ? "Copied" : p.ip, (cx) => this.copy(p.ip, cx), { icon: I("copy") }),
      p.dns && this.button(t, `dns-${p.id}`, this.copied === p.dns ? "Copied" : "Copy name", (cx) => this.copy(p.dns, cx), { icon: I("copy") }),
      shell && this.button(t, `ssh-${p.id}`, "SSH", () => run("tab.new", { name: p.name, argv: ["ssh", this.prefs?.dns ? p.dns : p.ip] }), { icon: I("terminal") }),
      !self && online && p.canReceive && this.button(t, `send-${p.id}`, "Send files", (cx) => this.send(p, cx), { icon: I("upload"), busy: this.busy.has(`send-${p.id}`) }),
      !self && online && this.button(t, `p-${p.id}`, "Ping", (cx) => this.ping(p, cx), { icon: I("locate"), busy: pinging }),
      (p.exit || (online && p.exitOption)) && this.button(t, `exit-${p.id}`, p.exit ? "Stop exit node" : "Use as exit node",
        (cx) => this.set("exit-node", p.exit ? "" : p.ip, cx), { icon: I("external-link"), busy: this.busy.has("exit-node") }),
    ].filter(Boolean) : [];
    return v_flex().id(`ts-${p.id}`).flex_none().mx(8).rounded(7).when(open, (el) => el.bg(t.canvas))
      .child(h_flex().id(`ts-row-${p.id}`).h(32).px(6).gap(8).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.open = open ? null : p.id; cx.notify(); })
        .child(div().size(7).rounded(4).flex_none().bg(online ? t.ansi2 : t.raised))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(online ? t.foreground : t.muted).child(p.name))
        .when(p.exit, (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("exit node")))
        .child(pinging ? this.spin(11) : div().flex_none().text_size(12).text_color(t.dim).child(note)))
      .when(open, (el) => el.child(div().px(6).pt(4).pb(8).child(this.grid(actions))));
  }

  served(t, s) {
    const id = `${s.kind}-${s.port}`, busy = this.busy.has(id), confirming = this.confirming === id;
    return h_flex().id(`serve-${id}`).h(38).mx(8).pl(6).gap(8).items_center().flex_none().rounded(7).text_size(12)
      .when(Boolean(s.url), (el) => el.cursor_pointer().hover((x) => x.bg(t.hover)).tooltip(`Open ${s.url}`).on_click(() => { openPath(s.url); }))
      .child(div().flex_none().text_color(t.foreground).child(`:${s.port}`))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(s.target))
      .when(s.funnel, (el) => el.child(div().flex_none().text_size(11).text_color(t.blocked).child("public")))
      .child(this.button(t, `stop-${id}`, confirming ? "Stop serving?" : "Stop", (cx) => {
        if (!confirming) {
          this.confirming = id;
          cx.timer.after(4000, (cx) => { if (this.confirming === id) { this.confirming = null; cx.notify(); } });
          return cx.notify();
        }
        this.confirming = null;
        this.act(id, "Couldn't stop serving", () => this.must(["serve", `--${s.kind}=${s.port}`, "off"]), cx);
      }, { busy, color: confirming ? t.blocked : t.muted }));
  }

  settingRows(t) {
    const p = this.prefs;
    const row = (flag, label, on, value = !on) => h_flex().id(`set-${flag}`).h(34).px(14).gap(8).items_center().flex_none().text_size(12.5)
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(label))
      .child(this.switch(t, `sw-${flag}`, on, this.busy.has(flag), (cx) => this.set(flag, value, cx)));
    return [
      row("accept-dns", "Use Tailscale DNS", p.dns),
      row("accept-routes", "Accept subnet routes", p.routes),
      row("shields-up", "Block incoming connections", p.shields),
      row("advertise-exit-node", "Offer this Mac as an exit node", p.advertiseExit),
      ...(p.exitNode ? [row("exit-node-allow-lan-access", "Reach the local network on an exit node", p.lan)] : []),
      // The app's sandboxed build refuses the SSH server.
      ...(this.daemon ? [row("ssh", "Tailscale SSH server", p.ssh)] : []),
      v_flex().px(14).pt(6).pb(12).child(this.button(t, "ts-admin", "Admin console", () => { openPath(ADMIN); }, { icon: I("external-link") })),
    ];
  }

  content(t) {
    const s = this.status;
    if (!s) {
      if (!this.error) return [div().px(14).text_size(12).text_color(t.dim).child("Loading…")];
      return [
        div().px(14).pb(8).text_size(12).text_color(t.muted).child(this.error),
        ...(this.missing ? [] : [h_flex().px(14).child(this.button(t, "ts-launch", "Open Tailscale", (cx) =>
          this.act("launch", "Couldn't open Tailscale", async (cx) => {
            const r = await exec("open", ["-g", "-a", "Tailscale"]);
            if (r.code !== 0) throw new Error("No Tailscale app here. Start tailscaled: sudo brew services start tailscale");
            await cx.sleep(4000);
          }, cx), { busy: this.busy.has("launch") }))]),
      ];
    }
    if (s.state === "NeedsLogin") return [
      h_flex().px(14).child(this.button(t, "ts-login", this.busy.has("power") ? "Finish in the browser" : "Log in", (cx) => this.login(cx), { busy: this.busy.has("power") })),
    ];
    return [
      ...s.health.map((h) => div().px(14).pb(6).text_size(11.5).text_color(t.blocked).child(h)),
      ...(s.self ? [this.device(t, s.self, true)] : []),
      ...s.peers.map((p) => this.device(t, p)),
      ...(this.serve.length ? [this.heading(t, "Serving to your tailnet"), ...this.serve.map((x) => this.served(t, x))] : []),
      h_flex().id("ts-settings").h(32).mx(8).mt(4).px(6).gap(5).items_center().flex_none().rounded(7).cursor_pointer().text_size(12).text_color(t.dim)
        .hover((x) => x.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.settings = !this.settings; localStorage.setItem("settings", this.settings ? "open" : ""); cx.notify(); })
        .child("Settings").child(svg(`mods/hexxt-files/chevron-${this.settings ? "down" : "right"}.svg`).size(11)),
      ...(this.settings && this.prefs ? this.settingRows(t) : []),
    ];
  }

  render(cx) {
    this.start(cx);
    return panelFade(this, "tailscale", this.body(), cx);
  }

  body() {
    const t = theme();
    if (isCollapsed("tailscale")) return collapsedPanel(this, "tailscale", "Tailscale", t);
    const s = this.status, power = this.busy.has("power");
    const label = !s ? "" : power ? "Working" : { Running: "Connected", Stopped: "Off", NeedsLogin: "Logged out", Starting: "Connecting", NeedsMachineAuth: "Needs admin approval" }[s.state] ?? s.state;
    return v_flex().id("tailscale").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .child(h_flex().h(32).flex_none().px(14).gap(6).items_center()
        .child(panelTitle("tailscale", "Tailscale", t))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(label))
        .child(div().id("tailscale-reload").size(22).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("Refresh")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.refresh(cx, true))
          .child(this.spinning ? this.spin() : svg(I("refresh-cw")).size(13)))
        .when(Boolean(s), (el) => el.child(this.switch(t, "tailscale-power", !["Stopped", "NeedsLogin"].includes(s.state), power, (cx) => this.toggle(cx)))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("tailscale-list").absolute().inset_0().overflow_y_scroll().children(this.content(t)))
        .child(Scrollbar.vertical("tailscale-list").absolute().inset_0()))
      .child(panelGrip(this, "tailscale", t));
  }
}
