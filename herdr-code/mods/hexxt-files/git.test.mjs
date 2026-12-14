// node mods/hexxt-files/git.test.mjs
import assert from "node:assert/strict";
import { parseStatus, fileDecoration, decorations, groups, pathTree, relTime, parseRipgrep, splitLine, parseBranches, parseGraphLog, graphLayout, byName, parseNameStatus, watchImpact } from "./git.js";

const z = lines => lines.join("\0") + "\0";

{
  const { branch, entries } = parseStatus(z([
    "# branch.oid abc",
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +2 -1",
    "1 .M N... 100644 100644 100644 a b src/app.ts",
    "1 M. N... 100644 100644 100644 a b src/staged.ts",
    "1 MM N... 100644 100644 100644 a b src/both.ts",
    "1 A. N... 000000 100644 100644 a b new file.ts",
    "1 .D N... 100644 100644 000000 a b gone.ts",
    "2 R. N... 100644 100644 100644 a b R100 lib/new.ts", "lib/old.ts",
    "u UU N... 100644 100644 100644 100644 a b c merge.ts",
    "? notes/todo.md",
    "! node_modules/",
    "! .env",
  ]));
  assert.deepEqual(branch, { head: "main", oid: "abc", upstream: "origin/main", ahead: 2, behind: 1 });
  assert.equal(entries.length, 10);
  assert.equal(entries[3].path, "new file.ts");
  assert.equal(entries[5].orig, "lib/old.ts");
  assert.equal(entries[5].path, "lib/new.ts");
  assert.equal(entries[8].path, "node_modules");
  assert.equal(entries[8].dir, true);

  assert.deepEqual(fileDecoration(entries[0]), { badge: "M", tone: "modified", strike: false });
  assert.equal(fileDecoration(entries[4]).strike, true);
  assert.equal(fileDecoration(entries[6]).badge, "!");
  assert.equal(fileDecoration(entries[7]).badge, "U");
  assert.equal(fileDecoration(entries[8]).tone, "ignored");

  const d = decorations(entries);
  assert.equal(d.folders.get("src"), "modified");
  assert.equal(d.folders.get("notes"), "untracked");
  assert.equal(d.folders.get("lib"), "renamed");
  assert.ok(d.ignored.has("node_modules"));
  assert.ok(d.ignored.has(".env"));

  const g = groups(entries);
  assert.deepEqual(g.merge.map(i => i.path), ["merge.ts"]);
  assert.deepEqual(g.staged.map(i => i.path), ["lib/new.ts", "new file.ts", "src/both.ts", "src/staged.ts"]);
  assert.deepEqual(g.changes.map(i => i.path), ["gone.ts", "notes/todo.md", "src/app.ts", "src/both.ts"]);
}

{
  // Detached HEAD and an unborn branch.
  const { branch } = parseStatus(z(["# branch.oid (initial)", "# branch.head (detached)"]));
  assert.equal(branch.head, null);
  assert.equal(branch.oid, null);
}

{
  const tree = pathTree([{ path: "a/b/c/x.ts" }, { path: "a/b/c/y.ts" }, { path: "a/z.ts" }, { path: "top.md" }]);
  assert.equal(tree[0].name, "a");
  assert.equal(tree[0].children[0].name, "b/c");
  assert.equal(tree[0].children[0].children.length, 2);
  assert.equal(tree[0].children[1].name, "z.ts");
  assert.equal(tree[1].name, "top.md");
}

{
  const now = 1_000_000;
  assert.equal(relTime(now - 10, now), "just now");
  assert.equal(relTime(now - 120, now), "2 minutes ago");
  assert.equal(relTime(now - 3600, now), "1 hour ago");
  assert.equal(relTime(now - 3 * 86400, now), "3 days ago");
}

{
  const line = JSON.stringify({ type: "match", data: { path: { text: "/r/a.ts" }, lines: { text: "é const x = 1;\n" }, line_number: 3, submatches: [{ match: { text: "x" }, start: 9, end: 10 }] } });
  const r = parseRipgrep(`${line}\n`, "/r");
  assert.equal(r.matches, 1);
  assert.equal(r.files[0].rel, "a.ts");
  assert.equal(r.files[0].lines[0].text, "é const x = 1;");
  // "é" is two bytes but one UTF-16 unit.
  assert.deepEqual(r.files[0].lines[0].ranges[0], { start: 8, end: 9 });
}

{
  assert.deepEqual(splitLine("app.ts:12"), { text: "app.ts", line: 12, col: null });
  assert.deepEqual(splitLine(":40:2"), { text: "", line: 40, col: 2 });
  assert.deepEqual(splitLine("app"), { text: "app", line: null, col: null });
}

{
  const b = parseBranches(["refs/heads/main\x1fmain\x1forigin/main\x1f[ahead 1]\x1f*\x1f100\x1fmsg", "refs/remotes/origin/HEAD\x1forigin/HEAD\x1f\x1f\x1f \x1f90\x1f", "refs/remotes/origin/dev\x1forigin/dev\x1f\x1f\x1f \x1f80\x1fdev work"].join("\n"));
  assert.equal(b.length, 2);
  assert.equal(b[0].current, true);
  assert.equal(b[1].remote, true);
}

