// The Files panel's popup menus. A popup's tasks end when it closes, so a chosen item hands its work to
// the panel through shared "files.request" ({ n, root, action, target }) and closes.

import { v_flex, ScrollHandle } from "gpui-base";
import { props, closeOverlay, openOverlay, setShared, theme, checking, window } from "herdr";
import { I, look, menuRow, menuDivider, pressed } from "./ui.js";
import { Entrance, popIn, below } from "./motion.js";

const ROW = 30, DIVIDER = 9;
const revealLabel = () => (window()?.platform === "macos" ? "Reveal in Finder" : "Show in folder");

export function items(spec) {
  const t = spec.target ?? {};
  const g = spec.git;
  switch (spec.kind) {
    case "tree": {
      const file = !t.dir;
      return [
        ...(file ? [["open", "file-symlink", "Open"], ["blame", "git-commit", "Blame", g && t.tracked], ["history", "history", "File history", g && t.tracked], "-"] : [["open-folder", "folder-open", "Open in tab", !spec.on], "-"]),
        ["new-file", "file-plus", "New file…"],
        ["new-folder", "folder-plus", "New folder…"],
        ...(t.root ? [] : [["rename", "pencil", "Rename…"], ["duplicate", "copy", "Duplicate"], ["delete", "trash-2", "Delete", true, null, true]]),
        "-",
        ...(g && t.changed && file ? [["open-changes", "git-compare", "Open changes"]] : []),
        ...(g && !t.ignored ? [["stage", "plus", t.dir ? "Stage folder" : "Stage"], ["unstage", "minus", t.dir ? "Unstage folder" : "Unstage", t.dir || t.staged], ["discard", "undo-2", "Discard changes", t.dir || t.unstaged || t.untracked]] : []),
        ...(g && !t.root && !t.ignored ? [["ignore", "eye-off", "Add to .gitignore"]] : []),
        "-",
        ["copy-path", "copy", "Copy path"],
        ["copy-relative", "copy", "Copy relative path"],
        ["reveal", "folder-open", revealLabel(), !spec.on],
        ["terminal", "terminal", "Open in terminal"],
        ...(t.dir ? [["find-in-folder", "search", "Find in folder…"]] : []),
        ...(t.root ? ["-", ["refresh", "refresh-cw", "Refresh"], ["collapse", "list-collapse", "Collapse folders"]] : []),
      ];
    }
    // Another mod's own rows (it can't import this file): the choice comes back in "files.request" too.
    case "items": return spec.items ?? [];
    case "scm-file": {
      const staged = t.group === "staged", merge = t.group === "merge";
      return [
        ["scm-open-changes", "git-compare", "Open changes", !merge],
        ["open-file", "file-symlink", "Open file"],
        "-",
        ...(merge ? [["stage-path", "plus", "Mark resolved (stage)"]] : staged ? [["unstage-path", "minus", "Unstage"]] : [["stage-path", "plus", "Stage"], ["discard-path", "undo-2", "Discard changes"]]),
        "-",
        ["copy-relative", "copy", "Copy relative path"],
        ["reveal", "folder-open", revealLabel(), !spec.on],
        ...(t.untracked ? [["ignore", "eye-off", "Add to .gitignore"]] : []),
        ...(!t.untracked ? [["history", "history", "File history"]] : []),
      ];
    }
    case "scm-folder":
      return [
        ...(t.staged ? [["unstage", "minus", "Unstage folder"]] : [["stage", "plus", "Stage folder"], ["discard", "undo-2", "Discard changes in folder"]]),
        "-",
        ["copy-relative", "copy", "Copy relative path"],
        ["reveal", "folder-open", revealLabel(), !spec.on],
        ["find-in-folder", "search", "Find in folder…"],
      ];
    case "scm":
      return [
        ...(t.operation ? [["op-continue", "check", `Continue ${t.operation}`, !t.conflicts], ["op-abort", "x", `Abort ${t.operation}`, true, null, true], "-"] : []),
        ["fetch", "download", "Fetch", t.upstream],
        ["pull", "arrow-down", "Pull", t.upstream],
        ["pull-rebase", "arrow-down", "Pull (rebase)", t.upstream],
        ["push", "arrow-up", t.upstream ? "Push" : "Publish branch", t.hasHead],
        "-",
        ["stage-all", "plus", "Stage all changes", t.changes > 0],
        ["unstage-all", "minus", "Unstage all", t.staged > 0],
        ["discard-all", "undo-2", "Discard all changes", t.changes > 0],
        "-",
        ["stash", "archive", "Stash all changes", t.staged + t.changes > 0],
        ["stash-staged", "archive", "Stash staged changes", t.staged > 0],
        ["stash-pop", "archive-restore", "Pop latest stash", t.stashes > 0],
      ];
    case "pr":
      return [
        ["pr-open", "git-pull-request", "Open"],
        ["pr-web", "external-link", "Open on GitHub"],
        ["pr-checks", "circle-check", "Checks"],
        "-",
        ["pr-checkout", "git-branch", t.current ? "Checked out" : "Check out", !t.current],
        ["pr-copy-link", "copy", "Copy link"],
        ["pr-copy-branch", "copy", "Copy branch name"],
        "-",
        ...(t.mine ? [] : [["pr-approve", "circle-check", "Approve", !t.draft]]),
        ...(t.draft ? [["pr-ready", "eye", "Mark ready for review"]] : t.mine ? [["pr-draft", "git-pull-request-draft", "Convert to draft"]] : []),
        ["pr-merge", "git-merge", "Merge…", !t.draft],
      ];
    case "commit":
      return [
        ["commit", "check", "Commit"],
        ["commit-push", "arrow-up", t.upstream ? "Commit & push" : "Commit & publish"],
        ["commit-amend", "pencil", "Commit (amend)", t.hasHead],
        "-",
        ["undo-commit", "undo-2", "Undo last commit", t.hasHead],
      ];
    default: return [];
  }
}

