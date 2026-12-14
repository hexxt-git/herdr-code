import assert from "node:assert/strict";
import { checks, checkState, latestChecks, ordered, changeOf, fileDiff, timeline, review, checksLabel, mergeMethod, githubMarkdown } from "./prmodel.js";

assert.equal(checkState({ status: "IN_PROGRESS" }), "run");
assert.equal(checkState({ status: "COMPLETED", conclusion: "SUCCESS" }), "pass");
assert.equal(checkState({ status: "COMPLETED", conclusion: "SKIPPED" }), "skip");
assert.equal(checkState({ status: "COMPLETED", conclusion: "TIMED_OUT" }), "fail");
assert.equal(checkState({ state: "PENDING" }), "run");
assert.equal(checkState({ state: "ERROR" }), "fail");

const rerun = { statusCheckRollup: [
  { name: "test", workflowName: "ci", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-01-01T00:00:00Z" },
  { name: "test", workflowName: "ci", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-01-02T00:00:00Z" },
  { context: "review", state: "PENDING" },
] };
assert.equal(latestChecks(rerun).length, 2);
const k = checks(rerun);
assert.deepEqual([k.state, k.pass, k.run, k.fail], ["run", 1, 1, 0]);
assert.equal(checksLabel(k), "1 running, 1 passed");
assert.equal(checks({}).state, null);

const pr = (n, author, head, extra = {}) => ({ number: n, author: { login: author }, headRefName: head, updatedAt: `2026-01-0${n}T00:00:00Z`, ...extra });
const list = [
  pr(1, "me", "feat/a"),
  pr(2, "bob", "feat/b", { reviewRequests: [{ login: "me" }] }),
  pr(3, "bob", "dev"),
  pr(4, "ann", "feat/c"),
  pr(5, "me", "feat/d"),
];
assert.deepEqual(ordered(list, "dev").map(p => p.number), [3, 5, 4, 2, 1]);
assert.deepEqual(ordered(list).map(p => p.number), [5, 4, 3, 2, 1]);

assert.deepEqual(changeOf({ changeType: "ADDED" }), ["A", "added"]);
assert.deepEqual(changeOf({ changeType: "MODIFIED" }), ["M", "modified"]);
assert.deepEqual(changeOf({}), ["M", "modified"]);

const diff = "diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/src/y.js b/src/y.js\n--- a/src/y.js\n+++ b/src/y.js\n@@ -1 +1 @@\n-c\n+d\n";
assert.ok(fileDiff(diff, "src/y.js").startsWith("diff --git a/src/y.js"));
assert.ok(!fileDiff(diff, "src/y.js").includes("x.js"));
assert.ok(fileDiff(diff, "x.js").endsWith("+b\n"));
assert.equal(fileDiff(diff, "nope.js"), "");

const t = timeline({
  comments: [{ id: "c1", author: { login: "a" }, body: "hi", createdAt: "2026-01-03T00:00:00Z" }],
  reviews: [
    { id: "r1", author: { login: "b" }, body: "", state: "COMMENTED", submittedAt: "2026-01-01T00:00:00Z" },
    { id: "r2", author: { login: "c" }, body: "", state: "APPROVED", submittedAt: "2026-01-02T00:00:00Z" },
  ],
});
assert.deepEqual(t.map(i => i.id), ["r2", "c1"]);

assert.equal(review({ isDraft: true }), "draft");
assert.equal(review({ state: "MERGED", isDraft: true }), "merged");
assert.equal(mergeMethod("REBASE").flag, "--rebase");
assert.equal(mergeMethod(undefined).flag, "--squash");

const md = githubMarkdown([
  "<!-- qodo -->", "<h3>PR Summary</h3>", "", "<details>", "<summary>AI Description</summary>", "", "<dl>", "<dd><br/>",
  "", "><pre>", ">• Route <b><i>dev</i></b> PRs", ">• Track approval", "></pre>", "", "</dd>", "</dl>", "</details>",
  "<details><summary>file.cjs<code>Does things</code></summary>", "<img src=\"x.svg\" alt=\"badge\">",
  "<a href='https://e.x/1'>Link</a> &amp; Byron&#x27;s", "</details>",
  "```html", "<div>kept</div>", "```",
].join("\n"));
assert.equal(md, [
  "### PR Summary", "", "**AI Description**", "", ">• Route ***dev*** PRs  ", ">• Track approval  ", "",
  "**file.cjs Does things**", "", "[Link](https://e.x/1) & Byron's", "", "```html", "<div>kept</div>", "```",
].join("\n"));
assert.equal(githubMarkdown("> a\n>\n> b"), "> a\n>\n> b");

console.log("prmodel ok");
