// Claude Code's own subagents (the Agent tool) run inside the agent's process, so Herdr never sees them as
// terminals. Two sources, together:
//   - The hook bin/claude-subagents (SubagentStart / SubagentStop in ~/.claude/settings.json) records each one
//     under .state/subagents/<terminal>/<agent id>.json, with its title from Claude Code's meta.json.
//   - Claude Code's agent panel under the prompt, read off the terminal's screen. SubagentStop fires whenever a
//     subagent's turn pauses, also while it waits on its own background shells for minutes ("waiting on 1
//     shell · <title> · since 6:20 PM"); the panel keeps listing it until it is really done.
// A subagent counts as running while the panel lists it, or from its start until its first stop. It stays shown
// for a minute after that.
import { appHome, watchFolder, checking, exec, window } from "herdr";
import { readdir, readFile, mkdir } from "fs/promises";

export const LINGER = 60000;
// Panels are read every few seconds, only for agents with a subagent started in the last few hours.
const PANEL_EVERY = 3000, RECENT = 6 * 3600000;
const MARKS = ["◯", "⏺", "●", "○"];

// The agent panel's rows: the marked lines below the prompt (the last "❯" line under a rule).
export function panelRows(text) {
  const lines = text.split("\n");
  let prompt = -1;
  for (let i = lines.length - 1; i > 0; i--) {
    if (lines[i].trimStart().startsWith("❯") && lines[i - 1].trim().startsWith("─")) { prompt = i; break; }
  }
  if (prompt < 0) return null;
  return lines.slice(prompt + 1).filter(l => MARKS.includes(l.trimStart()[0]) && !/\smain\s*$/.test(l));
}

// Whether a panel row names this title: a column of its own ("  Fox two   5s") or a " · " piece
// ("waiting on 1 shell · Fox two · since"). A narrow screen may cut it short with "…".
function rowNames(row, title) {
  return row.trimStart().slice(1).split(/ · |\s{2,}/).some(piece => {
    const text = piece.trim();
    return text === title || (text.endsWith("…") && text.length > 6 && title.startsWith(text.slice(0, -1).trimEnd()));
  });
}

export class SubagentStore {
  constructor(cx) {
    this.byTerminal = new Map();   // terminal address -> [{ id, title, type, session, started, ended }], oldest first
    this.panels = new Map();       // terminal address -> the panel's rows, last read (null: no panel on screen)
    this.lastListed = new Map();   // subagent id -> when the panel last listed it
    this.titles = new Map();       // meta.json path -> the Agent tool's description
    this.dir = `${appHome()}/mods/hexxt-sidebar/.state/subagents`;
    if (checking()) return;
    cx.spawn(async cx => {
      await mkdir(this.dir, { recursive: true }).catch(() => {});
      for (;;) {
        const untitled = await this.load();
        cx.notify();
        // The title lands in meta.json a few seconds after the record: look again each second until then.
        const watch = watchFolder(this.dir);
        try { await (untitled ? Promise.race([watch, cx.sleep(1000)]) : watch); }
        catch { await cx.sleep(5000); }
        watch.cancel?.();
      }
    });
    cx.timer.every(PANEL_EVERY, cx => { if (window()?.visible) this.readPanels(cx); });
  }

  // Reads every record; says whether a recent one still waits for its title.
  async load() {
    const next = new Map(), now = Date.now();
    let untitled = false;
    for (const terminal of await readdir(this.dir).catch(() => [])) {
      const list = [];
      for (const name of await readdir(`${this.dir}/${terminal}`).catch(() => [])) {
        if (!name.endsWith(".json")) continue;
        let s;
        try { s = JSON.parse(await readFile(`${this.dir}/${terminal}/${name}`, "utf8")); } catch { continue; }
        if (!s.title && s.meta) {
          if (!this.titles.has(s.meta)) {
            try { this.titles.set(s.meta, JSON.parse(await readFile(s.meta, "utf8")).description || ""); } catch {}
          }
          s.title = this.titles.get(s.meta) || null;
          if (!s.title && now - s.started < 120000) untitled = true;
        }
        list.push(s);
      }
      if (list.length) next.set(terminal, list.sort((a, b) => a.started - b.started));
    }
    this.byTerminal = next;
    return untitled;
  }

  readPanels(cx) {
    if (this.reading) return;
    const now = Date.now();
    const terminals = [...this.byTerminal].filter(([t, list]) => !t.includes("/") && list.some(s => now - s.started < RECENT)).map(([t]) => t);
    if (!terminals.length) return;
    this.reading = true;
    cx.spawn(async cx => {
      let changed = false;
      for (const terminal of terminals) {
        let rows = null;
        try {
          const r = await exec("hc", ["read", terminal, "--json"], { timeout: 5000 });
          if (r.code === 0) rows = panelRows(JSON.parse(r.stdout).text ?? "");
        } catch {}
        if (JSON.stringify(rows) !== JSON.stringify(this.panels.get(terminal) ?? null)) changed = true;
        this.panels.set(terminal, rows);
        if (rows) for (const id of this.listedIds(terminal)) this.lastListed.set(id, Date.now());
      }
      this.reading = false;
      // A redraw also when someone's minute is up.
      if (changed || this.untilExpiry(Date.now()) !== null) cx.notify();
    });
  }

  // The records the panel lists right now: for each row, the newest record of its session with that title
  // not already taken by another row.
  listedIds(terminal) {
    const rows = this.panels.get(terminal), list = this.byTerminal.get(terminal) ?? [];
    if (!rows?.length || !list.length) return [];
    const session = list.at(-1).session, taken = new Set();
    const candidates = list.filter(s => s.session === session && s.title).reverse();
    for (const row of rows) {
      const match = candidates.find(s => !taken.has(s.id) && rowNames(row, s.title));
      if (match) taken.add(match.id);
    }
    return [...taken];
  }

  // What to show under an agent: running subagents (on its panel, or started this turn and not stopped yet
  // while it works), then for a minute after they stop showing as running.
  of(agent, turn, now) {
    const busy = agent.status === "working" || agent.status === "blocked";
    const listed = new Set(this.listedIds(agent.address));
    const out = [];
    for (const s of this.byTerminal.get(agent.address) ?? []) {
      const running = listed.has(s.id) || (!s.ended && busy && s.started >= turn - 1000);
      const last = Math.max(s.ended ?? 0, this.lastListed.get(s.id) ?? 0) || null;
      if (running) out.push({ ...s, running: true });
      // Untitled ones that already stopped are resumed or failed launches, not worth a row.
      else if (s.title && last && now - last < LINGER) out.push({ ...s, running: false });
    }
    return out;
  }

  // Milliseconds until the next finished subagent drops out, or null when none is shown.
  untilExpiry(now) {
    let next = null;
    for (const list of this.byTerminal.values())
      for (const s of list) {
        const last = Math.max(s.ended ?? 0, this.lastListed.get(s.id) ?? 0);
        if (last && now - last < LINGER) next = Math.min(next ?? Infinity, last + LINGER - now);
      }
    return next;
  }
}
