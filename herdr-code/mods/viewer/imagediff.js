// An image's Git changes, shown as pictures: side by side, a swipe slider, a fade between the two, or a
// heat map of what changed. image-diff.swift (compiled on first use into .bin/) draws both versions onto one
// canvas, SVG included, so every view lines them up; it also counts the changed pixels.
import { div, image, svg, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, settings, window } from "herdr";
import { exists, mkdir } from "fs/promises";
import { extOf, sep, pref, setPref } from "./util.js";
import { stat } from "./sys.js";
import { segmented } from "./motion.js";

const MODES = [["side", "2-up", "Side by side"], ["swipe", "Swipe", "Swipe between them"], ["fade", "Fade", "Fade from one to the other"], ["heat", "Heat", "Heat map of what changed"]];
const PAD = 24;

async function helper() {
  const dir = `${appHome()}/mods/viewer`, bin = `${dir}/.bin/image-diff`, src = `${dir}/image-diff.swift`;
  const st = await stat("%m", [src, bin]).catch(() => null);
  const [s, b] = (st?.stdout ?? "").trim().split("\n").map(Number);
  if (await exists(bin) && b >= s) return bin;
  if (window()?.platform !== "macos") throw new Error("Image diffs are drawn with macOS's CoreGraphics, so they need a Mac");
  await exec("mkdir", ["-p", `${dir}/.bin`]);
  const r = await exec("swiftc", ["-O", src, "-o", bin], { timeout: 300000 });
  if (r.code !== 0) throw new Error("Couldn't build the image comparer (needs the Xcode command line tools)");
  return bin;
}

// Which two versions a diff tab compares: a Git object ("HEAD:a.png", ":a.png"), the file on disk, or none.
// `commit`: a commit's change, against its first parent (a new file's or a root commit's missing side reads as none).
export function sides(against, rel, orig, commit = null) {
  if (against === "commit") return { before: `${commit}^:${orig ?? rel}`, after: `${commit}:${rel}` };
  if (against === "staged") return { before: `HEAD:${orig ?? rel}`, after: `:${rel}` };
  if (against === "head") return { before: `HEAD:${rel}`, after: "file" };
  if (against === "untracked") return { before: null, after: "file" };
  return { before: `:${rel}`, after: "file" };
}

// "0.4% changed", with a finer unit for a change of a few pixels.
export function changeText(info) {
  if (!info) return "";
  if (!info.before) return "New image";
  if (!info.after) return "Deleted image";
  if (!info.changed) return "No visible change";
  const pct = (info.changed / info.total) * 100;
  return pct < 0.1 ? `${info.changed.toLocaleString()} px changed` : `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}% changed`;
}

const rect = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();

export class ImageDiff {
  // `read(side, out)`: writes the "old" or "new" version to `out` itself, resolving false when that side
  // doesn't exist; for versions that aren't in the local repository (a pull request's).
  constructor(v, { root, rel, on, against, orig = null, commit = null, read = null }) {
    Object.assign(this, { v, root, rel, on, against, orig, commit, read });
    this.mode = pref("imagediff.mode", "swipe");
    this.split = 0.5;
    this.fade = 0.5;
  }

