// Cmd-click on a path in a terminal: a file opens in a viewer tab, at its :line when it has one; a folder
// opens as a folder tab. Web pages, apps and remote paths go on to the usual opener.
import { exec } from "herdr";
import { openFile, PASS_THROUGH } from "./repo.js";

export async function handleLink({ link, source }) {
  const path = link.path && link.path.length > 1 ? link.path.replace(/\/+$/, "") : link.path;
  if (!path || PASS_THROUGH.test(path) || source?.machine) return "pass";
  const dir = (await exec("test", ["-d", path])).code === 0;
  if (!dir && (await exec("test", ["-f", path])).code !== 0) return "pass";
  const goto = !dir && link.line ? { line: link.line, col: link.column ?? 1, len: 0 } : null;
  const ok = await openFile({ path, root: source?.cwd ?? null, keep: true, goto, ...(dir ? { dir } : {}) });
  return ok ? "handled" : "pass";
}
