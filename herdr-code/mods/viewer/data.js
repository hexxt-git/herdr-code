// JSON, YAML and plists as a collapsible tree. JSON is parsed here (comments and trailing commas
// allowed); YAML goes through Ruby's standard YAML, plists through plutil or Python, both to JSON.
import { div, svg, uniform_list } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input } from "gpui-base";
import { exec, readTextFile, settings, notify } from "herdr";
import { extOf, fmtBytes, chip, message, sep, searchBox } from "./util.js";
import { stat, copyText } from "./sys.js";
import { segmented } from "./motion.js";

// A plist as JSON: plutil on macOS, else Python's plistlib (which refuses dates and data the same way).
const PLIST = `if command -v plutil >/dev/null; then plutil -convert json -r -o - "$1"
else python3 -c 'import json, plistlib, sys; print(json.dumps(plistlib.load(open(sys.argv[1], "rb")), indent=2))' "$1"; fi`;

const ROW = 24, MAX_NODES = 300000;

function stripJsonc(text) {
  let out = "", i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      i = i < 0 ? text.length : i + 2;
    } else { out += c; i++; }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

const typeOf = v => v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
const keyPart = k => typeof k === "number" ? `[${k}]` : /^[A-Za-z_$][\w$]*$/.test(k) ? `.${k}` : `[${JSON.stringify(k)}]`;

export class TreeKind {
  constructor(v) {
    this.v = v;
    this.ext = extOf(v.path);
    this.open = new Set([""]);
    this.query = "";
    this.filter = InputState.new({ placeholder: "Filter keys and values" });
    this.filter.on("change", (_e, cx) => { this.query = this.filter.value().trim().toLowerCase(); this.rows = null; cx.notify(); });
  }

  close() {
    this.filter.release();
  }

