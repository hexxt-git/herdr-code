// node --import ../../tools/register.mjs main.test.mjs (npm test from the repo runs it)
// The shortcut the palette shows next to a command must be the one that actually runs it here.
import assert from "node:assert/strict";
import { state } from "herdr";
import { keyOf } from "./main.js";

state.shared.layout = "herdr-code";
const bound = [
  { section: "global", keys: "cmd-p", action: "mod.open:picker" },
  { section: "global", keys: "cmd-shift-p", action: "app.palette" },
  { section: "global", keys: "cmd-1", action: "tab.select:1" },
  { section: "layout:herdr-code", keys: "cmd-p", action: "mod.open:hexxt-files" },
  { section: "layout:herdr-code", keys: "cmd-k", action: "mod.open:hexxt-picker" },
  { section: "layout:other", keys: "cmd-j", action: "app.palette" },
];
const cmd = (name, args = {}, modArgs) => ({ name, args, modArgs });

// The layout's own binding is found.
assert.equal(keyOf(cmd("mod.open", { name: "hexxt-picker" }, [{ name: "name" }]), bound), "cmd-k");
// ⌘P is Quick Open in this layout: the global "⌘P opens the picker" must not be shown for the picker.
assert.equal(keyOf(cmd("mod.open", { name: "picker" }, [{ name: "name" }]), bound), null);
assert.equal(keyOf(cmd("mod.open", { name: "hexxt-files" }, [{ name: "name" }]), bound), "cmd-p");
// Global keys the layout doesn't take still show.
assert.equal(keyOf(cmd("app.palette"), bound), "cmd-shift-p");
// Another layout's keys never leak in.
assert.ok(keyOf(cmd("app.palette"), bound) !== "cmd-j");
// Numbered commands match by index.
assert.equal(keyOf(cmd("tab.select", { index: 1 }, [{ name: "index" }]), bound), "cmd-1");
// A command with extra arguments has no shortcut, even if its first argument matches one.
assert.equal(keyOf(cmd("tab.select", { index: 1, space: "a" }, [{ name: "index" }, { name: "space" }]), bound), null);

console.log("hexxt-palette main.test.mjs: ok");