{
  const log = parseGraphLog("m\x1fb a\x1fAl\x1f100\x1fHEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, refs/heads/feat/x\x1fMerge\x1e\nb\x1fa\x1fAl\x1f90\x1f\x1fside\x1e\na\x1f\x1fAl\x1f80\x1ftag: refs/tags/v1\x1froot\x1e\n");
  assert.equal(log.length, 3);
  assert.deepEqual(log[0].parents, ["b", "a"]);
  assert.deepEqual(log[0].refs, [{ name: "main", kind: "branch" }, { name: "origin/main", kind: "remote" }, { name: "feat/x", kind: "branch" }]);
  assert.deepEqual(log[2].refs, [{ name: "v1", kind: "tag" }]);
  assert.equal(log[0].head, true);
  assert.equal(log[1].head, false);
  assert.deepEqual(log[2].parents, []);
}

{
  // m merges b (a side branch off a) into the main line; then a, the root.
  //   m        lane 0, parents b (lane 0) and a (new lane 1)
  //   b        lane 0, parent a: lane 1 already waits for a, so b joins it
  //   a        lane 1 (where it was waited for)
  const rows = graphLayout([
    { sha: "m", parents: ["b", "a"] },
    { sha: "b", parents: ["a"] },
    { sha: "a", parents: [] },
  ]);
  assert.equal(rows[0].col, 0);
  assert.equal(rows[0].segs.some(s => s.y1 === 0), false, "a branch tip has no line from above");
  assert.deepEqual(rows[0].segs.map(s => [s.from, s.to]).sort(), [[0, 0], [0, 1]]);
  assert.equal(rows[1].col, 0);
  assert.ok(rows[1].segs.some(s => s.from === 0 && s.y1 === 0.5 && s.to === 1), "b's parent line goes to the lane waiting for a");
  assert.ok(rows[1].segs.some(s => s.from === 1 && s.to === 1 && s.y1 === 0 && s.y2 === 1), "lane 1 passes b by");
  assert.equal(rows[2].col, 1);
  assert.equal(rows[2].segs.filter(s => s.y2 === 0.5).length, 1, "a: one line comes in");
  assert.equal(rows[2].segs.some(s => s.y1 === 0.5), false, "the root has no parent line");
  // A straight history stays in one lane.
  const line = graphLayout([{ sha: "c", parents: ["b"] }, { sha: "b", parents: ["a"] }, { sha: "a", parents: [] }]);
  assert.deepEqual(line.map(r => [r.col, r.width]), [[0, 1], [0, 1], [0, 1]]);
}

{
  // Finder order: case doesn't split names into two runs, and numbers sort by value.
  const names = ["README.md", "debug.log", ".gitignore", "NOTES.txt", "package.json", "file10.js", "file2.js", "File1.js"];
  assert.deepEqual([...names].sort(byName), [".gitignore", "debug.log", "File1.js", "file2.js", "file10.js", "NOTES.txt", "package.json", "README.md"]);
  // Names equal but for case still get a stable order.
  assert.notEqual(byName("a.js", "A.js"), 0);
  assert.ok(byName("v1.2", "v1.10") < 0);
}

{
  const items = parseNameStatus(z(["M", "src/app.ts", "R087", "lib/old.ts", "lib/new.ts", "D", "gone.ts", "A", "new file.ts"]));
  assert.deepEqual(items.map(i => [i.letter, i.path, i.orig]), [["M", "src/app.ts", undefined], ["R", "lib/new.ts", "lib/old.ts"], ["D", "gone.ts", undefined], ["A", "new file.ts", undefined]]);
  assert.equal(items[2].strike, true);
  assert.deepEqual(parseNameStatus(""), []);
}

{
  // Watch batches: what needs `git status`, and which open folders need listing again.
  const root = "/r", ignored = new Set(["node_modules", "app/.next", "dist"]), open = new Set(["src", "node_modules"]);
  const of = (paths, opts = { ignored, open }) => { const r = watchImpact(paths, root, opts); return [r.git, [...r.folders].sort()]; };
  assert.deepEqual(of(["/r/node_modules/.cache/x/y.json", "/r/app/.next/cache/a"]), [false, []], "builds writing in ignored folders");
  assert.deepEqual(of(["/r/node_modules/left-pad"]), [false, ["node_modules"]], "an open ignored folder is listed again, without Git");
  assert.deepEqual(of(["/r/.git/objects/ab/cdef", "/r/.git/logs/HEAD", "/r/.git/index.lock"]), [false, []], "Git's own churn");
  assert.deepEqual(of(["/r/.git/index"]), [true, []], "a stage");
  assert.deepEqual(of(["/r/.git/refs/heads/main"]), [true, []], "a commit");
  assert.deepEqual(of(["/r/src/a.ts"]), [true, ["src"]], "an edit");
  assert.deepEqual(of(["/r/lib/deep/b.ts"]), [true, []], "an edit in a closed folder still changes git status");
  assert.deepEqual(of(["/r/new.txt"]), [true, [""]], "a new file at the top");
  assert.deepEqual(of(["/r"]), [true, ["", "node_modules", "src"]], "the root: everything");
  // The panel's folder below the repository's root: ignored paths are repo paths.
  assert.deepEqual(watchImpact(["/r/web/.next/x"], "/r/web", { ignored, prefix: "web", open }).git, true);
  assert.deepEqual(watchImpact(["/r/app/.next/x"], "/r/app", { ignored, prefix: "app", open }).git, false);
  // Before the first scan nothing is known to be ignored.
  assert.deepEqual(of(["/r/node_modules/x"], { open }), [true, ["node_modules"]]);
}

console.log("git.test.mjs: ok");
