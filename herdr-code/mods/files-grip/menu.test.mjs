// node --import ../../tools/register.mjs menu.test.mjs (npm test from the repo runs it)
// Menu entries that must not offer what would fail or do nothing, and the PRs mode's check summary.
import assert from "node:assert/strict";
import { items, off } from "./menu.js";
import { checks as summary } from "./prmodel.js";

const checks = pr => summary({ statusCheckRollup: pr.statusCheckRollup.map((c, i) => ({ name: `c${i}`, ...c })) }).state;

const entry = (list, id) => list.find(x => Array.isArray(x) && x[0] === id);
const enabled = e => Boolean(e) && !off(e);

{
  // A file that is fully staged has nothing in the working tree to discard; a half-staged one does.
  const tree = target => items({ kind: "tree", git: true, target });
  assert.ok(!enabled(entry(tree({ tracked: true, changed: true, staged: true }), "discard")));
  assert.ok(enabled(entry(tree({ tracked: true, changed: true, staged: true, unstaged: true }), "discard")));
  // Nothing staged: Unstage would be a no-op.
  assert.ok(!enabled(entry(tree({ tracked: true, changed: true, unstaged: true }), "unstage")));
  // The repository root can't be renamed or deleted from its own tree.
  const root = tree({ dir: true, root: true });
  assert.ok(!entry(root, "rename") && !entry(root, "delete"));
  // Ignored files get no Git actions at all.
  assert.ok(!entry(tree({ ignored: true }), "stage"));
  // Reveal in Finder means nothing for a folder on another machine.
  assert.ok(!enabled(entry(items({ kind: "tree", git: true, on: "box", target: {} }), "reveal")));
}

{
  // A conflicted file is resolved by staging it: no Discard (it would drop both sides) and no diff to open.
  const merge = items({ kind: "scm-file", target: { group: "merge" } });
  assert.equal(entry(merge, "stage-path")[2], "Mark resolved (stage)");
  assert.ok(!entry(merge, "discard-path"));
  assert.ok(!enabled(entry(merge, "scm-open-changes")));
}

{
  // Continue is only offered once every conflict is resolved; Abort always.
  const scm = target => items({ kind: "scm", target: { staged: 0, changes: 0, ...target } });
  assert.ok(!enabled(entry(scm({ operation: "merge", conflicts: 2 }), "op-continue")));
  assert.ok(enabled(entry(scm({ operation: "merge", conflicts: 0 }), "op-continue")));
  assert.ok(enabled(entry(scm({ operation: "rebase", conflicts: 1 }), "op-abort")));
  // A branch without an upstream publishes instead of pushing, and can't pull or fetch.
  const local = scm({ hasHead: true, upstream: false });
  assert.equal(entry(local, "push")[2], "Publish branch");
  assert.ok(!enabled(entry(local, "pull")));
  // An empty repository has nothing to push yet.
  assert.ok(!enabled(entry(scm({ hasHead: false }), "push")));
}

{
  // GitHub reports Actions as check runs (status/conclusion) and other CI as status contexts (state).
  assert.equal(checks({ statusCheckRollup: [] }), null);
  assert.equal(checks({ statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }] }), "pass");
  // One failure outweighs anything still running: the dot should go red right away.
  assert.equal(checks({ statusCheckRollup: [{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "FAILURE" }] }), "fail");
  assert.equal(checks({ statusCheckRollup: [{ state: "ERROR" }] }), "fail");
  assert.equal(checks({ statusCheckRollup: [{ status: "COMPLETED", conclusion: "CANCELLED" }] }), "fail");
  assert.equal(checks({ statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "PENDING" }] }), "run");
  // Skipped and neutral runs don't hold a PR back.
  assert.equal(checks({ statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "COMPLETED", conclusion: "SKIPPED" }, { status: "COMPLETED", conclusion: "NEUTRAL" }] }), "pass");
  assert.equal(checks({ statusCheckRollup: [{ status: "COMPLETED", conclusion: "SKIPPED" }] }), "skip");
}

console.log("menu.test.mjs: ok");