// Rows of [action, icon, label, enabled = true, hint, danger]; "-" is a divider. Leading, trailing and
// doubled dividers are dropped.
// A row given an `enabled` slot is off when it's falsy: conditions like `t.dir || t.unstaged` yield undefined.
export const off = it => it.length > 3 && !it[3];

function rows(spec) {
  const out = [];
  for (const it of items(spec)) {
    if (it === "-") { if (out.length && out[out.length - 1] !== "-") out.push("-"); continue; }
    out.push(it);
  }
  while (out[out.length - 1] === "-") out.pop();
  return out;
}

export function openMenu(spec) {
  const list = rows(spec);
  const height = 12 + list.reduce((h, it) => h + (it === "-" ? DIVIDER : ROW), 0);
  // A button's menu drops from under it, right edges aligned; a right-click's opens at the pointer.
  const at = spec.at ?? (spec.fromButton ? below(pressed.bounds, 232, "end") : undefined);
  openOverlay({ mod: "hexxt-files", kind: "popup", frame: "none", width: 232, height: Math.min(height, 560), ...(at ? { at } : {}), props: { kind: "menu", spec } });
}

export class ContextMenu {
  constructor(cx) {
    this.at = -1;
    this.entrance = new Entrance(cx);
    this.focus = cx.focus_handle();
    this.focus.focus();
    this.scroll = ScrollHandle.new();
  }

  choose(item) {
    const spec = props().spec;
    closeOverlay(props().overlay);
    const [action] = item;
    // `panel`: only the panel that opened the menu acts, even when two show the same folder.
    setShared("files.request", { n: Date.now(), panel: spec.panel ?? null, root: spec.root, action: action === "commit" ? "commit-now" : action, target: spec.target });
  }

  render() {
    const t = theme(), l = look(t);
    const spec = props()?.spec ?? { kind: "tree", target: {} };
    const list = rows(spec);
    const live = list.map((it, i) => [it, i]).filter(([it]) => it !== "-" && !off(it));
    return popIn(v_flex(), this.entrance).id("files-menu").track_focus(this.focus).size_full().p(5).rounded(14).bg(l.panel).border_1().border_color(l.line)
      .text_size(12.8).overflow_y_scrollbar().track_scroll(this.scroll)
      .on_key_down((e, cx) => {
        const pos = live.findIndex(([, i]) => i === this.at);
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "down" || e.key === "up") {
          const next = live[(pos + (e.key === "down" ? 1 : live.length - 1) + (pos < 0 && e.key === "up" ? 1 : 0)) % live.length];
          this.at = next?.[1] ?? -1;
          this.scroll.scroll_to_item(this.at);
        } else if (e.key === "enter" && pos >= 0) this.choose(list[this.at]);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(list.map((it, i) => it === "-" ? menuDivider(t)
        : menuRow(t, { id: `fm-${it[0]}`, icon: I(it[1]), label: it[2], hint: it[4], danger: it[5], disabled: off(it), selected: i === this.at, onClick: () => this.choose(it) })));
  }
}

export { checking };
