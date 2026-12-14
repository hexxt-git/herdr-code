// node --import ../../tools/register.mjs scm.test.mjs (npm test from the repo runs it)
// The Changes view: what it shows where, and which Git commands its actions run.
import assert from "node:assert/strict";
import { theme } from "herdr";
import { textOf } from "herdr-test";
import { Changes } from "./scm.js";

const cx = { notify() {}, spawn: fn => fn(cx), timer: { after() {} } };
function panel(groups, extra = {}) {
  const p = {
    repo: { root: "/r", on: null }, root: "/r", busy: null, operation: null,
    git: { branch: { head: "main", oid: "abc", upstream: null, ahead: 0, behind: 0 }, groups: { merge: [], staged: [], changes: [], ...groups } },
    runs: [], results: [], confirms: [],
    gitRun(label, args) { p.runs.push(args); return Promise.resolve(p.results.length ? p.results.shift() : true); },
    confirm(spec, job) { p.confirms.push(spec); p.job = job; },
    refreshNow() {}, open() {},
    ...extra,
  };
  return p;
}
const shown = p => textOf(new Changes(p, cx).render(theme(), cx));

{
  // A clean tree says so where the changes would be: above the stashes and the graph, not below them.
  const text = shown(panel({}));
  const note = text.indexOf("No changes");
  assert.ok(note >= 0, "the clean note shows");
  assert.ok(note < text.indexOf("Graph"), "the clean note comes before the graph");
}

{
  // Smart commit takes every unstaged file, new ones too, and the button says how many.
  const text = shown(panel({ changes: [{ path: "a.js", letter: "M" }, { path: ".env", untracked: true }, { path: "x", untracked: true }] }));
  assert.ok(text.includes("Commit 3 files"));
  // Once something is staged only that is committed: no count.
  const staged = shown(panel({ staged: [{ path: "a.js", letter: "M" }], changes: [{ path: ".env", untracked: true }] }));
  assert.ok(staged.includes("Commit") && !staged.some(s => /^Commit \d/.test(s)));
}

{
  // Mid-merge with every conflict resolved, the button finishes the merge (Git has the message ready).
  assert.ok(shown(panel({ staged: [{ path: "a.js", letter: "M" }] }, { operation: "merge" })).includes("Commit merge"));
  // With conflicts left it doesn't offer to.
  assert.ok(!shown(panel({ merge: [{ path: "a.js", letter: "!" }] }, { operation: "merge" })).includes("Commit merge"));
}

{
  // Unstaging a staged rename restores both sides: the old path's deletion is staged too.
  const p = panel({ staged: [{ path: "new.js", orig: "old.js", letter: "R" }] });
  await new Changes(p, cx).unstage(["new.js"], cx);
  assert.deepEqual(p.runs[0], ["restore", "--staged", "--", "new.js", "old.js"]);
  // Before the first commit there's no HEAD to restore from.
  const fresh = panel({ staged: [{ path: "a.js", letter: "A" }] });
  fresh.git.branch.oid = null;
  await new Changes(fresh, cx).unstage(["a.js"], cx);
  assert.deepEqual(fresh.runs[0].slice(0, 2), ["rm", "--cached"]);
}

{
  // Pop tries to bring staged changes back as staged; when Git refuses, it pops plainly instead of failing.
  const p = panel({});
  p.results = [false, true];
  const c = new Changes(p, cx);
  await c.stashDo("pop", "stash@{0}", cx);
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(p.runs.map(a => a.join(" ")), ["stash pop --index stash@{0}", "stash pop stash@{0}"]);
}

{
  // Discard asks first, names what goes, and says new files go to the Trash (or are deleted on another machine).
  const p = panel({ changes: [{ path: "a.js", letter: "M" }, { path: "n.txt", untracked: true }] });
  new Changes(p, cx).discardPaths(null, cx);
  assert.equal(p.confirms.length, 1);
  assert.match(p.confirms[0].title, /Discard 2 changes/);
  assert.match(p.confirms[0].detail, /moved to the Trash/);
  const remote = panel({ changes: [{ path: "n.txt", untracked: true }] });
  remote.repo.on = "box";
  new Changes(remote, cx).discardPaths(null, cx);
  assert.match(remote.confirms[0].detail, /deleted/);
}

console.log("scm.test.mjs: ok");
