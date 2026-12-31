// Servers: programs in Herdr terminals that listen on a TCP port, shown in their own
// sidebar block under the agents list with their project's logo. Click a row to go to its terminal, the
// arrow to open it in the browser.
//
// How a server is found, every few seconds while the window shows:
//   1. `lsof` lists every TCP socket in LISTEN state this user owns, with its pid.
//   2. `ps` gives the process tree. Each listener is walked up its ancestors until
//      one is a Herdr terminal's own process (its shell); that terminal owns it.
//      Listeners outside Herdr's terminals are left out.
//   3. A chain through an agent (Claude Code, omp, Codex, ...) is left out: their MCP
//      helpers, IDE bridges and anything an agent starts on its own are the agent's.
//   4. detect.js names it from the chain (vite, next.js, uvicorn, rails, postgres, ...),
//      drops Node's debugger port, and worker processes sharing one port count once.
//   5. Docker: a terminal running `docker compose up` / `docker run` gets the
//      containers it started (matched by compose folder or image), with their ports.
//   6. The server's folder gives the project: its name and logo.
// Only this computer's terminals are looked at.
//
// ServerScan looks and shows or hides the block; ServerList draws what it found. The scan runs in the
// sidebar's footer copy: Herdr doesn't start a copy whose block is hidden, so the block can't unhide itself.
//
// The Containers tab lists every running container (`docker ps`, colima or Docker Desktop),
// grouped by compose project, with testcontainers runs folded into one group.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, hc, run, terminals, panes, window, checking, shared, setShared } from "herdr";
import { Logos } from "./logos.js";
import { spaceMark } from "./spaces.js";
import { nameOf, isAgent, serverPorts, allContainers, containerName } from "./detect.js";
import { openPath } from "./sys.js";
import { segmented } from "./motion.js";

// Each look runs lsof and ps over every process on the machine (~150 ms of CPU), so it runs every 10 s
// while the window is in front, and at once when a terminal starts or ends.
const EVERY = 10000;
const DOCKER = /(^|\/)(docker|podman)(\s+compose)?\s.*\b(up|run|start|watch)\b|(^|\/)docker-compose\s.*\bup\b/;
const base = (p) => (p ?? "").replace(/\/+$/, "").split("/").pop();

// "-Fpn" output -> Map pid -> [names].
function lsofFields(text) {
  const out = new Map();
  let pid = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) (out.get(pid) ?? out.set(pid, []).get(pid)).push(line.slice(1));
  }
  return out;
}

// What the last scan found, shared between the sidebar's copies:
// { list: [{ key, terminal, pid, tool, ports, cwd }], containers: allContainers() of `docker ps` }
const FOUND = "hexxt-sidebar.servers";
const latest = () => shared(FOUND) ?? { list: [], containers: [] };

// New on every load of this file: saving a mod file stops the old build's timers, so main.js rebuilds
// ServerScan and ServerList when it changes.
export const SERVERS_BUILD = Symbol("servers");

