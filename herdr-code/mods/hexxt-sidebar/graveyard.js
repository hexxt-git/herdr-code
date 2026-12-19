// Graveyard: agent sessions that ended (the terminal closed, or the agent exited back to its shell), newest
// first, kept in localStorage "graveyard". A Claude Code grave resumes its session on click.
import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { terminals, panes, spaces, machines, run, home } from "herdr";
import * as fs from "fs/promises";

const KEEP = 40;
const MAX_AGE = 30 * 86400000;

function ago(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function load() {
  try {
    const list = JSON.parse(localStorage.getItem("graveyard") ?? "[]");
    return Array.isArray(list) ? list.filter(g => g && typeof g === "object" && Date.now() - g.died < MAX_AGE) : [];
  } catch { return []; }
}

// Claude Code keeps a session's transcript at ~/.claude/projects/<folder, non-alphanumerics as "-">/<id>.jsonl.
// The session that ended is the one last written by the time its agent went away.
async function claudeSession(cwd, born, died) {
  const dir = `${home()}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, "-")}`;
  let best = null;
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (!name.endsWith(".jsonl")) continue;
    const at = (await fs.stat(`${dir}/${name}`).catch(() => null))?.mtimeMs;
    if (at && at >= born && at <= died + 60000 && (!best || at > best.at)) best = { id: name.slice(0, -6), at };
  }
  return best?.id ?? null;
}

export class Graveyard {
  constructor(persist) {
    this.persist = persist;
    this.graves = load();
    // Agents seen on the last render: address -> what its grave would say. Starts empty after a start or a
    // reload, so agents that haven't reported yet never count as gone.
    this.alive = new Map();
  }

  save() {
    if (this.persist) localStorage.setItem("graveyard", JSON.stringify(this.graves));
  }

  // list: agents(); labels: address -> { label } from the Agents list, when it drew titles.
  watch(list, labels) {
    const cwd = new Map(panes().filter(p => p.terminal).map(p => [p.terminal, p.cwd]));
    const now = Date.now();
    const present = new Set(list.map(a => a.address));
    const all = terminals();
    let buried = false;
    for (const [address, soul] of this.alive) {
      if (present.has(address)) continue;
      const terminal = all.find(k => k.address === address);
      // Not gone: still running its agent, or its machine is out of reach (it may come back).
      if (!all.length || (terminal?.state === "live" && terminal.program?.agent)) continue;
      if (!terminal && address.includes("/")) {
        const machine = machines().find(m => m.name === address.split("/")[0]);
        if (machine?.layout !== "ready") continue;
      }
      this.alive.delete(address);
      if (!this.persist) continue;
      this.graves.unshift({ ...soul, died: now });
      buried = true;
    }
    for (const a of list) {
      const was = this.alive.get(a.address);
      const { key, name, icon, tint } = a.program ?? {};
      this.alive.set(a.address, {
        address: a.address,
        name: labels?.get(a.address)?.label || was?.name || a.tab_name || a.program?.name || a.address,
        program: { key, name, icon, tint },
        space: a.space,
        space_name: a.space_name,
        cwd: cwd.get(a.address) ?? was?.cwd ?? null,
        born: was?.born ?? now,
      });
    }
    if (buried) {
      this.graves = this.graves.slice(0, KEEP);
      this.save();
    }
  }

  remove(grave, cx) {
    this.graves = this.graves.filter(g => g !== grave);
    this.save();
    cx.notify();
  }

  canResume(g) {
    return g.program?.key === "claude" && Boolean(g.cwd) && !g.address.includes("/");
  }

  resume(g, cx) {
    cx.spawn(async cx => {
      const id = await claudeSession(g.cwd, g.born, g.died);
      const argv = id ? ["claude", "--resume", id] : ["claude"];
      const space = spaces().find(s => s.id === g.space && !s.machine);
      if (space) run("tab.new", { space: space.id, folder: g.cwd, argv });
      else run("space.new", { folder: g.cwd, argv, machine: "" });
      this.remove(g, cx);
    });
  }

  // The agent's logo struck through in red.
  stone(t, program) {
    const logo = !program?.icon ? null : program.tint
      ? svg(program.icon).size(16).text_color(t.foreground)
      : image(program.icon).size(16);
    return h_flex().relative().size(20).flex_none().justify_center().items_center()
      .when(Boolean(logo), el => el.child(logo))
      .child(image("mods/hexxt-sidebar/slash.svg").absolute().left(0).top(0).size(20));
  }

  rows(t) {
    const now = Date.now();
    return this.graves.map(g => {
      const id = `${g.address}-${g.died}`;
      const resumable = this.canResume(g);
      const hovered = this.hovered === id;
      const lived = ago(g.died - g.born);
      return h_flex().id(`grave-${id}`).h(34).px(8).gap(8).rounded(7).flex_none().items_center()
        .hover(s => s.bg(t.hover)).when(resumable, el => el.cursor_pointer().on_click((_e, cx) => this.resume(g, cx)))
        .tooltip([g.program?.name, g.space_name, g.cwd?.replace(home(), "~"), `ran ${lived}`, resumable ? "Click to resume" : null].filter(Boolean).join(" · "))
        .on_hover((over, cx) => {
          if (over) this.hovered = id;
          else if (this.hovered === id) this.hovered = null;
          cx.notify();
        })
        .child(this.stone(t, g.program))
        .child(h_flex().flex_1().min_w(0).items_center().gap(5)
          .child(div().min_w(0).max_w(140).truncate().text_color(t.muted).child(g.name))
          .when(Boolean(g.space_name) && g.space_name !== g.name, el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${g.space_name}`))))
        .when(hovered, el => el.child(div().id(`grave-remove-${id}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Remove")
          .on_click((_e, cx) => { cx.stop_propagation(); this.remove(g, cx); })
          .child(svg("mods/workspace-chrome/x.svg").size(13))))
        .when(!hovered, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(ago(now - g.died))));
    });
  }
}
