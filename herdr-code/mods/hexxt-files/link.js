// Cmd-click on a file path in a terminal: open it in a viewer tab, at its :line when it has one.
// Web pages, folders and remote files go on to the usual opener.
import { exec } from "herdr";
import { openFile, PASS_THROUGH } from "./repo.js";

export async function handleLink({ link, source }) {
  const path = link.path;
  if (!path || PASS_THROUGH.test(path) || source?.machine) return "pass";
  if ((await exec("test", ["-f", path])).code !== 0) return "pass";
  const goto = link.line ? { line: link.line, col: link.column ?? 1, len: 0 } : null;
  const ok = await openFile({ path, root: source?.cwd ?? null, keep: true, goto });
  return ok ? "handled" : "pass";
}
