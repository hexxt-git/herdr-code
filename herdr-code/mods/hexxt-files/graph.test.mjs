// node --import ../../tools/register.mjs graph.test.mjs (npm test from the repo runs it)
// The commit graph: a click expands one commit at a time into the files it changed.
import assert from "node:assert/strict";
import { theme, state } from "herdr";
import { el, textOf, find } from "herdr-test";
import { Graph } from "./graph.js";

globalThis.window ??= {};
globalThis.window.paint_path ??= () => el("path");

const tick = () => new Promise(r => setTimeout(r, 0));
const cx = { notify() {}, spawn: fn => fn(cx), stop_propagation() {} };
const panel = { repo: { root: "/r", on: null }, git: { branch: { head: "main", oid: "b", upstream: null, ahead: 0, behind: 0 } } };

state.spaces = [{ id: "s1", active: true, tabs: [] }];
state.exec = (program, args) => {
  if (program === "herdr-app") return { code: 0, stdout: JSON.stringify({ tab: "t1", pane: "p1" }), stderr: "" };
  if (args.includes("log")) return { code: 0, stdout: "b\x1fa\x1fAda\x1f1700000000\x1fHEAD -> refs/heads/main\x1fSecond\x1e\na\x1f\x1fAda\x1f1600000000\x1f\x1fFirst\x1e\n", stderr: "" };
  if (args.includes("show")) return { code: 0, stdout: args.includes("b") ? "M\0src/app.js\0R100\0old.md\0docs/new.md\0" : "A\0README.md\0", stderr: "" };
  return { code: 0, stdout: "", stderr: "" };
};

const g = new Graph(panel);
g.open = true;
g.scanned(cx);
await tick();
const draw = () => g.render(theme(), cx);
const text = () => draw().flatMap(n => textOf(n));
const click = id => draw().flatMap(n => find(n, "id", id))[0].calls.find(([k]) => k === "on_click")[1][0]({ click_count: 1 }, cx);

assert.deepEqual(text().filter(s => s === "app.js" || s === "README.md"), [], "nothing is expanded at first");

click("graph-b");
await tick();
assert.ok(text().includes("app.js") && text().includes("new.md"), "the commit's files show under it");
assert.ok(text().indexOf("app.js") < text().indexOf("First"), "between it and the next commit");

click("graph-a");
await tick();
assert.ok(text().includes("README.md"), "the other commit opens");
assert.ok(!text().includes("app.js"), "and the first one closes");

click("graph-a");
assert.ok(!text().includes("README.md"), "a second click closes it");

click("graph-b");
await tick();
click("graph-file-b-docs/new.md");
await tick();
const opened = state.execs.map(([, a]) => a).find(a => a[0] === "do" && a[1] === "tab.new");
const props = JSON.parse(opened[opened.indexOf("--props") + 1]);
assert.equal(props.view, "commit");
assert.equal(props.commit, "b");
assert.equal(props.file, "docs/new.md");
assert.equal(props.orig, "old.md", "a rename keeps its old path, so the diff reads as a rename");

console.log("graph.test.mjs: ok");
