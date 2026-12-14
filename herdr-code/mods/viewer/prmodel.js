// Pure pull-request helpers for the Files panel's PRs mode and the viewer's PR tab. The same file is in
// hexxt-files and viewer (mods can't import each other's files): keep the copies equal.

// One check from statusCheckRollup: a CheckRun (status, conclusion) or a StatusContext (state).
export function checkState(c) {
  if (c.state) return c.state === "SUCCESS" ? "pass" : c.state === "PENDING" || c.state === "EXPECTED" ? "run" : "fail";
  if (c.status && c.status !== "COMPLETED") return "run";
  switch (c.conclusion) {
    case "SUCCESS": return "pass";
    case "FAILURE": case "CANCELLED": case "TIMED_OUT": case "ACTION_REQUIRED": case "STARTUP_FAILURE": return "fail";
    default: return "skip";
  }
}

export const checkName = c => c.name ?? c.context ?? "Check";
export const checkUrl = c => c.detailsUrl ?? c.targetUrl ?? null;

// GitHub lists a check once per run: a re-run leaves the older result behind. Keeps the newest per name.
export function latestChecks(pr) {
  const by = new Map();
  for (const c of pr.statusCheckRollup ?? []) {
    const key = `${c.workflowName ?? ""}/${checkName(c)}`;
    const at = Date.parse(c.startedAt ?? c.completedAt ?? "") || 0;
    const had = by.get(key);
    if (!had || at >= had.at) by.set(key, { c, at });
  }
  return [...by.values()].map(v => v.c);
}

// { state: "fail" | "run" | "pass" | "skip" | null, pass, fail, run, skip, total }
export function checks(pr) {
  const out = { pass: 0, fail: 0, run: 0, skip: 0, total: 0, state: null };
  for (const c of latestChecks(pr)) { out[checkState(c)]++; out.total++; }
  out.state = out.fail ? "fail" : out.run ? "run" : out.pass ? "pass" : out.skip ? "skip" : null;
  return out;
}

export function checksLabel(k) {
  if (!k.total) return "No checks";
  if (k.fail) return `${k.fail} failing${k.run ? `, ${k.run} running` : ""}${k.pass ? `, ${k.pass} passed` : ""}`;
  if (k.run) return `${k.run} running${k.pass ? `, ${k.pass} passed` : ""}`;
  if (k.pass) return k.pass === 1 ? "Check passed" : `All ${k.pass} checks passed`;
  return `${k.skip} skipped`;
}

export function review(pr) {
  if (pr.state === "MERGED") return "merged";
  if (pr.state === "CLOSED") return "closed";
  if (pr.isDraft) return "draft";
  if (pr.reviewDecision === "APPROVED") return "approved";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "changes";
  return "review";
}

export const REVIEW = { merged: "Merged", closed: "Closed", draft: "Draft", approved: "Approved", changes: "Changes requested", review: "Review required" };

// One list: the current branch's pull request first, then the most recently updated.
export function ordered(list, branch = null) {
  const here = pr => Boolean(branch) && pr.headRefName === branch;
  return [...list].sort((a, b) => here(b) - here(a) || Date.parse(b.updatedAt ?? 0) - Date.parse(a.updatedAt ?? 0));
}

// gh's changeType as the letter and tone the Changes list uses.
const CHANGE = { ADDED: ["A", "added"], DELETED: ["D", "deleted"], RENAMED: ["R", "renamed"], COPIED: ["C", "added"] };
export const changeOf = f => CHANGE[f.changeType] ?? ["M", "modified"];

// The part of a many-file unified diff (gh pr diff) that belongs to one path.
export function fileDiff(text, path) {
  const parts = text.split(/^(?=diff --git )/m);
  return parts.find(p => {
    const head = p.slice(0, p.indexOf("\n") >>> 0);
    return head.endsWith(` b/${path}`) || head.endsWith(` "b/${path}"`);
  }) ?? "";
}

