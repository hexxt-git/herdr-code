// Native controls for mods/viewer/herdr-video, shown as a floating bar over the bottom of the tab area
// while the shown tab plays a video; it draws nothing otherwise (so Herdr hides the block).
// The player writes its state to .state/video/<terminal>.json and reads commands from the pipe
// .state/video/<terminal>.cmd; see the header of herdr-video.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, exec, focused, panes, readTextFile, settings, theme, window } from "herdr";
import { Entrance, fadeIn } from "./motion.js";

const WIDTH = 680;

// The personal menus' palette (hexxt-menu): grey text and icons, hairline tracks. Light appearances
// take the theme's own colours.
const look = t => settings().dark
  ? { text: "#e5e5e5", icon: "#8b8b8b", hint: "#6b6b6b", hover: "#ffffff0f" }
  : { text: t.foreground, icon: t.muted, hint: t.dim, hover: t.hover };
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const ICON = name => `mods/video-bar/icons/${name}.svg`;

function fmt(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

// The shown tab's video terminal, preferring the focused pane.
function videoPane() {
  const tab = focused()?.tab;
  const list = panes().filter(p => p.tab === tab && p.terminal && p.program?.name === "Video");
  return list.find(p => p.focused) ?? list[0] ?? null;
}

export default class VideoBar extends View {
  init(_props, cx) {
    this.state = null;
    this.drag = null;
    this.hover = null;
    this.trackW = 300;
    this.volW = 64;
    this.idle = 0;
    cx.timer.every(250, cx => this.poll(cx));
  }

  dir() {
    return `${appHome()}/mods/viewer/.state/video`;
  }

  // Reads the player's state for the shown video; redraws while it plays (the time moves) or when
  // anything changed.
  poll(cx) {
    // With no video shown, looking once a second is enough (each look copies every pane).
    if (!this.state && ++this.idle % 4) return;
    const pane = videoPane();
    if (!pane) {
      if (this.state) { this.state = null; this.terminal = null; cx.notify(); }
      return;
    }
    if (window()?.visible === false || this.reading) return;
    this.reading = true;
    readTextFile(`${this.dir()}/${pane.terminal}.json`).then(text => {
      if (text === null) throw new Error("gone");
      const changed = text !== this.raw || pane.terminal !== this.terminal;
      this.raw = text;
      this.terminal = pane.terminal;
      this.state = JSON.parse(text);
      if (changed || this.state.playing) cx.notify();
    }).catch(() => {
      if (this.state) { this.state = null; cx.notify(); }
    }).finally(() => { this.reading = false; });
  }

  send(line) {
    if (!this.terminal) return;
    exec("sh", ["-c", 'printf "%s\\n" "$1" > "$2"', "send", line, `${this.dir()}/${this.terminal}.cmd`], { timeout: 2000 }).catch(() => {});
  }

  // Where the video is now: the last reported position, moved on by the clock while playing.
  now() {
    const s = this.state;
    if (!s) return 0;
    return s.playing ? Math.min(s.duration, s.pos + (Date.now() / 1000 - s.at) * s.speed) : s.pos;
  }

  // A press or drag on a horizontal slider, as a 0..1 fraction of its width.
  frac(e, width) {
    const z = settings().zoom || 1;
    return Math.max(0, Math.min(1, ((e.local_position?.x ?? 0) / z - 6) / Math.max(1, width - 12)));
  }

  iconButton(t, id, icon, label, action, opts = {}) {
    const l = look(t);
    return div().id(id).size(26).flex_none().rounded(9).flex().items_center().justify_center().cursor_pointer()
      .text_color(opts.on === false ? l.hint : opts.strong ? l.text : l.icon).hover(s => s.bg(l.hover).text_color(l.text))
      .tooltip(label).accessibility_label(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { action(); cx.notify(); })
      .child(svg(ICON(icon)).size(opts.icon ?? 14));
  }

  // A track with its filled part and a thumb that always shows; `marker` is the hovered point.
  track(t, width, frac, fill, marker) {
    return [
      div().absolute().left(0).right(0).h(4).rounded(2).bg(t.hover),
      div().absolute().left(0).h(4).rounded(2).bg(fill).w(Math.max(0, frac * width)),
      ...(marker !== null && marker !== undefined ? [div().absolute().h(4).w(2).bg(t.muted).left(marker * width - 1)] : []),
      div().absolute().size(12).rounded(6).bg(t.foreground).left(frac * (width - 12)),
    ];
  }

  scrub(t, s) {
    const at = this.drag?.kind === "seek" ? this.drag.frac * s.duration : this.now();
    const frac = s.duration ? at / s.duration : 0;
    return div().id("scrub").relative().flex_1().min_w(0).h(24).flex().items_center().cursor_pointer()
      .accessibility_label(`Position ${fmt(at)} of ${fmt(s.duration)}`)
      .on_size_change((size, cx) => { this.trackW = size.width / (settings().zoom || 1); cx.notify(); })
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        this.drag = { kind: "seek", frac: this.frac(e, this.trackW) };
        cx.notify();
      })
      .on_mouse_move((e, cx) => {
        if (this.drag) return;
        const f = this.frac(e, this.trackW), when = Date.now();
        if (this.hover && Math.abs(this.hover.frac - f) < 0.004) return;
        this.hover = { frac: f };
        // The thumbnail is decoded per request, so ask a few times a second at most.
        if (!this.lastHover || when - this.lastHover > 120) {
          this.lastHover = when;
          // The bar is centred on the tab, as the picture is, so its offset from the bar's centre
          // is the offset from the terminal's centre.
          if (this.barLeft === undefined) return;
          const center = this.barLeft + WIDTH * (settings().zoom || 1) / 2;
          this.send(`hover ${(f * s.duration).toFixed(1)} ${Math.round(e.position.x - center)}`);
        }
        cx.notify();
      })
      .on_hover((h, cx) => { if (!h && this.hover) { this.hover = null; this.send("unhover"); cx.notify(); } })
      .children(this.track(t, this.trackW, frac, t.accent, this.hover?.frac));
  }

  volume(t, s) {
    const v = s.muted ? 0 : (this.drag?.kind === "volume" ? this.drag.frac * 100 : s.volume);
    return h_flex().gap(6).items_center().flex_none()
      .child(this.iconButton(t, "mute", s.muted || v === 0 ? "volume-x" : v < 50 ? "volume-1" : "volume-2", s.muted ? "Unmute (M)" : "Mute (M)",
        () => this.send("mute")))
      .child(div().id("volume").relative().w(this.volW).h(24).flex().items_center().cursor_pointer()
        .accessibility_label(`Volume ${Math.round(v)}%`)
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.drag = { kind: "volume", frac: this.frac(e, this.volW) };
          cx.notify();
        })
        .children(this.track(t, this.volW, v / 100, t.foreground)));
  }

  // One choice in the settings menu: a row with a check when it's the current one.
  option(t, id, label, on, action) {
    const l = look(t);
    return h_flex().id(id).h(28).px(8).gap(8).rounded(9).items_center().cursor_pointer()
      .text_size(12.5).text_color(on ? l.text : l.icon).hover(s => s.bg(l.hover).text_color(l.text))
      .accessibility_label(label).aria_selected(on)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { action(); cx.notify(); })
      .child(div().size(14).flex_none().when(on, el => el.child(svg(ICON("check")).size(14))))
      .child(div().flex_1().min_w(0).truncate().child(label));
  }

  section(t, title, rows) {
    return v_flex().gap(1).child(div().px(8).pt(6).pb(2).text_size(11).text_color(look(t).hint).child(title)).children(rows);
  }

  settingsMenu(t, s) {
    const l = look(t);
    const speeds = h_flex().gap(4).px(4).children(SPEEDS.map(x => div().id(`speed-${x}`).h(26).flex_1().rounded(8).flex().items_center().justify_center()
      .cursor_pointer().text_size(12).text_color(x === s.speed ? l.text : l.icon).when(x === s.speed, el => el.bg(l.hover))
      .hover(st => st.bg(l.hover).text_color(l.text)).accessibility_label(`${x} times speed`).aria_selected(x === s.speed)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.send(`speed ${x}`); cx.notify(); })
      .child(`${x}×`)));
    const subs = s.subs ?? [], tracks = s.audio_tracks ?? [];
    return fadeIn(v_flex().id("video-settings"), this.menuFade).w_full().pb(4).gap(2)
      .child(this.section(t, "Speed", [speeds]))
      .when(subs.length > 0, el => el.child(this.section(t, "Subtitles", [
        this.option(t, "sub-off", "Off", s.sub === null, () => this.send("sub off")),
        ...subs.map(x => this.option(t, `sub-${x.id}`, x.label, s.sub === x.id, () => this.send(`sub ${x.id}`))),
      ])))
      .when(tracks.length > 1, el => el.child(this.section(t, "Audio", tracks.map((label, i) =>
        this.option(t, `audio-${i}`, label, s.audio_track === i, () => this.send(`audio ${i}`))))))
      .child(this.section(t, "Playback", [this.option(t, "loop", "Loop", Boolean(s.loop), () => this.send("loop"))]))
      .child(div().mt(4).h(1).bg(l.hover));
  }

  render(cx) {
    const s = this.state;
    if (!s || !videoPane()) return div();
    const t = theme(), l = look(t);
    const cue = s.captions && s.cues?.length ? s.cues.find(c => c[0] <= this.now() && this.now() < c[1])?.[2] : null;
    const hoverAt = this.hover && s.duration ? this.hover.frac * s.duration : null;
    this.menuFade ??= new Entrance();
    this.menuFade.watch(Boolean(this.menu), cx);
    return v_flex().id("video-bar").w(WIDTH).pl(8).pr(16).py(2).gap(2).text_size(12).text_color(l.hint)
      .on_mouse_move((e) => { this.barLeft = e.position.x - e.local_position.x; })
      .on_mouse_down_out((_e, cx) => { if (this.menu) { this.menu = false; cx.notify(); } })
      .when(Boolean(this.menu), el => el.child(this.settingsMenu(t, s)))
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button !== "left") { this.drag = null; cx.notify(); return; }
        const z = settings().zoom || 1;
        const width = this.drag.kind === "seek" ? this.trackW : this.volW;
        this.drag.x0 ??= e.position.x / z - this.drag.frac * width;
        this.drag.frac = Math.max(0, Math.min(1, (e.position.x / z - this.drag.x0) / width));
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => {
        const d = this.drag;
        if (!d) return;
        this.drag = null;
        if (d.kind === "seek") this.send(`seek ${(d.frac * s.duration).toFixed(2)}`);
        else this.send(`volume ${Math.round(d.frac * 100)}`);
        cx.notify();
      })
      .when(Boolean(cue), el => el.child(div().w_full().pt(4).text_center().text_size(13).text_color(l.text).child(cue)))
      .child(h_flex().w_full().h(31).gap(10).items_center()
        .child(h_flex().flex_none().gap(2)
          .child(this.iconButton(t, "back", "rotate-ccw", "Back 10 seconds", () => this.send(`seek ${Math.max(0, this.now() - 10).toFixed(2)}`)))
          .child(this.iconButton(t, "play", s.playing ? "pause" : "play", s.playing ? "Pause (Space)" : "Play (Space)", () => this.send("toggle"),
            { strong: true }))
          .child(this.iconButton(t, "forward", "rotate-cw", "Forward 10 seconds", () => this.send(`seek ${Math.min(s.duration, this.now() + 10).toFixed(2)}`))))
        .child(div().flex_none().text_color(hoverAt !== null ? l.text : l.icon).child(fmt(hoverAt ?? this.now())))
        .child(this.scrub(t, s))
        .child(div().flex_none().child(fmt(s.duration)))
        .child(h_flex().flex_none().gap(2)
          .when(Boolean(s.subs?.length), el => el.child(this.iconButton(t, "captions", "captions", s.captions ? "Hide subtitles (C)" : "Show subtitles (C)",
            () => this.send("captions"), { strong: Boolean(s.captions) })))
          .child(this.iconButton(t, "settings", "settings", "Playback settings", () => { this.menu = !this.menu; },
            { strong: Boolean(this.menu) || s.speed !== 1 || Boolean(s.loop) })))
        .child(this.volume(t, s)));
  }
}