export class ServerScan {
  // block: the layout block showing the list, hidden while there's nothing to list.
  constructor(cx, block) {
    this.block = block;
    this.rootPid = {};   // terminal address -> its process id
    this.busy = false;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(EVERY, (cx) => { if (window()?.visible && window()?.active !== false) this.refresh(cx); });
    // A look when a terminal starts, ends or changes program (a dev server starting in a shell).
    cx.timer.every(1000, (cx) => {
      if (!window()?.visible) return;
      const live = terminals().filter((t) => t.state === "live").map((t) => `${t.address}:${t.program?.name ?? ""}`).join();
      if (this.liveSeen !== undefined && live !== this.liveSeen) this.refresh(cx);
      this.liveSeen = live;
    });
  }

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async () => {
      try {
        const [list, containers] = await Promise.all([this.scan().catch(() => latest().list), this.scanContainers()]);
        const text = JSON.stringify([list, containers]);
        if (text !== this.sent) {
          this.sent = text;
          setShared(FOUND, { list, containers });
        }
        const any = list.length > 0 || containers.length > 0;
        if (any !== this.blockShown) {
          this.blockShown = any;
          run(any ? "layout.show" : "layout.hide", { id: this.block });
        }
      } finally {
        this.busy = false;
      }
    });
  }

  // No docker, or its VM stopped (colima stop): no containers, quietly.
  async scanContainers() {
    try {
      const r = await exec("docker", ["ps", "--format", "{{json .}}"], { timeout: 5000 });
      if (r.code !== 0) return [];
      return allContainers(r.stdout).sort((a, b) =>
        (a.project ?? "~").localeCompare(b.project ?? "~") || containerName(a).localeCompare(containerName(b)));
    } catch {
      return [];
    }
  }

  async scan() {
    // Running terminals on this computer, and their shells' process ids (asked once each).
    const live = terminals().filter((t) => t.state === "live" && !String(t.address).includes("/"));
    const known = new Set(live.map((t) => t.address));
    for (const a of Object.keys(this.rootPid)) if (!known.has(a)) delete this.rootPid[a];
    await Promise.all(live.filter((t) => !this.rootPid[t.address]).map(async (t) => {
      const r = await hc(["get", t.address, "--json"]);
      if (r.code === 0) this.rootPid[t.address] = JSON.parse(r.stdout).pid;
    }));
    const roots = new Map(live.filter((t) => this.rootPid[t.address]).map((t) => [this.rootPid[t.address], t.address]));
    if (!roots.size) return [];

    const [ls, ps] = await Promise.all([
      exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"], { timeout: 8000 }),
      exec("ps", ["-axo", "pid=,ppid=,args="], { timeout: 8000 }),
    ]);
    const procs = new Map();
    for (const line of ps.stdout.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), args: m[3] });
    }
    // A process's chain up to its terminal's shell: { terminal, chain } or null
    // (outside Herdr, or under an agent).
    const owner = (pid) => {
      const chain = [];
      for (let at = pid, depth = 0; at > 1 && depth < 60; depth++) {
        if (roots.has(at)) return { terminal: roots.get(at), chain };
        const proc = procs.get(at);
        if (!proc || isAgent(proc.args)) return null;
        chain.push(proc.args);
        at = proc.ppid;
      }
      return null;
    };

    const found = new Map(); // terminal + ports -> server (workers sharing a port count once)
    for (const [pid, names] of lsofFields(ls.stdout)) {
      const own = owner(pid);
      if (!own || !own.chain.length) continue;
      const raw = [...new Set(names.map((n) => Number(/:(\d+)$/.exec(n)?.[1])).filter(Boolean))].sort((a, b) => a - b);
      const ports = serverPorts(raw, own.chain[0]);
      if (!ports.length) continue;
      const key = `${own.terminal}:${ports.join(",")}`;
      const prev = found.get(key);
      // Keep the process nearest the shell (a master, not its workers).
      if (!prev || own.chain.length < prev.depth)
        found.set(key, { key, terminal: own.terminal, pid, tool: nameOf(own.chain), ports, depth: own.chain.length });
    }

    // Docker: containers started from a terminal (compose up, run), listed with that terminal.
    const dockers = [];
    for (const [pid, proc] of procs) if (DOCKER.test(proc.args)) {
      const own = owner(pid);
      if (own) dockers.push({ pid, terminal: own.terminal, args: proc.args });
    }

    const servers = [...found.values()];
    const pids = [...servers.map((s) => s.pid), ...dockers.map((d) => d.pid)];
    const cwd = pids.length ? lsofFields((await exec("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"], { timeout: 8000 })).stdout) : new Map();
    for (const s of servers) { s.cwd = cwd.get(s.pid)?.[0] ?? null; delete s.depth; }

    if (dockers.length) {
      try {
        const r = await exec("docker", ["ps", "--format", "{{json .}}"], { timeout: 5000 });
        const containers = r.code === 0 ? allContainers(r.stdout).filter((c) => c.ports.length) : [];
        const taken = new Set();
        for (const d of dockers) {
          const dir = cwd.get(d.pid)?.[0] ?? null;
          for (const c of containers) {
            if (taken.has(c.id)) continue;
            const inFolder = c.folder && dir && (c.folder === dir || c.folder.startsWith(dir + "/") || dir.startsWith(c.folder + "/"));
            const byRun = !c.folder && (d.args.includes(` ${c.image}`) || d.args.includes(` ${c.image.replace(/:[^/]*$/, "")}`) || d.args.includes(`--name ${c.name}`) || d.args.includes(`--name=${c.name}`));
            if (!inFolder && !byRun) continue;
            taken.add(c.id);
            servers.push({ key: `${d.terminal}:docker:${c.id}`, terminal: d.terminal, pid: d.pid, tool: containerName(c), ports: c.ports, cwd: c.folder ?? dir, docker: true });
          }
        }
      } catch {}
    }
    return servers.sort((a, b) => a.ports[0] - b.ports[0]);
  }
}

