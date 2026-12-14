// node --import ../../tools/register.mjs queue.test.mjs (npm test from the repo runs it)
// Git writes to one repository run one at a time, across the Files panel and the file tabs (two mods sharing
// the queue through globalThis), and a write whose task died must not block the next one forever.
import assert from "node:assert/strict";
import { state } from "herdr";
import { queued } from "./repo.js";
import { gitDo as viewerGitDo } from "../viewer/gitkinds.js";

// Mods poll with `sleep 0.1`: each poll yields one turn of the event loop and moves a fake clock 100 ms.
let now = 1_000_000;
Date.now = () => now;
const tick = () => new Promise(r => setImmediate(r));
const sleep = () => tick().then(() => { now += 100; return { code: 0, stdout: "", stderr: "" }; });
state.exec = program => (program === "sleep" ? sleep() : { code: 0, stdout: "", stderr: "" });

{
  // Three writes started together finish in the order they were asked for.
  const order = [];
  const job = (name, steps) => async () => { for (let i = 0; i < steps; i++) await tick(); order.push(name); };
  await Promise.all([queued("/r", null, job("a", 5)), queued("/r", null, job("b", 1)), queued("/r", null, job("c", 0))]);
  assert.deepEqual(order, ["a", "b", "c"]);
}

{
  // A failed write doesn't hold the queue.
  await assert.rejects(queued("/r", null, async () => { throw new Error("boom"); }));
  assert.equal(await queued("/r", null, async () => "next"), "next");
}

{
  // Different repositories (or the same path on another machine) don't wait for each other.
  let release;
  const slow = queued("/r", null, () => new Promise(r => { release = r; }));
  assert.equal(await queued("/other", null, async () => "free"), "free");
  assert.equal(await queued("/r", "box", async () => "remote"), "remote");
  release();
  await slow;
}

{
  // The file tabs' writes queue behind the panel's: a stage from the panel and an unstage from a diff tab
  // must not race on the index.
  const ran = [];
  state.exec = (program, args) => {
    if (program === "sleep") return sleep();
    ran.push(args.slice(3).join(" "));
    return { code: 0, stdout: "", stderr: "" };
  };
  let release;
  const panelWrite = queued("/r", null, () => new Promise(r => { release = () => { ran.push("panel add"); r(); }; }));
  const tabWrite = viewerGitDo("/r", null, ["restore", "--staged", "a.js"]);
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(ran, [], "the tab's write waits");
  release();
  await Promise.all([panelWrite, tabWrite]);
  assert.deepEqual(ran, ["panel add", "restore --staged a.js"]);
}

{
  // A write whose task was stopped never settles: the next one goes ahead once its deadline passes.
  queued("/stuck", null, () => new Promise(() => {}), 1000);
  const start = now;
  assert.equal(await queued("/stuck", null, async () => "went"), "went");
  assert.ok(now - start >= 6000 && now - start < 7000, `waited ${now - start} ms`);
}

console.log("queue.test.mjs: ok");
