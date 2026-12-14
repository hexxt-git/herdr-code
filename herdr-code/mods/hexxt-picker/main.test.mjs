// node --import ../../tools/register.mjs main.test.mjs (npm test from the repo runs it)
// What a tab is called in ⌘K: the name someone gave it, else what its agent is doing.
import assert from "node:assert/strict";
import { tabLabel } from "./main.js";

const claude = { name: "Claude Code", key: "claude", agent: true };
const lead = (title, program = claude) => ({ title, program, terminal: "t1" });

// A name someone typed stays, whatever the agent's title.
assert.equal(tabLabel({ named: true, name: "api work" }, lead("✳ Fix the login bug")), "api work");
// Herdr's own numbering gives way to the agent's title, without its status glyph.
assert.equal(tabLabel({ named: false, name: "1" }, lead("✳ Fix the login bug")), "Fix the login bug");
// Herdr names a tab after its program: that counts as unnamed too.
assert.equal(tabLabel({ named: true, name: "Claude Code" }, lead("· Add refunds")), "Add refunds");
// Titles that say nothing useful fall back to the program: a path, user@host, the program's own name.
assert.equal(tabLabel({ name: "1" }, lead("~/code/api")), "Claude Code");
assert.equal(tabLabel({ name: "1" }, lead("me@box: ~")), "Claude Code");
assert.equal(tabLabel({ name: "1" }, lead("claude")), "Claude Code");
// A shell's title (its cwd) never replaces the name: only agents' titles describe their work.
assert.equal(tabLabel({ name: "2" }, lead("npm run dev", { name: "zsh", key: "zsh" })), "zsh");
// No program at all: the tab's own name.
assert.equal(tabLabel({ name: "3" }, null), "3");

console.log("hexxt-picker main.test.mjs: ok");
