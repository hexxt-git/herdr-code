// The Files mod's link to Git and the app: where the panel is, the shared status scan, Git commands,
// and opening files in viewer tabs.
import { spaces, panes, terminals, focused, exec, shared, setShared, run, notify, window, appHome, theme } from "herdr";
import { parseStatus } from "./git.js";
import ICONS from "./icons.js";
export { copyText } from "./sys.js";

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];

export const under = (root, path) => path ? `${root.endsWith("/") ? root : root + "/"}${path}` : root;
export const baseName = path => path.split("/").pop();
export const dirName = path => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
export const isDark = t => parseInt(t.background.slice(1, 3), 16) < 128;

// A viewer tab has no folder of its own: it keeps the tree where its file came from.
export function location(memo) {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  if (pane?.mod) {
    const opened = (shared("viewer.tabs") ?? {})[pane.tab];
    if (opened?.root) return { cwd: opened.root, on: opened.on ?? null, space: space?.id };
    if (memo?.lastLocation?.space === space?.id) return memo.lastLocation;
  }
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const here = { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
  if (memo) memo.lastLocation = here;
  return here;
}

export const git = (root, on, args, timeout) => exec("git", [...READ, ...args], { cwd: root, on, timeout });

// Commands that change a repository run one at a time per repository, so quick clicks never collide on
// Git's index.lock. The viewer keeps the same queue (same global, same entry shape): change both together.
// A write whose task was stopped (a popup closed, a reload) never settles, so a later one waits for it
// only until its deadline, polling with `sleep` since mods have no timer outside a view.
const queues = globalThis[Symbol.for("herdr.gitQueue.v2")] ??= new Map();
export async function queued(root, on, job, timeout = 30000) {
  const key = JSON.stringify([on ?? null, root]), prev = queues.get(key);
  const entry = { settled: false, deadline: Math.max(Date.now(), prev?.deadline ?? 0) + timeout + 5000 };
  queues.set(key, entry);
  while (prev && !prev.settled && Date.now() < prev.deadline) await exec("sleep", ["0.1"]);
  entry.deadline = Date.now() + timeout + 5000;
  try { return await job(); }
  finally { entry.settled = true; if (queues.get(key) === entry) queues.delete(key); }
}

// A command that changes the repository. Never asks for a password: it fails instead.
export function gitDo(root, on, args, timeout = 30000) {
  return queued(root, on, async () => {
    const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_EDITOR=true", "git", ...args], { cwd: root, on, timeout });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`);
    scanDirty(root, on);
    return r;
  }, timeout);
}

export function fail(title, e) {
  notify({ title, body: String(e?.message ?? e).slice(0, 600), level: "error" });
}

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v3")] ??= new Map();
const STATUS = ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignored=matching"];

// Our own write just changed the repo: the next look must run Git again.
export function scanDirty(root, on) {
  const scan = scans.get(JSON.stringify([on ?? null, root]));
  if (scan) scan.pollAt = scan.watchAt = 0;
}

export async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on ?? null, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if ((scan.pollAt && scan.pollAt <= now - 60000) || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", STATUS, { cwd: root, on });
          if (next.status.code === 0) next.parsed = parseStatus(next.status.stdout);
        } catch (error) {
          next.error = error;
        } finally {
          // While files keep changing (an agent at work, a build), scans are at least 1.5 s apart, and
          // further on a slow repository. A local repository is watched, so its timed poll is only a
          // fallback; another machine's isn't.
          const finished = Date.now(), duration = finished - next.started;
          const delay = Math.min(60000, Math.max(1500, 4 * duration));
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(on ? 10000 : 30000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

// Material Icon Theme's rules (icons.js and icons/ come from cybertron288/herdr-mods' file-icons, MIT):
// names match case-insensitively; a path rule (".github/workflows") beats a name, a name beats an
// extension, and the longest extension wins ("spec.ts" over "ts"). Light themes check the light table first.
const bareName = name => name.replace(/^__(.+)__$/, "$1").replace(/^[._-]/, "");
const opened = id => id.endsWith("_light") ? `${id.slice(0, -6)}-open_light` : `${id}-open`;
const lookup = (table, key, dark) => (dark ? undefined : ICONS.light[table][key]) ?? ICONS[table][key];

// A picture shown for the first time paints a frame or two after it's used, with nothing to say when:
// views that use icons redraw shortly after a new one appears.
const used = new Set();
let fresh = false;
const noted = path => { if (!used.has(path)) { used.add(path); fresh = true; } return path; };
// Lists draw their rows after render returns, so their new icons are seen by a check shortly after.
export function repaintNewIcons(cx) {
  if (!fresh) { cx.timer.after(80, cx => { if (fresh) cx.notify(); }); return; }
  fresh = false;
  cx.timer.after(120, cx => cx.notify());
  cx.timer.after(450, cx => cx.notify());
  cx.timer.after(900, cx => cx.notify());
  // On a cold start the first pictures can take seconds.
  cx.timer.after(2000, cx => cx.notify());
  cx.timer.after(4000, cx => cx.notify());
}

export function icon(path, dir, open, dark = isDark(theme())) {
  return noted(iconPath(path, dir, open, dark));
}

function iconPath(path, dir, open, dark) {
  const parts = path.toLowerCase().split("/"), name = parts[parts.length - 1];
  const table = dir ? "folderNames" : "fileNames", find = k => lookup(table, k, dark) ?? (dir ? lookup(table, bareName(k), dark) : undefined);
  let id;
  for (let i = 0; !id && i < parts.length - 1; i++) id = find(parts.slice(i).join("/"));
  if (dir) {
    id ??= find(name) ?? ICONS.folder;
    return `mods/hexxt-files/icons/${open ? opened(id) : id}.svg`;
  }
  id ??= lookup(table, name, dark);
  for (let dot = name.indexOf("."); !id && dot !== -1; dot = name.indexOf(".", dot + 1)) id = lookup("fileExtensions", name.slice(dot + 1), dark);
  return `mods/hexxt-files/icons/${id ?? ICONS.file}.svg`;
}

// Files that `open` and Cmd-click still send to their usual app: web pages belong in the browser.
export const PASS_THROUGH = /\.(html?|xhtml|webloc|url|app)$/i;

const VIDEO = /\.(mp4|m4v|mov|qt|webm|mkv|avi|mpe?g|m2v|m2ts|mts|3gp|3g2|ogv|flv|f4v|wmv|asf|vob|mxf|hevc|h26[45]|divx|rmvb?|y4m)$/i;

// Opens a file (or a view of it) in a viewer tab of the shown space, or of `terminal`'s space (which is then shown). An open tab for the same thing is
// selected; otherwise the space's temporary tab is replaced (unless it has unsaved edits). `keep` makes
// the tab permanent. `dir` opens a folder (the viewer's list/grid). `view` is a viewer view other than the file itself: "diff" (props.staged) or
// "commit" (props.commit). `goto` ({ line, col, len }) puts the cursor there.
// Requests run one at a time; a request waiting behind a running one is replaced by a newer one.
let running = null, waiting = null;
export function openFile(req) {
  return new Promise(resolve => {
    if (waiting) waiting.resolve(false);
    waiting = { req, resolve };
    pump();
  });
}

async function pump() {
  // An open whose task was stopped (Quick Open closed mid-open) never finishes: don't wait on it forever.
  if (running && Date.now() - running.at < 15000) return;
  while (waiting) {
    const job = waiting;
    waiting = null;
    running = job;
    job.at = Date.now();
    let ok = false;
    try { ok = await openNow(job.req); }
    catch (e) { fail(`Couldn't open ${baseName(job.req.path)}`, e); }
    finally { if (running === job) running = null; job.resolve(ok); }
  }
}

const sameView = (e, req) => e.path === req.path && (e.on ?? null) === (req.on ?? null) && Boolean(e.dir) === Boolean(req.dir)
  && (e.view ?? null) === (req.view ?? null) && (e.commit ?? null) === (req.props?.commit ?? null)
  && Boolean(e.staged) === Boolean(req.props?.staged);

// The space showing a terminal, or its nearest parent's: sub-agents often have no pane of their own.
function spaceOf(terminal) {
  const all = spaces(), seen = new Set();
  for (let t = terminal; t && !seen.has(t); t = terminals().find(x => x.address === t)?.parent ?? null) {
    seen.add(t);
    const tab = panes().find(p => p.terminal === t)?.tab;
    const space = tab && all.find(s => s.tabs.some(x => x.id === tab));
    if (space) return space;
  }
  return null;
}

async function openNow(req) {
  const { path, root, keep = false, goto = null, view = null } = req, on = req.on ?? null;
  const space = (req.terminal && spaceOf(req.terminal)) ?? spaces().find(s => s.active);
  if (!space) return false;
  if (!space.active) run("space.select", { id: space.id });
  const all = shared("viewer.tabs") ?? {};
  const here = new Set(space.tabs.map(tab => tab.id));
  const mine = Object.entries(all).filter(([id]) => here.has(id));
  const same = mine.find(([, e]) => sameView(e, req));
  if (same) {
    run("tab.select", { id: same[0] });
    if (keep && same[1].preview) setShared("viewer.tabs", { ...all, [same[0]]: { ...same[1], preview: false } });
    if (goto) setShared("viewer.goto", { path, on, ...goto, n: Date.now() });
    // Blame, History or Merge asked of a file already open: that tab switches view.
    if (req.props?.mode) setShared("viewer.mode", { path, on, mode: req.props.mode, n: Date.now() });
    return true;
  }
  const dirty = shared("viewer.dirty") ?? {};
  const old = keep ? null : mine.find(([, e]) => e.preview && (e.view || !dirty[e.path]));
  const dir = Boolean(req.dir);
  const rel = root && path.startsWith(root + "/") ? path.slice(root.length + 1) : baseName(path);
  const fileIcon = icon(dir ? baseName(path) : rel, dir, false);
  const video = !on && !view && !dir && VIDEO.test(path);
  const name = req.name ?? (baseName(path) || "/");
  const what = video
    ? ["--folder", root ?? dirName(path), "--argv", JSON.stringify([`${appHome()}/mods/viewer/herdr-video`, path])]
    : ["--mod", "viewer", "--props", JSON.stringify({ path, on, root, view, goto, ...(dir ? { dir } : {}), ...req.props })];
  const r = await exec("herdr-app", ["do", "tab.new", "--space", space.id, "--name", name, ...what]);
  const made = JSON.parse(r.stdout || "{}");
  if (!made.tab) throw new Error(made.error || r.stderr.trim() || "Herdr didn't open the tab");
  const pane = made.pane ?? panes().find(p => p.terminal && p.terminal === made.terminal)?.pane;
  if (pane) run("pane.rename", { pane, name: req.paneName ?? rel.split("/").join("  ›  ") });
  const live = new Set(spaces().flatMap(s => s.tabs.map(tab => tab.id)));
  const next = Object.fromEntries(Object.entries(shared("viewer.tabs") ?? {}).filter(([id]) => live.has(id) && id !== old?.[0]));
  next[made.tab] = {
    path, on, root, preview: !keep, icon: req.icon ?? fileIcon,
    ...(dir ? { dir } : {}), ...(view ? { view } : {}), ...(req.props?.commit ? { commit: req.props.commit } : {}), ...(req.props?.staged ? { staged: true } : {}),
  };
  setShared("viewer.tabs", next);
  if (old) run("tab.close", { id: old[0], confirmed: true });
  return true;
}

// The viewer tab shown now, if any: { path, view, ... }.
export function shownViewerTab() {
  const f = focused();
  return f?.tab ? (shared("viewer.tabs") ?? {})[f.tab] ?? null : null;
}