  async load(cx) {
    const { path, on } = this.v;
    try {
      const st = await stat("%z", [path], { on }).catch(() => null);
      this.bytes = st?.code === 0 ? Number(st.stdout.trim()) : null;
      if (this.bytes > 64 * 1024 * 1024) throw new Error(`Too large for the tree (${fmtBytes(this.bytes)}); use the text view`);
      let json;
      if (this.ext === "yaml" || this.ext === "yml") {
        const r = await exec("ruby", ["-ryaml", "-rjson", "-rdate", "-e",
          // Each document goes through safe_load on its own, which works on old and new Ruby alike.
          "docs = YAML.parse_stream(File.read(ARGV[0])).children.map { |d| s = Psych::Nodes::Stream.new; s.children << d; YAML.safe_load(s.to_yaml, permitted_classes: [Date, Time, Symbol], aliases: true) }; puts JSON.generate(docs.length == 1 ? docs[0] : docs)",
          path], { on, timeout: 60000 });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "Not valid YAML");
        json = r.stdout;
        this.format = "YAML";
      } else if (this.ext === "plist") {
        const r = await exec("sh", ["-c", PLIST, "plist", path], { on });
        if (r.code !== 0) throw new Error("This property list has dates or data that JSON can't hold; use the text view");
        json = r.stdout;
        this.format = "Property list";
      } else {
        const text = await readTextFile(path, { on });
        if (text === null) throw new Error("This file is no longer available");
        try { this.data = JSON.parse(text); } catch { this.data = JSON.parse(stripJsonc(text)); }
        this.format = "JSON";
      }
      if (json !== undefined) this.data = JSON.parse(json);
      this.count = this.countNodes(this.data);
      // Open the first two levels, unless that's already a lot.
      if (this.count < 2000) for (const [k] of this.children(this.data, "")) this.open.add(k);
      this.sel = "";
    } catch (e) {
      this.error = String(e?.message ?? e);
    } finally {
      cx.notify();
    }
  }

  countNodes(v, n = { c: 0 }) {
    if (n.c > MAX_NODES) return n.c;
    n.c++;
    if (v && typeof v === "object") for (const x of Array.isArray(v) ? v : Object.values(v)) this.countNodes(x, n);
    return n.c;
  }

  // [path, key, value] for each child of a container at `path`.
  children(v, path) {
    if (Array.isArray(v)) return v.map((x, i) => [path + keyPart(i), i, x]);
    if (v && typeof v === "object") return Object.entries(v).map(([k, x]) => [path + keyPart(k), k, x]);
    return [];
  }

  // Visible rows: open containers' children, or with a filter, every match with its ancestors.
  visible() {
    if (this.rows) return this.rows;
    const rows = [], q = this.query;
    const walk = (v, path, key, depth) => {
      if (rows.length > MAX_NODES) return false;
      const kids = this.children(v, path);
      let hit = !q || String(key ?? "").toLowerCase().includes(q) || (typeof v !== "object" && String(v).toLowerCase().includes(q));
      const row = { path, key, value: v, depth, type: typeOf(v), size: kids.length };
      const at = rows.length;
      rows.push(row);
      let childHit = false;
      if (q || this.open.has(path)) for (const [p, k, x] of kids) childHit = walk(x, p, k, depth + 1) || childHit;
      if (q && !hit && !childHit) { rows.length = at; return false; }
      row.openShown = q ? childHit : this.open.has(path);
      return hit || childHit;
    };
    walk(this.data, "", null, 0);
    return (this.rows = rows);
  }

  find(path) {
    let v = this.data;
    const re = /\.([A-Za-z_$][\w$]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/g;
    let m;
    while ((m = re.exec(path))) v = v?.[m[1] ?? (m[2] !== undefined ? Number(m[2]) : JSON.parse(m[3]))];
    return v;
  }

  toggle(path, cx) {
    if (this.open.has(path)) this.open.delete(path); else this.open.add(path);
    this.rows = null;
    cx.notify();
  }

  setAll(open, cx) {
    this.open = new Set([""]);
    if (open) {
      const walk = (v, path, depth) => {
        if (depth > 40 || this.open.size > 20000) return;
        this.open.add(path);
        for (const [p, , x] of this.children(v, path)) if (x && typeof x === "object") walk(x, p, depth + 1);
      };
      walk(this.data, "", 0);
    }
    this.rows = null;
    cx.notify();
  }

  copy(path) {
    const v = this.find(path);
    const text = typeof v === "string" ? v : JSON.stringify(v, null, 2);
    copyText(text ?? "").then(() => notify({ title: "Value copied", timeout: 1200 })).catch(() => {});
  }

  command(c, cx) {
    if (c === "expand-all") this.setAll(true, cx);
    else if (c === "collapse-all") this.setAll(false, cx);
  }

  key(e, cx) {
    const k = e.keystroke;
    if (k === "cmd-f") { this.filter.focus(); return; }
    if (k === "escape" && this.query) { this.filter.set_value(""); this.query = ""; this.rows = null; cx.notify(); return; }
    const rows = this.visible(), i = rows.findIndex(r => r.path === this.sel);
    const row = rows[i];
    if (k === "cmd-c" && row) return this.copy(row.path);
    if (k === "cmd-shift-c" && row) {
      copyText(`$${row.path}`).then(() => notify({ title: "Path copied", timeout: 1200 })).catch(() => {});
      return;
    }
    if (k === "down" || k === "up") { const n = rows[Math.max(0, Math.min(rows.length - 1, i + (k === "down" ? 1 : -1)))]; if (n) this.sel = n.path; cx.notify(); return; }
    if (!row) return;
    if ((k === "right" || k === "enter" || k === "space") && row.size && !this.open.has(row.path)) return this.toggle(row.path, cx);
    if ((k === "left" || k === "enter" || k === "space") && row.size && this.open.has(row.path)) return this.toggle(row.path, cx);
    if (k === "left" && row.depth > 0) { const parent = rows.slice(0, i).reverse().find(r => r.depth < row.depth); if (parent) { this.sel = parent.path; cx.notify(); } }
  }

  // "$ › items › 3 › name", each step selectable.
  crumbs(t) {
    const parts = [], re = /\.([A-Za-z_$][\w$]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/g;
    let m, acc = "";
    parts.push(["$", ""]);
    while ((m = re.exec(this.sel ?? ""))) { acc += m[0]; parts.push([m[1] ?? m[2] ?? JSON.parse(m[3]), acc]); }
    const out = [];
    parts.forEach(([label, path], i) => {
      if (i) out.push(svg("mods/viewer/icons/chevron-right.svg").size(11).flex_none().text_color(t.dim));
      out.push(div().id(`crumb-${i}`).px(4).rounded(4).flex_none().cursor_pointer().max_w(220).truncate()
        .text_color(i === parts.length - 1 ? t.foreground : t.muted).hover(s => s.bg(t.hover))
        .accessibility_label(`Select ${i ? label : "the root"}`)
        .on_click((_e, cx) => { this.sel = path; cx.notify(); }).child(String(label)));
    });
    return out;
  }

  value(t, r) {
    if (r.type === "object") return div().text_color(t.dim).child(r.size ? `{ ${r.size} }` : "{}");
    if (r.type === "array") return div().text_color(t.dim).child(r.size ? `[ ${r.size} ]` : "[]");
    if (r.type === "string") return div().min_w(0).truncate().text_color(t.ansi2).child(JSON.stringify(r.value).slice(0, 400));
    if (r.type === "number") return div().text_color(t.ansi3).child(String(r.value));
    if (r.type === "boolean") return div().text_color(t.ansi5).child(String(r.value));
    return div().text_color(t.dim).child("null");
  }

  body(t) {
    if (this.error) return message(t, "Can't show this as a tree", this.error);
    if (this.data === undefined) return message(t, "Loading…");
    const rows = this.visible(), s = settings();
    const listH = Math.max(0, this.v.size.height - 36 - 30);
    const list = uniform_list("tree-rows", rows.length, i => rows[i].path || "$", range => {
      const out = [];
      for (let i = range.start; i < range.end; i++) {
        const r = rows[i], on = r.path === this.sel;
        out.push(h_flex().h(ROW).w_full().pl(12 + r.depth * 16).pr(12).gap(6).items_center().when(on, el => el.bg(t.selected))
          .child(div().w(12).flex_none().flex().items_center().justify_center().text_color(t.dim)
            .when(r.size > 0, el => el.child(svg(`mods/viewer/icons/chevron-${r.openShown ? "down" : "right"}.svg`).size(11))))
          .when(r.key !== null, el => el.child(h_flex().flex_none().max_w(320).overflow_hidden()
            .child(div().min_w(0).truncate().text_color(typeof r.key === "number" ? t.dim : t.ansi4).child(typeof r.key === "number" ? String(r.key) : r.key))
            .child(div().flex_none().text_color(t.dim).child(":"))))
          .child(this.value(t, r)));
      }
      return out;
    }).h(listH).w_full().on_item_click((key, cx) => {
      const path = key === "$" ? "" : key, r = rows.find(x => x.path === path);
      if (this.sel === path && r?.size) this.toggle(path, cx);
      this.sel = path;
      cx.notify();
    });
    const toolbar = h_flex().h(36).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .child(searchBox(t, "tree-filter", "Filter keys and values (⌘F)", this.filter, Input.new(this.filter), Boolean(this.query)))
      .child(h_flex().flex_1().min_w(0).gap(2).items_center().overflow_hidden().text_size(12).children(this.crumbs(t)))
      .child(chip(t, "tree-expand", "Expand all", cx => this.setAll(true, cx)))
      .child(chip(t, "tree-collapse", "Collapse all", cx => this.setAll(false, cx)));
    return v_flex().size_full()
      .child(toolbar)
      .child(div().relative().flex_1().min_h(0).font_family(s.font_family).text_size(12.5)
        .child(list)
        .child(Scrollbar.vertical("tree-rows").absolute().top(0).left(0).right(0).bottom(0))
        .when(this.query && !rows.length, el => el.child(div().absolute().top(24).left(0).right(0).text_center().text_size(12.5).text_color(t.dim).child("Nothing matches"))));
  }

  status(t) {
    const left = [div().child(this.format ?? "Data")];
    if (this.count) left.push(div().child(`${this.count.toLocaleString()}${this.count > MAX_NODES ? "+" : ""} values`));
    if (this.bytes != null) left.push(div().child(fmtBytes(this.bytes)));
    const right = [];
    if (this.ext !== "plist") right.push(viewSwitch(t, "tree", this.v), sep(t));
    return { left, right };
  }
}

// The Text | Tree control, shared by the text and tree views of the same file.
export function viewSwitch(t, current, v) {
  return segmented(v, t, {
    id: "data-view", size: "bar", current,
    items: [{ key: "text", label: "Text" }, { key: "tree", label: "Tree" }],
    onSelect: (kind, cx) => v.switchKind(kind, cx),
  });
}