export class ServerList {
  constructor(cx) {
    this.logos = new Logos();
    this.view = localStorage.getItem("servers.view") === "containers" ? "containers" : "servers";
    if (checking()) return;
    // Logo lookups the rows ask for while drawing.
    cx.timer.every(1000, (cx) => this.logos.start(cx));
  }

  get list() { return latest().list; }
  get containers() { return latest().containers; }

  any() {
    return this.list.length > 0 || this.containers.length > 0;
  }

  // Containers publishing a port that no terminal's server row already shows.
  dockerServers() {
    const listed = new Set(this.list.filter((s) => s.docker).map((s) => s.key.split(":docker:")[1]));
    return this.containers.filter((c) => c.ports.length && !listed.has(c.id));
  }

  serverCount() {
    return this.list.length + this.dockerServers().length;
  }

  shown() {
    if (!this.containers.length) return "servers";
    if (!this.serverCount()) return "containers";
    return this.view;
  }

  show(view, cx) {
    this.view = view;
    localStorage.setItem("servers.view", view);
    cx.notify();
  }

  // A project's name: its checkout's folder, with the app folder when it runs deeper in (a monorepo).
  name(s) {
    if (!s.cwd) return s.tool;
    const root = this.logos.found[s.cwd]?.root;
    if (!root || root === s.cwd) return base(s.cwd);
    return `${base(root)} · ${base(s.cwd)}`;
  }

  // The checkout's own name, for a group whose servers run in different app folders.
  project(s) {
    return base(this.logos.found[s.cwd]?.root ?? s.cwd) || s.tool;
  }

  go(s) {
    const pane = panes().find((p) => p.terminal === s.terminal);
    run(pane ? "pane.focus" : "terminal.peek", { terminal: s.terminal });
  }

  // Servers started from one terminal (a monorepo's dev task, say) as one group: one block, the logo once.
  groups() {
    const by = new Map();
    for (const s of this.list) (by.get(s.terminal) ?? by.set(s.terminal, []).get(s.terminal)).push(s);
    return [...by.values()];
  }

  // One server's line: its app folder (in a group), tool and ports, and the open-in-browser arrow.
  serverRow(t, s, inGroup) {
    const ports = `:${s.ports.join(", :")}`;
    return h_flex().id(`server-${s.key}`).h(22).flex_none().gap(5).items_center().text_size(11.5).text_color(t.dim)
      .when(inGroup, (el) => el.child(div().flex_none().text_color(t.muted).child(base(s.cwd) || s.tool)))
      .child(div().flex_none().child(s.docker ? `${s.tool} · docker` : s.tool))
      .child(div().flex_1().min_w(0).truncate().child(ports))
      .child(this.openButton(t, `server-open-${s.key}`, s.ports[0]));
  }

