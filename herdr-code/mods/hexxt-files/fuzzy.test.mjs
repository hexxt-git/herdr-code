// node mods/hexxt-files/fuzzy.test.mjs
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { prepare, fuzzyMatch, rank, cacheFor } from "./fuzzy.js";

const m = (q, text, o) => fuzzyMatch(prepare(q), text, o);
const nameAt = p => p.lastIndexOf("/") + 1;

// Strict: letters in order, case-insensitive.
assert.ok(m("ordjs", "src/routes/orders.js", { nameAt: 11 }));
assert.equal(m("xyz", "src/app.ts"), null);
assert.equal(m("sjdro", "orders.js"), null);
assert.equal(m("", "anything").score, 0);

// Words in any order.
assert.ok(m("test refunds", "test/refunds.test.js"));
assert.ok(m("refunds test", "test/refunds.test.js"));
assert.ok(m("refunds orders", "orders refunds"));
assert.equal(m("refunds zebra", "refunds.js"), null);

// Typos: a wrong, missing, extra or swapped letter in a 4+ letter word.
assert.ok(m("chagnes", "Changes")?.typo);       // swapped
assert.equal(m("chnges", "Changes")?.typo, false); // a missing letter is still in order: strict
assert.ok(m("chamges", "Changes")?.typo);       // wrong
assert.ok(m("changess", "Changes")?.typo);      // extra
assert.ok(m("chenges", "Changes")?.typo);       // wrong
assert.equal(m("chxgnxs", "Changes"), null);    // too many for 7 letters
assert.ok(m("paginaiton", "Cursor pagination for orders")?.typo); // 10 letters, swap
assert.equal(m("abc", "acb"), null);            // short words stay strict
assert.equal(fuzzyMatch(prepare("chagnes", { typos: false }), "Changes"), null);

// Typo positions cover the matched stretch, in the file name when that's where it is.
{
  const r = m("refnuds", "src/refunds.js", { nameAt: 4 });
  assert.ok(r?.typo);
  assert.deepEqual(r.positions, [4, 5, 6, 7, 8, 9, 10]);
}

// Ranking: any strict match beats any typo match; word starts and the file name win.
assert.ok(m("chang", "changes").score > m("changse", "changes").score);
assert.ok(m("app", "src/app.ts", { nameAt: 4 }).score > m("app", "src/a/p/p.ts", { nameAt: 8 }).score);
assert.ok(m("main", "mods/viewer/main.js", { nameAt: 12 }).score > m("main", "mods/a/i/n/x.js", { nameAt: 11 }).score);
assert.ok(m("gfm", "git-file-menu").score > m("gfm", "configformat").score);
assert.ok(m("vm", "mods/viewer/main.js"));

// rank(): strict first; the typo pass only when strict turned up too few.
{
  const files = ["src/routes/orders.js", "src/routes/refunds.js", "test/refunds.test.js", "README.md"];
  const top = rank(prepare("refunds"), files, f => f, { nameAtOf: nameAt });
  assert.deepEqual(top.map(t => t.item), ["src/routes/refunds.js", "test/refunds.test.js"]);
  const typo = rank(prepare("refnuds"), files, f => f, { nameAtOf: nameAt });
  assert.deepEqual(typo.map(t => t.item).sort(), ["src/routes/refunds.js", "test/refunds.test.js"]);
  const cached = rank(prepare("ordrs"), files, f => f, { nameAtOf: nameAt, cache: cacheFor(files, nameAt) });
  assert.equal(cached[0].item, "src/routes/orders.js");
}

// Quick Open scores up to 1,000 files here per keystroke (more go through ripgrep first). QuickJS is about
// 100× slower than Node, so this must stay well under a millisecond per 100 files in Node.
{
  const parts = ["src", "lib", "components", "routes", "utils", "test", "app", "server", "client", "styles", "hooks", "models"];
  const names = ["index", "orders", "refunds", "payments", "customer", "checkout", "summary", "button", "modal", "auth", "session", "store"];
  const files = [];
  for (let i = 0; i < 1500; i++) files.push(`${parts[i % 12]}/${parts[(i * 7) % 12]}/${parts[(i * 5) % 11]}/${names[(i * 5) % 12]}${i}.tsx`);
  const cache = cacheFor(files, nameAt);
  for (const q of ["o", "ordrs", "chekcout sumary", "cmpnts btn", "zzzz"]) {
    const t = performance.now();
    rank(prepare(q), files, f => f, { nameAtOf: nameAt, cache });
    const ms = performance.now() - t;
    assert.ok(ms < 15, `"${q}" took ${ms.toFixed(1)} ms over 1,500 files`);
  }
}

// Code lines: a word typed out whole beats the same letters spread out; words side by side beat apart.
{
  const s = (q, t) => fuzzyMatch(prepare(q), t)?.score ?? -Infinity;
  assert.ok(s("useState", "useState,") > s("useState", "useStartExam,"));
  assert.ok(s("exprot default", "export default [") > s("exprot default", "export const defaultMarker = () => x"));
  assert.ok(s("thread actions", "actions={agent.threadActions(props.task)}") > s("thread actions", "const gitActionState = useVcsActionState(selectedThreadGitTarget);"));
}

// ripgrep patterns: in order, contiguous, and one edit away.
{
  const { inOrder, oneEdit } = await import("./fuzzy.js");
  const re = p => new RegExp(p, "i");
  assert.ok(re(inOrder("ordjs")).test("src/orders.js"));
  assert.ok(re(`${inOrder("main.js", "")}[^/]*$`).test("mods/viewer/main.js"));
  assert.ok(!re(`^${inOrder("main.js", "")}$`).test("mainxjs"));
  assert.ok(re(`${inOrder("chatvew", "[^/]*")}[^/]*$`).test("apps/web/src/components/ChatView.tsx"));
  assert.ok(!re(`${inOrder("chatvew", "[^/]*")}[^/]*$`).test("chat/view/w.ts"));
  for (const typo of ["chagnes", "chenges", "chnges", "changess"]) assert.ok(re(oneEdit(typo)).test("Changes"), typo);
  assert.ok(!re(`^(?:${oneEdit("chagnes")})$`).test("cabbage"));
}

console.log("fuzzy ok");