// Bots and review tools write long comments: they start folded.
export const isBot = login => /\[bot\]$|(^|-)bot$|code-?review|coderabbit|copilot|sonarcloud|vercel|netlify|codecov/i.test(login ?? "");

// Reviews and comments in time order. A review that only carries inline comments (COMMENTED with no
// body) is left out: its comments live on the files.
export function timeline(pr) {
  const items = [
    ...(pr.comments ?? []).map(c => ({ kind: "comment", id: c.id ?? c.url, author: c.author?.login ?? "ghost", body: c.body ?? "", at: c.createdAt, url: c.url })),
    ...(pr.reviews ?? []).filter(r => r.body?.trim() || r.state !== "COMMENTED")
      .map(r => ({ kind: "review", id: r.id, author: r.author?.login ?? "ghost", body: r.body ?? "", at: r.submittedAt, state: r.state })),
  ];
  return items.sort((a, b) => Date.parse(a.at ?? 0) - Date.parse(b.at ?? 0));
}

export const REVIEW_STATE = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed", DISMISSED: "review dismissed", PENDING: "pending review" };

// gh's viewerDefaultMergeMethod as gh pr merge's flag and the button's words.
export function mergeMethod(m) {
  if (m === "REBASE") return { flag: "--rebase", label: "Rebase and merge" };
  if (m === "MERGE") return { flag: "--merge", label: "Create a merge commit" };
  return { flag: "--squash", label: "Squash and merge" };
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#x27": "'" };
const decode = s => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#39|#x27);/g, (_, e) => ENTITIES[e]);

// The HTML GitHub allows in comments (bots lean on it: <details>, <dl><dd>, <pre> inside quotes, badge
// images) as plain Markdown. The Markdown view draws each wrapper tag as an empty block, so left alone
// they leave tall gaps. Fenced code is kept as written.
export function githubMarkdown(text) {
  const parts = (text ?? "").replace(/\r\n/g, "\n").split(/(^ {0,3}(?:```|~~~)[^\n]*\n[\s\S]*?^ {0,3}(?:```|~~~)[ \t]*$)/m);
  const out = parts.map((part, i) => (i % 2 ? part : htmlToMarkdown(part))).join("");
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function htmlToMarkdown(s) {
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  // A <pre> keeps its lines: each becomes a hard line break, its quote markers left in place.
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, body) => body.split("\n")
    .map(l => (/^[\s>]*$/.test(l) ? l.trim() : `${l.replace(/\s+$/, "")}  `)).join("\n"));
  s = s.replace(/<summary[^>]*>([\s\S]*?)<\/summary>/gi, (_, t) => `\n\n**${t.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}**\n\n`);
  s = s.replace(/<\/?(details|dl|dd|dt|div|p|table|tbody|thead|tr|blockquote|sub|sup|ins|span|center)[^>]*>/gi, "\n");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${"#".repeat(Number(n))} ${t.trim()}\n\n`);
  s = s.replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, t) => `[${t.trim()}](${href})`);
  s = s.replace(/<(b|strong)>([\s\S]*?)<\/\1>/gi, "**$2**");
  s = s.replace(/<(i|em)>([\s\S]*?)<\/\1>/gi, "*$2*");
  s = s.replace(/<code>([\s\S]*?)<\/code>/gi, (_, t) => `\`${decode(t)}\``);
  s = s.replace(/<img[^>]*>/gi, "");
  s = s.replace(/<\/?[a-z][a-z0-9-]*(\s[^<>]*)?\/?>/gi, "");
  s = decode(s);
  // Lines left holding only spaces or quote markers count as blank. A blank quote line stays only between
  // two quoted lines with words, as a paragraph break.
  const lines = s.split("\n").map(l => (/^[\s>]*$/.test(l) ? l.replace(/\s+/g, "") : l));
  const words = l => l !== undefined && l.startsWith(">") && l !== ">";
  return lines.filter((l, i) => l !== ">" || (words(lines[i - 1]) && words(lines[i + 1]))).join("\n");
}

export const prPath =(root, n, file = null) => `${root}/${file ?? ""}#pr${n}`;