  openButton(t, id, port) {
    const url = `http://localhost:${port}`;
    return div().id(id).flex_none().size(22).flex().items_center().justify_center().rounded(5).text_color(t.dim)
      .hover((st) => st.bg(t.raised).text_color(t.foreground)).tooltip(`Open ${url}`).accessibility_label(`Open ${url}`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); openPath(url); })
      .child(svg("mods/hexxt-sidebar/arrow-up-right.svg").size(13));
  }

  // Compose projects together, a testcontainers run together, anything else on its own.
  containerGroups(list) {
    const by = new Map();
    for (const c of list) {
      const key = c.project ? `p:${c.project}` : c.session ? "testcontainers" : `c:${c.id}`;
      (by.get(key) ?? by.set(key, []).get(key)).push(c);
    }
    return [...by.values()];
  }

  containerTitle(group) {
    const [lead] = group;
    if (lead.project) return lead.project;
    if (lead.session) return "testcontainers";
    return lead.name;
  }

  containerRow(t, c) {
    const image = base(c.image.replace(/@.*$/, ""));
    return h_flex().id(`container-${c.id}`).h(22).flex_none().gap(5).items_center().text_size(11.5).text_color(t.dim)
      .tooltip(`${c.name} · ${c.image}${c.health ? ` · ${c.health}` : ""}`)
      .child(div().flex_none().text_color(c.health === "unhealthy" ? t.blocked : t.muted).child(containerName(c)))
      .child(div().flex_1().min_w(0).truncate().child(c.ports.length ? `${image}  :${c.ports.join(", :")}` : image))
      .when(c.ports.length > 0, (el) => el.child(this.openButton(t, `container-open-${c.id}`, c.ports[0])));
  }

  containerItems(t, narrow, list) {
    return this.containerGroups(list).map((group) => {
      const [lead] = group;
      const title = this.containerTitle(group);
      const mark = spaceMark(this.logos.of({ machine: null }, lead.folder), title, t, t.ansi4, narrow ? 20 : 16);
      if (narrow) return h_flex().flex_none().justify_center().child(h_flex().id(`container-group-${lead.id}`).relative().w(32).h(30)
        .justify_center().items_center().rounded(7)
        .tooltip(group.map((c) => `${containerName(c)} · ${c.image}${c.ports.length ? ` · :${c.ports.join(", :")}` : ""}`).join("\n"))
        .child(mark)
        .when(group.length > 1, (el) => el.child(h_flex().absolute().right(1).bottom(1).min_w(14).h(14).px(3).rounded(7)
          .border_2().border_color(t.chrome).bg(t.raised).items_center().justify_center()
          .text_size(9).font_semibold().text_color(t.foreground).child(String(group.length)))));
      return h_flex().id(`container-group-${lead.id}`).flex_none().px(8).gap(9).items_start().rounded(7).text_color(t.muted)
        .child(div().pt(11).flex_none().child(mark))
        .child(v_flex().flex_1().min_w(0).py(5)
          .child(div().h(18).truncate().text_size(13).child(title))
          .children(group.map((c) => this.containerRow(t, c))));
    });
  }

  header(t, view) {
    const servers = this.serverCount();
    const both = servers > 0 && this.containers.length > 0;
    const row = h_flex().h(28).flex_none().px(10).gap(2).items_center().text_size(11.5).font_medium().text_color(t.dim);
    if (!both) return row.px(16).gap(6).child(view === "servers" ? "Servers" : "Containers")
      .child(div().opacity(0.8).child(String(view === "servers" ? servers : this.containers.length)));
    return h_flex().h(32).flex_none().px(8).items_center().child(segmented(this, t, {
      id: "servers-view",
      items: [{ key: "servers", label: "Servers", count: servers }, { key: "containers", label: "Containers", count: this.containers.length }],
      current: view,
      onSelect: (next, cx) => this.show(next, cx),
    }));
  }

  rows(t, narrow) {
    if (!this.any()) return null;
    const view = this.shown();
    const items = view === "containers" ? this.containerItems(t, narrow, this.containers)
      : [...this.serverItems(t, narrow), ...this.containerItems(t, narrow, this.dockerServers())];
    return v_flex().size_full().min_h(0).pt(4)
      .when(!narrow, (el) => el.child(this.header(t, view)))
      .child(v_flex().id("sheet-servers").flex_1().min_h(0).px(narrow ? 0 : 8).pb(6).gap(2).overflow_y_scrollbar().mode("hover").children(items));
  }

  serverItems(t, narrow) {
    const focusedTerminal = panes().find((p) => p.focused)?.terminal;
    return this.groups().map((group) => {
      const [lead] = group;
      const mark = spaceMark(this.logos.of({ machine: null }, lead.cwd), this.name(lead), t, t.ansi2, narrow ? 20 : 16);
      const on = lead.terminal === focusedTerminal;
      if (narrow) return h_flex().flex_none().justify_center().child(h_flex().id(`server-${lead.key}`).relative().w(32).h(30)
        .justify_center().items_center().rounded(7).when(on, (el) => el.bg(t.selected)).hover((st) => st.bg(t.hover)).cursor_pointer()
        .tooltip(group.map((s) => `${this.name(s)} · ${s.tool} · :${s.ports.join(", :")}`).join("\n"))
        .on_click(() => this.go(lead)).child(mark)
        .when(group.length > 1, (el) => el.child(h_flex().absolute().right(1).bottom(1).min_w(14).h(14).px(3).rounded(7)
          .border_2().border_color(t.chrome).bg(t.raised).items_center().justify_center()
          .text_size(9).font_semibold().text_color(t.foreground).child(String(group.length)))));
      return h_flex().id(`server-group-${lead.key}`).flex_none().px(8).gap(9).items_start().rounded(7)
        .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((st) => st.bg(t.hover)))
        .text_color(on ? t.foreground : t.muted).cursor_pointer().on_click(() => this.go(lead))
        .child(div().pt(11).flex_none().child(mark))
        .child(v_flex().flex_1().min_w(0).py(5)
          .child(div().h(18).truncate().text_size(13).child(group.length > 1 ? this.project(lead) : this.name(lead)))
          .children(group.map((s) => this.serverRow(t, s, group.length > 1))));
    });
  }
}