  async load(cx) {
    this.started = true;
    try {
      if (this.on) throw new Error("Images on other machines can't be compared yet");
      this.busy = true;
      cx.notify();
      const bin = await helper();
      // A new folder for every load: GPUI keeps a picture by its path, so reused names would show old pixels.
      const rel = `mods/viewer/.cache/imgdiff-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const abs = `${appHome()}/${rel}`, ext = extOf(this.rel) || "png";
      // Through Herdr's fs, as cacheFor does: pictures in a folder made by another process may never load.
      await mkdir(abs, { recursive: true });
      const { before, after } = sides(this.against, this.rel, this.orig, this.commit);
      const blob = async (spec, name) => {
        if (this.read) {
          const out = `${abs}/${name}.${ext}`;
          return (await this.read(name, out)) ? out : "-";
        }
        if (!spec) return "-";
        if (spec === "file") return (await exists(`${this.root}/${this.rel}`)) ? `${this.root}/${this.rel}` : "-";
        const out = `${abs}/${name}.${ext}`;
        const r = await exec("sh", ["-c", 'git -C "$1" cat-file -p "$2" > "$3"', "blob", this.root, spec, out]);
        return r.code === 0 ? out : "-";
      };
      const a = await blob(before, "old"), b = await blob(after, "new");
      const r = await exec(bin, [a, b, abs, "0"], { timeout: 60000 });
      const info = JSON.parse(r.stdout.trim().split("\n").pop() || "{}");
      if (info.error) throw new Error(info.error);
      if (this.dir) exec("rm", ["-rf", `${appHome()}/${this.dir}`]).catch(() => {});
      this.dir = rel;
      this.info = info;
      this.error = null;
      this.v.pictureAdded();
    } catch (e) {
      this.error = String(e?.message ?? e);
    } finally {
      this.busy = false;
      cx.notify();
    }
  }

  get both() { return Boolean(this.info?.before && this.info?.after); }

  setMode(mode, cx) {
    this.mode = mode;
    setPref("imagediff.mode", mode);
    // A picture drawn at a new size is painted again, which can take a moment.
    this.v.pictureAdded();
    cx.notify();
  }

  key(e, cx) {
    if (!this.both) return false;
    const n = MODES.findIndex(([m]) => m === this.mode);
    if (/^[1-4]$/.test(e.key ?? "")) { this.setMode(MODES[Number(e.key) - 1][0], cx); return true; }
    if (e.key === "tab") { this.setMode(MODES[(n + (e.modifiers?.shift ? 3 : 1)) % 4][0], cx); return true; }
    if (e.key === "left" || e.key === "right") {
      const by = e.key === "left" ? -0.05 : 0.05;
      if (this.mode === "swipe") this.split = Math.max(0, Math.min(1, this.split + by));
      else if (this.mode === "fade") this.fade = Math.max(0, Math.min(1, this.fade + by));
      else return false;
      cx.notify();
      return true;
    }
    return false;
  }

  // The canvas scaled to fit a box, centered in it; a small picture is enlarged (up to 8×) to be seen.
  fit(boxW, boxH) {
    const { width, height } = this.info;
    const z = Math.min(8, (boxW - PAD * 2) / width, (boxH - PAD * 2) / height);
    const w = Math.max(1, width * z), h = Math.max(1, height * z);
    return { z, w, h, x: (boxW - w) / 2, y: (boxH - h) / 2 };
  }

  picture(t, src, w, h) {
    return div().absolute().top(0).left(0).w(w).h(h)
      .child(image(`${this.dir}/${src}`).absolute().top(0).left(0).w(w).h(h));
  }

  // The checkerboard a transparent picture sits on, framed like the image viewer's.
  frame(t, at, children) {
    return div().absolute().left(at.x).top(at.y).w(at.w).h(at.h).overflow_hidden().shadow_md().bg(t.background)
      .child(globalThis.window.paint_path(rect(), Background.checkerboard(`${t.foreground}14`, 8)).absolute().top(0).left(0).size_full())
      .children(children);
  }

  tag(t, text) {
    return div().px(7).py(2).rounded(6).bg("#000000a0").text_size(11).text_color("#e5e5e5").child(text);
  }

  // A drag that starts at a point local to an element (x0) and follows the pointer through the window,
  // calling set with that element's local x. Positions come in zoomed pixels.
  dragStart(e, set, cx) {
    const s = settings().zoom || 1;
    this.drag = { x0: (e.local_position?.x ?? 0) / s, at: (e.position?.x ?? 0) / s, set };
    set(this.drag.x0);
    cx.notify();
  }

  dragMove(e, cx) {
    if (!this.drag) return;
    if (e.pressed_button !== "left") { this.drag = null; return; }
    this.drag.set(this.drag.x0 + (e.position?.x ?? 0) / (settings().zoom || 1) - this.drag.at);
    cx.notify();
  }

  body(t, size) {
    const view = this.view(t, size);
    if (!this.info || !this.dir) return view;
    // Every picture is drawn (1 px, nearly transparent) whatever the mode, so all three are decoded up
    // front and switching modes doesn't wait for one.
    return div().relative().size_full().child(view)
      .child(div().absolute().top(0).left(0).size(1).opacity(0.01).overflow_hidden()
        .children(["before.png", "after.png", "heat.png"].map(n => image(`${this.dir}/${n}`).size(1))));
  }

  view(t, size) {
    if (this.error) return v_flex().size_full().items_center().justify_center().gap(6).text_color(t.dim).text_size(12.5)
      .child(div().text_color(t.foreground).child("Can't compare this image")).child(this.error);
    if (!this.info) return v_flex().size_full().items_center().justify_center().text_size(12.5).text_color(t.dim)
      .child(this.busy ? "Comparing…" : "");
    const { width: W, height: H } = size;
    if (!this.both) {
      const at = this.fit(W, H);
      return div().relative().size_full().overflow_hidden()
        .child(this.frame(t, at, [this.picture(t, this.info.after ? "after.png" : "before.png", at.w, at.h)]))
        .child(h_flex().absolute().top(10).left(12).child(this.tag(t, this.info.after ? "New" : "Deleted")));
    }
    if (this.mode === "side") {
      const half = (W - 12) / 2, at = this.fit(half, H - 24);
      const side = (src, label, left) => div().absolute().top(24).left(left).w(half).h(H - 24)
        .child(this.frame(t, at, [this.picture(t, src, at.w, at.h)]))
        .child(h_flex().absolute().top(at.y - 22).left(at.x).gap(6).items_center().text_size(11.5).text_color(t.dim)
          .child(div().text_color(t.muted).child(label))
          .child(div().child(`${this.info[label === "Before" ? "before" : "after"].join(" × ")}`)));
      return div().relative().size_full().overflow_hidden()
        .child(side("before.png", "Before", 0))
        .child(side("after.png", "After", half + 12));
    }
    const at = this.fit(W, H - (this.mode === "fade" ? 48 : 0));
    if (this.mode === "heat") {
      const box = this.info.box, z = at.w / this.info.width;
      return div().relative().size_full().overflow_hidden()
        .child(this.frame(t, at, [
          this.picture(t, "heat.png", at.w, at.h),
          // A frame around a small change, so a few pixels in a large picture can be found.
          ...(box && (box[2] - box[0]) * (box[3] - box[1]) < this.info.total * 0.25 ? [div().absolute()
            .left(Math.max(0, box[0] * z - 4)).top(Math.max(0, box[1] * z - 4))
            .w((box[2] - box[0]) * z + 8).h((box[3] - box[1]) * z + 8).rounded(3).border_1().border_color("#ffffffb0")] : []),
        ]));
    }
    if (this.mode === "fade") {
      const track = 200;
      return div().relative().size_full().overflow_hidden()
        .child(this.frame(t, at, [
          this.picture(t, "before.png", at.w, at.h),
          this.picture(t, "after.png", at.w, at.h).opacity(this.fade),
        ]))
        .child(h_flex().absolute().bottom(14).left((W - track - 120) / 2).h(26).px(10).gap(10).items_center().rounded(13)
          .bg(t.raised).text_size(11.5).text_color(t.muted)
          .child("Before")
          .child(div().id("fade-track").relative().w(track).h(16).cursor_pointer()
            .on_mouse_down("left", (e, cx) => this.dragStart(e, x => { this.fade = Math.max(0, Math.min(1, (x - 6) / (track - 12))); }, cx))
            .on_window_mouse_move((e, cx) => this.dragMove(e, cx))
            .on_window_mouse_up("left", () => { this.drag = null; })
            .child(div().absolute().top(7).left(0).w(track).h(2).rounded(1).bg(t.border))
            .child(div().absolute().top(2).left(this.fade * (track - 12)).size(12).rounded(6).bg(t.foreground)))
          .child("After"));
    }
    // Swipe: the newer version underneath, the older one over it up to the handle.
    const cut = at.w * this.split;
    return div().id("swipe").relative().size_full().overflow_hidden().cursor_ew_resize()
      .on_mouse_down("left", (e, cx) => this.dragStart(e, x => { this.split = Math.max(0, Math.min(1, (x - at.x) / at.w)); }, cx))
      .on_window_mouse_move((e, cx) => this.dragMove(e, cx))
      .on_window_mouse_up("left", () => { this.drag = null; })
      .child(this.frame(t, at, [
        this.picture(t, "after.png", at.w, at.h),
        div().absolute().top(0).left(0).w(cut).h(at.h).overflow_hidden().child(this.picture(t, "before.png", at.w, at.h)),
      ]))
      .child(div().absolute().top(at.y).left(at.x + cut - 1).w(2).h(at.h).bg("#ffffff"))
      .child(h_flex().absolute().top(at.y + at.h / 2 - 14).left(at.x + cut - 14).size(28).rounded(14).items_center().justify_center()
        .bg("#ffffff").text_color("#111111").shadow_md()
        .child(svg("mods/hexxt-files/i/chevrons-left-right.svg").size(14)))
      .child(h_flex().absolute().top(at.y + 8).left(at.x + 8).child(this.tag(t, "Before")))
      .child(h_flex().absolute().top(at.y + 8).left(at.x + at.w - 52).child(this.tag(t, "After")));
  }

  status(t) {
    const left = [];
    if (this.info) {
      const { before, after } = this.info;
      left.push(div().child(before && after && before.join() !== after.join() ? `${before.join(" × ")} → ${after.join(" × ")}` : (after ?? before).join(" × ")));
      left.push(div().text_color(this.info.changed ? t.muted : t.dim).child(changeText(this.info)));
    }
    const right = [];
    if (this.both) {
      right.push(segmented(this, t, {
        id: "imgdiff-mode", size: "bar", current: this.mode,
        items: MODES.map(([key, label, long], i) => ({ key, label, tooltip: `${long} (${i + 1})` })),
        onSelect: (m, cx) => this.setMode(m, cx),
      }));
      right.push(sep(t));
    }
    return { left, right };
  }
}
