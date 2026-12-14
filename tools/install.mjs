// Installs herdr-code into a Herdr home: copies the layout, its mods and themes, merges keys.json and
// programs.json into the ones there (never replacing a key or program you already have), checks every mod,
// and runs tools/doctor.sh. Re-running it updates the mods to this checkout.
//
//   node tools/install.mjs [--home <dir>] [--switch]
//
// --home: the Herdr home (default $HERDR_APP_HOME, else ~/.config/herdr-app).
// --switch: show the layout in the running window when done.
//
// Off macOS, cmd shortcuts become ctrl-shift ones (cmd-t -> ctrl-shift-t, as Herdr's own Linux defaults
// do), and the macOS-only ones (hide, hide others, quit) are left out.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(repo, "herdr-code");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const home = resolve(option("--home") ?? process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app"));
const mac = platform() === "darwin";

const say = (line) => console.log(line);
const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback);
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

// The keys a binding may take here, best first. cmd-x -> ctrl-shift-x; cmd-shift-x -> ctrl-alt-shift-x
// (cmd-x already took ctrl-shift-x); cmd-alt-x -> ctrl-alt-x. On Windows ctrl+alt is AltGr, which types
// characters, so only the ctrl-shift form is tried there. [] for a macOS-only binding.
const MAC_ONLY = new Set(["app.hide", "app.hide_others", "app.show_all", "app.quit"]);
const windows = platform() === "win32";
function candidates(key, action) {
  if (mac || !/(^|-)cmd-/.test(key)) return [key];
  if (typeof action === "string" && MAC_ONLY.has(action)) return [];
  const parts = key.split("-"), last = parts.pop(), mods = new Set(parts);
  mods.delete("cmd");
  const spell = (...m) => [...["ctrl", "alt", "shift"].filter((x) => m.includes(x)), last].join("-");
  const alt = mods.has("alt"), shift = mods.has("shift");
  if (windows) return [spell("ctrl", "shift", ...(alt ? ["alt"] : []))].filter((k) => !k.includes("alt"));
  if (alt) return [spell("ctrl", "alt", ...(shift ? ["shift"] : []))];
  return shift ? [spell("ctrl", "alt", "shift"), spell("ctrl", "shift")] : [spell("ctrl", "shift"), spell("ctrl", "alt", "shift")];
}

say(`Installing herdr-code into ${home}${mac ? "" : " (shortcuts adapted for this system)"}`);
mkdirSync(home, { recursive: true });

// 1. Layout, mods, themes: ours are replaced by this checkout's; anything else in the home is left alone.
const mods = readdirSync(join(src, "mods")).filter((m) => ["main.js", "link.js"].some((f) => existsSync(join(src, "mods", m, f))));
for (const part of ["layouts", "themes"]) {
  for (const name of readdirSync(join(src, part))) cpSync(join(src, part, name), join(home, part, name), { recursive: true, force: true });
}
for (const m of mods) cpSync(join(src, "mods", m), join(home, "mods", m), { recursive: true, force: true });
say(`  copied the layout, ${mods.length} mods and the themes`);

// 2. keys.json: each section and key added unless you already bind that key.
const keysPath = join(home, "keys.json");
const keys = readJson(keysPath, {});
let added = 0;
const kept = [], dropped = [];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
for (const [section, bindings] of Object.entries(readJson(join(src, "keys.json"), {}))) {
  keys[section] ??= {};
  for (const [key, action] of Object.entries(bindings)) {
    const options = candidates(key, action);
    if (!options.length) continue;
    if (options.some((k) => same(keys[section][k], action))) continue;
    const free = options.find((k) => !(k in keys[section]));
    if (free) { keys[section][free] = action; added++; }
    else if (mac) kept.push(`${section} ${key}`);
    else dropped.push(`${key} (${typeof action === "string" ? action : action.command})`);
  }
}
writeJson(keysPath, keys);
say(`  keys.json: ${added} shortcuts added${kept.length ? `; kept yours for ${kept.join(", ")}` : ""}`);
if (dropped.length) say(`  no free key here for: ${dropped.join(", ")}; bind them in keys.json if you want them`);

// 3. programs.json: programs added by id, interpreters joined.
const progPath = join(home, "programs.json");
const progs = readJson(progPath, {});
const ours = readJson(join(src, "programs.json"), {});
progs.programs = { ...(ours.programs ?? {}), ...(progs.programs ?? {}) };
progs.interpreters = [...new Set([...(progs.interpreters ?? []), ...(ours.interpreters ?? [])])];
writeJson(progPath, progs);
say("  programs.json merged");

// 4. Each mod loads (herdr-app check), when herdr-app is on PATH.
const hasHerdr = spawnSync("herdr-app", ["--version"], { stdio: "ignore" }).status === 0;
if (hasHerdr) {
  const env = { ...process.env, HERDR_APP_HOME: home };
  const failed = mods.filter((m) =>
    spawnSync("herdr-app", ["check", join(home, "mods", m)], { env, stdio: "ignore" }).status !== 0);
  say(failed.length ? `  mods that failed herdr-app check: ${failed.join(", ")}` : "  every mod passes herdr-app check");
  if (flag("--switch")) {
    const r = spawnSync("herdr-app", ["do", "layout.switch", JSON.stringify({ name: "herdr-code" })], { env, encoding: "utf8" });
    say(r.status === 0 ? "  switched to herdr-code (ctrl-shift-l switches back)" : "  no running window to switch; open Herdr and pick herdr-code in Settings > Look");
  }
} else say("  herdr-app isn't on PATH: install Herdr from https://herdr.dev, then run this again to check the mods");

// 5. What the mods call.
say("");
try { execFileSync("sh", [join(repo, "tools/doctor.sh")], { stdio: "inherit" }); } catch {}

const rc = process.env.SHELL?.endsWith("zsh") ? "~/.zshrc" : process.env.SHELL?.endsWith("bash") ? "~/.bashrc" : "your shell's rc file";
say(`\nOptional: \`open <file>\` in Herdr terminals opens files in a viewer tab (Node 22+). Add to ${rc}:`);
say(`  [ -n "$HC_TERMINAL_SOCKET" ] && export PATH="${home}/mods/hexxt-files/bin:$PATH"`);
say("Accounts and Nutrition are personal panels (ccswap, a meal tracker); switch them off in the tab row if you don't use them.");
