# Herdr Code

**Your coding agents and your editor, in one window.** Herdr Code is my setup for
[Herdr](https://herdr.dev), the desktop app for terminals and coding agents. It adds everything I used to
keep VS Code open for: file tabs, a real file tree, diffs, source control and a Markdown editor, right next
to the agents doing the work.

![Claude Code working on a refunds feature, with the project's spaces and agents in the sidebar and its file tree on the right](screenshots/overview.png)

## Read every change, side by side

Click a changed file and its diff opens as a tab: side by side or unified, with syntax highlighting, and a
button to stage or revert each hunk. The tree beside it colours files the way VS Code does, so you see at a
glance what's modified, new, staged or ignored.

![A side-by-side diff of orders.js next to the file tree, with modified files in yellow and new ones in green](screenshots/diff.png)

## Source control without leaving

Write the commit message, stage a file or a single hunk, stash, pull and push, and follow the branch graph.
Code tabs know Git too: a strip beside the text marks what changed, the status bar shows who last touched
the line you're on, and the tab switches between Edit, Diff, Blame, History and Merge.

![The Changes panel with staged and unstaged files and the branch graph, beside a code tab showing changed lines](screenshots/changes.png)

## Find anything, typos and all

Every search is fuzzy: files (⌘P), spaces and tabs (⌘K), commands (⌘⇧P), and every line of the project
(⌃⌥F). Words match in any order, letters may be skipped, and a typo or two is forgiven, so `refnd order`
still finds `refund(order, amount)`. Big projects stay quick: ripgrep shortlists, then the best matches rise
to the top.

![Code search for "refnd order" listing matching lines from orders.js and its tests, with the matched letters lit](screenshots/code-search.png)

## Markdown that feels like Notion

READMEs and notes open in a block editor: type `/` for a heading, list, to-do, quote, code block or divider,
and drag blocks around by their handle. Tables and images show as they will on GitHub. Files you don't touch are saved exactly as they were, and Source shows
the raw text.

![The project's README in the block editor: headings, a code block, a table and to-dos](screenshots/markdown.png)

## Every kind of file

Images, PDFs, CSV and Excel tables, JSON and YAML trees, SQLite databases, archives, fonts, hex, Office
documents, audio and video all open as tabs. Even images have diffs: side by side, a swipe slider, a fade or
a heat map of what changed.

![A painted meadow, repainted at golden hour with a tree added, compared with a swipe slider between the two versions](screenshots/image-diff.png)

## Agents at a glance

Every project gets a space with its own logo. Agents are grouped by what they need from you: one that's
waiting is flagged in the sidebar, on its space and its tab, and with a notification. Dev servers your
terminals started are listed with their ports, and the sky behind the sidebar follows the real time of day
and weather where you are.

![An agent asking permission to run a command, flagged as needing you in the sidebar](screenshots/needs-you.png)

## And the rest

- **⌘P** opens any file by name, **⌘⇧P** runs any command, **⌘K** jumps to any space or tab, named after what its agent
  is doing.
- Files you open from the terminal (`open notes.md`, or Cmd-click on `orders.js:42`) land in a tab, so
  agents can show you things.
- Side panels for my own data: usage across my Claude Code, Codex and Antigravity accounts, and today's
  calories from my [meal tracker bot](https://github.com/hexxt-git/meal-tracking-bot). A Tailscale panel
  switches the network on and off and pings, opens SSH to or sends files to its devices. Fold them, drag
  them into a new order, or switch them off.
- One quiet, near-black look for every menu and dialog, with subtle motion: menus drop from the button that
  opened them and dialogs rise in.

![The Settings screen](screenshots/settings.png)

## Install

```sh
git clone https://github.com/hexxt-git/herdr-code && cd herdr-code
node tools/install.mjs --switch
```

That copies the layout, its mods and themes into `~/.config/herdr-app`, adds the shortcuts and programs
without replacing any of yours, checks every mod, and lists the programs the viewers use with the one
command that installs what's missing. Run it again after a `git pull` to update.
Or point a coding agent at this repo: [`RECIPE.md`](herdr-code/RECIPE.md) describes every part for an
agent to build or adapt.

**macOS, Linux and Windows (WSL).** Everything works on macOS. On Linux and Windows the shortcuts become
ctrl-shift ones (⌘T is ctrl-shift-T), the clipboard, trash and "open" use what the system has (wl-copy or
xclip, gio or trash-cli, xdg-open or Explorer), and two viewers stay Mac-only: image diffs and font sheets,
which macOS draws. `sh tools/doctor.sh` checks a machine any time.

<details>
<summary>By hand</summary>

1. Copy `herdr-code/layouts`, `herdr-code/mods` and `herdr-code/themes` into `~/.config/herdr-app/`.
2. Merge `herdr-code/keys.json` and `herdr-code/programs.json` into the files of the same name there
   (off macOS, turn `cmd-` into `ctrl-shift-`).
3. Run `herdr-app check ~/.config/herdr-app/mods/<name>` for each mod, then
   `herdr-app do layout.switch '{"name":"herdr-code"}'`. `ctrl-shift-l` switches back.
4. For `open` in Herdr terminals, add to `~/.zshrc` or `~/.bashrc` (Node 22+):
   `[ -n "$HC_TERMINAL_SOCKET" ] && export PATH="$HOME/.config/herdr-app/mods/hexxt-files/bin:$PATH"`
5. Accounts reads `~/.local/bin/ccswap list --json`; Nutrition reads `~/.config/meal-tracker/api.json`
   (`{ "url": "…/telegram-webhook/api", "key": "mt_…" }`). Until then they say how to set them up, or you
   can switch them off in the tab row.

</details>

<details>
<summary>Working on it</summary>

```sh
npm install && npm test   # the mods' tests, run under Node with stand-ins for Herdr's modules
npm run lint              # undefined names and unused imports
npm run check             # herdr-app check on every mod

sh demo/start.sh && sh demo/stage.sh   # a separate demo window with made-up projects and agents
sh demo/shoot-all.sh                   # every screenshot here
sh demo/reset.sh                       # delete the demo
```

Matching VS Code themes are in [`vscode/hexxt-themes/`](vscode/hexxt-themes).

</details>

File icons come from [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme)
(MIT) via [cybertron288/herdr-mods](https://github.com/cybertron288/herdr-mods).
