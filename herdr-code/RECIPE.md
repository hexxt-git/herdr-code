# herdr-code

A dark, borderless take on Herdr's main layout, built to replace VS Code, where every space shows its
project's logo. The sidebar lists spaces grouped by folder, with agents and the dev servers your terminals started
underneath. On the right sits a stack of side panels: Files (with Changes, Search and PRs modes),
Claude/Codex account usage, a nutrition tracker, and Tailscale. Clicking a file opens it in a tab: a code editor, a
Notion-style Markdown editor, or a viewer for images, PDFs, tables, archives, fonts, SQLite and video.

![herdr-code](preview.png)

## What you see

Left to right:

- **Sidebar**, 278 px (folds to a 76 px rail on macOS, 44 px elsewhere), on the theme's `chrome` (`#0a0a0a`).
  - Top row, 46 px: room for the macOS window buttons, then the fold button. Without window buttons, a
    "Search or run" field (opens the palette) takes the row.
  - **Spaces**: one row per space, 28 px. Each row has a 16 px project logo (or a faint letter tile), the
    name, and only what's unusual about its git state: the repo name when the space is named differently,
    the branch unless it's `main`/`master`, and ahead/behind arrows. Spaces sit under a foldable heading
    named after the folder their project (git checkout, else folder) is in: `~/code/work/api` under
    "work". Home is on top, projects right in home are "other", last; the rest keep the order of their
    first space. A heading's + starts a space in that folder. A worktree's space nests
    under its main checkout with a branch icon. Other machines get their own headings.
  - **Agents**: a heading with the count, then agents grouped by status (Needs you, Working, Done, Idle,
    with Idle folded) or by space. A row shows the program icon, space and task, age, and a status mark.
    Helpers (sub-agents) hang under their parent with tree lines.
  - **Servers**: TCP listeners started from Herdr terminals, each with its project logo, tool name
    (vite, next.js, uvicorn, postgres, …) and ports, plus an open-in-browser arrow. Docker containers a
    terminal started are listed too.
  - Footer, 35 px: the machine picker and a settings gear.
- **Tab row**, 46 px: rounded tabs (35 px tall, 9 px top corners) whose active tab is fused to the sheet
  below. Tabs show the program icon and the agent's live title, a status mark, and a close button.
  Overflowing tabs fade out and collapse into a count chip. On the right, toggles for each side panel.
- **Sheet**: the shown tab's panes on `#0f0f0f` with 11 px rounded corners, a 32 px header per pane
  (program, folder, branch), a 1 px `accent` (`#407ed6`) focus line, and a 0.15 veil over unfocused panes.
- **Side panels**, 326 px column (280–900), 8 px apart, each 11 px rounded; any combination, in any order.

Theme `hexxt-dark`: background `#0f0f0f`, chrome `#0a0a0a`, foreground `#fafafa`, accent `#407ed6`,
borders `#ffffff18`. `hexxt-ayu` is the same structure in Ayu Dark colours. Light appearance uses `hexxt-light`: the same
structure on white (background `#ffffff`, chrome `#f5f5f5`, foreground `#0a0a0a`, accent `#2f6fcf`, borders
`#00000014`), with darker ANSI colours so terminal text reads on white. In light appearance the sidebar sky keeps
each scene's hue at a pastel brightness (`LIGHT_*` in `sky.js`).
Every menu and dialog is the same near-black card (`#050505`, `#ffffff12` hairline, 14 px corners for
menus, 20 px for dialogs) drawn without Herdr's frame: menus, toasts, confirm, rename, the palette, Go to,
Quick Open, the branch picker, new worktree, add machine and Settings. Inside them, fields are borderless
(`#ffffff0f`, `#ffffff12` when focused), rows hover at `#ffffff0f` and select at `#ffffff12`, and the accent
colour is not used: status colours only mark status. Settings and the confirm card dim the app behind them
more than Herdr's own backdrop does. Resize handles show no highlight, as Herdr's pane splits don't.

## How it behaves

- **Agent status**: working shows a spinner; blocked shows a red "Needs you" pill (a warning icon on the
  rail) and a dot on the space and tab; done shows a filled dot until you look; idle shows a hollow ring.
- **Notifications** slide down from the top edge as a 560 px banner with the program's icon. Several stack
  as a deck. A banner leaves after 40 s or once you focus what it's about; hovering holds it, and a click
  runs its action.
- **Spaces**: click to switch, drag to reorder within a group, right-click for rename, worktrees, colour,
  logo (choose a file, letter tile, project logo, edit the settings file) and close.
- **Logos** come from `space-logos.json` (folder → image or `"none"`), then `.herdr/logo.svg|png`, then the
  repo's best favicon/icon/logo, then a letter tile. The file is re-read every 2 s.
- **Tabs**: drag to reorder, double-click or F2 to rename (⇧F2 renames the space), the mouse wheel steps
  through them. New tabs go last. Closing a tab with unsaved file edits or a running program asks first,
  also on ⌘W and on ⌃D in Go to.
- **Side panels**: toggled from the tab row or the palette. Drag a panel's top-centre grip onto another to
  swap them. Files follows the focused pane's folder and marks git changes; its modes:
  - Files: the explorer. Enter or F2 renames, Space previews, ⌘↓ opens, ⌘⌫ deletes, dragging moves (Undo
    in the toast).
  - Changes: commit box (⌘↩), Conflicts / Staged / Unstaged, stashes, the graph (current branch or all;
    a click expands one commit into its changed files, each opening that file's diff in the commit),
    merge/rebase continue and abort. "Commit N files" stages everything first when nothing is staged.
  - Search: ripgrep, with include/exclude globs.
  - PRs: `gh pr list`, refreshed every two minutes; the current branch's PR first.
  Accounts reads `ccswap list --json` (click an account, then Switch). Nutrition reads the meal tracker's
  API, by day or week. Both say "Not set up" when their tool or file is missing. Tailscale turns the network
  on and off and lists its devices (copy, ping, SSH in a tab, send files, exit node), the ports served to it
  and its settings, through the `tailscale` command (the app's or a plain `tailscaled`'s).
- **File tabs**: one click opens a temporary (italic) tab, replaced by the next click; a double-click or
  an edit keeps it. ⌘S saves. Video plays in a terminal tab with a floating control bar.
  - Code: word wrap by default, a change strip beside the text, Edit / Diff / Blame / History / Merge.
  - Diffs: side by side or unified, syntax-highlighted (Prism), long ones virtualised; per-hunk stage and
    unstage.
  - Image diffs: 2-up, Swipe, Fade or Heat (1–4 or Tab to switch, ←/→ move the slider); the status bar says
    how much changed. An SVG's Source button shows its text diff.
- ⌘P Quick Open, ⌘K Go to (spaces and tabs), ⌘⇧P the palette, ⌃⌥F code search, ⌘B folds the sidebar
  (bold in Markdown), ⌘, opens the custom Settings.
- All four searches are fuzzy: each word matches on its own in any order, its letters in order, and a
  word of 4+ letters may have one typo (two from 8 letters). Code search lists lines with file:line and
  opens the file at the line.

## Built from

- `layouts/herdr-code.json`: a clone of `main`. Root row: `sidebar` column (`sidebar-top`, a
  `sidebar-lists` column of `spaces` and `agents`, `sidebar-footer`, all the `hexxt-sidebar` mod with
  `props.part`) and `work` column (`tabs` = `hexxt-tabs`, `work-body` row of `sheet-left-margin`, `sheet`,
  `sheet-right-margin`, then `work-bottom`). `sheet` holds `main` (tab block, header `sheet-pane`, floating
  `video-bar`) and the `panel` column (`p-files` `hexxt-files`, `p-accounts` `accounts`, `p-meals` `meals`,
  `p-tailscale` `tailscale`, each `props.bare`). Root sets `terminal_menu: hexxt-menu`, `toast: hexxt-toast`, `titlebar: none`. Layout
  options: pane gaps, sidebar button, space marks, helpers. `preview` is `layouts/herdr-code.png`.
- Mods:
  - `hexxt-sidebar` (clone of `sheet-side`): `spaces.js`, `agents.js`, `servers.js` + pure `detect.js`
    (tested by `detect.test.mjs`), `logos.js`, `menus.js` (space, sort and logo menus), `sidebar.js`. It
    shares each space's logo in `space.logos` for Go to.
  - `hexxt-tabs`: tab row, panel toggles and order (`panels.open` in its store), and the key commands
    `hexxt-tabs.close`, `.sidebar`, `.rename`, `.rename-space`, `.explorer`, `.search`, `.scm`, `.prs`,
    `.panel-<id>`.
  - `hexxt-files`: the Files panel (`main.js`) with `scm.js` (Changes), `graph.js`, `search.js`, `prs.js`,
    `quick.js` (⌘P), `code.js` (⌃⌥F, command `hexxt-files.code[:query]`), `branches.js`, `menu.js`, and
    pure `git.js`. Git writes from it and from the viewer go through one per-repository queue
    (`globalThis[Symbol.for("herdr.gitQueue.v2")]`).
  - `fuzzy.js`: the shared matcher (tested by `hexxt-files/fuzzy.test.mjs`), copied into `hexxt-files`,
    `hexxt-palette` and `hexxt-picker`. QuickJS scores roughly 25,000 paths a second, so Quick Open scores up to
    1,000 files in memory and shortlists bigger projects with ripgrep first (`inOrder`, `oneEdit`
    patterns); code search always goes through ripgrep.
  - `hexxt-files`, `accounts`, `meals`, `tailscale`: side panels sharing `grip.js` (shared state `panel.drag` /
    `panel.swap`).
  - `viewer` (file tabs, one kind per file type) and `video-bar`, talking to `viewer/herdr-video`
    through `viewer/.state/video/<terminal>.json` and a FIFO. Git views live in `textgit.js` and
    `gitkinds.js`, image diffs in `imagediff.js` + `image-diff.swift`, syntax colours in `syntax.js` +
    vendored `prism.js`.
  - `hexxt-picker` (⌘K) and `hexxt-palette` (⌘⇧P): copies of Herdr's picker and palette, drawn as the card.
  - `hexxt-toast`, `hexxt-confirm`, `hexxt-prompt`, `hexxt-menu`, `hexxt-new-menu`, `hexxt-worktree`, `hexxt-machine-add`,
    `hexxt-settings` (copies of Herdr's dialogs and settings screen, drawn as the card). Each reopens itself
    frameless if something opens it with Herdr's frame.
  - `hexxt-scrim`: a 32% black frameless window under Settings and the confirm card, deepening Herdr's
    dialog backdrop. The dialog sets shared `scrim.token`, passes it in props and clears it on close;
    a scrim whose token is stale closes itself.
- Shipped mods it reuses: `sheet-pane`, icons from `workspace-chrome`, `pane`, `tabs`, `files`.
- `keys.json`: for this layout ⌘W, ⌘B, ⌘P, ⌘K, ⌘⇧E/F, ⌃⌥F, ⌃⇧G, F2, ⇧F2; ⌘S/⌘B/⌃G in the viewer; ⌘⇧P
  the palette; ⌘, Settings. `programs.json`: names the video player "Video".
- Programs it runs: `git`, `rg`, `lsof`, `ps`, `find`; optionally `gh` (PRs), `docker` (Servers),
  `~/.local/bin/ccswap` (Accounts), `tailscale` (Tailscale), `ffmpeg`/`ffprobe`/`ffplay` (audio, video, images), `pdftoppm`/
  `pdfinfo`/`pdftotext` (PDF), `bsdtar` (archives), `sqlite3`, `xxd`, `ruby` (YAML), `swiftc` (font
  previews, image diffs; macOS only). `tools/doctor.sh` lists them with install commands per system.
- `sys.js` (the same file in viewer, hexxt-files, hexxt-sidebar, hexxt-menu and tailscale) holds everything that differs by
  system: clipboard (pbcopy, wl-copy, xclip, xsel, clip.exe), opening and revealing (open, xdg-open or the
  FileManager1 D-Bus call, explorer.exe under WSL), `stat` (BSD or GNU), image size and PNG conversion
  (sips, else ffmpeg/ffprobe), copying a picture, and the trash (trash, gio, trash-put). Office documents
  use textutil or pandoc, plists plutil or Python.

## Watch out

- **What it reaches**: Nutrition fetches from the URL in `~/.config/meal-tracker/api.json` (the
  [meal tracker bot](https://github.com/hexxt-git/meal-tracking-bot)'s read-only API). Accounts runs
  `~/.local/bin/ccswap`. Tailscale runs `tailscale`, which changes this computer's connection and settings.
  Servers reads every listening socket and the process table. Files and the viewer
  read anywhere you browse; the viewer writes only files you save, plus its cache in `mods/viewer/.cache/`.
- macOS, Linux and Windows (whose commands run in WSL): system calls go through `sys.js`, never `pbcopy`,
  `open`, `sips` or `stat -f` directly. Image diffs and font sheets are drawn with CoreGraphics/CoreText and
  say so elsewhere. Off macOS, `tools/install.mjs` turns `cmd-` shortcuts into `ctrl-shift-` ones (no
  ctrl-alt on Windows, where it's AltGr). Remote spaces work for the lists, but file tabs on other
  machines are read-only and video plays only locally.
- A space's group follows its git checkout once git answers; until then it uses the space's folder, so a
  space opened in a subfolder can show under that subfolder's parent for a moment.
- `hexxt-settings` is a copy of Herdr's settings screen from 0.1.21: diff it against `frame/settings/main.js`
  after a Herdr update. It can't see which layout options need a missing mod.
- Mod commands (`hexxt-tabs.close`) reach shown copies only, so ⌘W is bound in `layout:herdr-code`.
- A new mod folder without `mod.json` gets docked into the shown layout the moment Herdr sees it: write
  `mod.json` (`"place": "none"`) before `main.js`.
- Herdr's own toast frame can't move: `hexxt-toast` closes it and reopens the notification as a frameless
  window, measuring the screen first. Menus and Settings reopen themselves frameless the same way.
- A render that runs past about 50 ms is stopped ("interrupted"; the last good frame stays), and every
  element in the window is laid out and painted again on each frame, which runs ~30 times a second
  while any agent works or a terminal prints. So the file tree and file History are virtual lists (the
  tree's rows hold no handlers: a wrapper finds the row from the pointer's y and the fixed row height, and
  the rename field is drawn over its row); diffs past 120 rows are virtual (their hunk buttons move to
  the status bar); Changes, Search and the graph draw 100 rows (graph: 50) a page with a "show more"
  row, straight graph lanes as plain boxes. Work over a whole diff or file happens when it loads, not in
  `render`. Virtual lists take at most 10,000 per-row sizes; past that pass one size.
- Working spinners are retained nested views (`spinner.js`, a pool made in `init`), so their animation
  redraws the icon rather than the whole sidebar or tab bar.
- What runs in the background is kept to what can have changed: `git status` only for watch batches that
  can change it (`watchImpact()`: not ignored folders, not `.git` objects or logs), at least 1.5 s apart;
  folders are read with `fs.readdir`; the sidebar's `.git` watch reacts to refs only; Servers' `lsof`/`ps`
  every 10 s while the window is in front; viewer tabs not on screen do nothing, and the shown one polls
  the file, index and HEAD with one `stat`. Typing only marks the buffer dirty; copies of the buffer,
  conflicts, the draft and blame (files up to 4,000 lines) wait for a pause.
- Virtual-list rows can't hold handlers, long synchronous JS gets stopped (yield with `cx.sleep(1)`),
  and saving a mod file reloads it without `close()`: the viewer restarts its timers from `render`. A
  reload can strand other mods' timers (the sidebar stops loading logos and git state): restart Herdr.
- An event handler's `cx` dies when it returns: work after an `await` runs in `cx.spawn(async cx => …)`.
- A picture shown for the first time paints a frame or seconds later, with nothing to say when: views
  that show new pictures keep redrawing for a while (`repaintNewIcons`, `pictureAdded`).
- Style calls such as `flex_shrink()` need a value; Herdr's load check doesn't draw, so only drawing
  finds a missing one (the test stand-in fails on it).
- `hexxt-picker`, `hexxt-palette`, `hexxt-worktree`, `hexxt-machine-add` and `hexxt-settings` are copies of shipped mods:
  diff them against the originals after a Herdr update.
- Herdr drops a Kitty image as wide as the terminal, so the video player keeps a column free each side.

## Done when

- `herdr-app check` passes for every mod in `mods/`, and `layout.switch {"name":"herdr-code"}` shows the
  window above with no `layout.error`.
- A git repo with a `favicon.svg` shows that logo next to its space; `"none"` in `space-logos.json` turns
  it into a letter tile within 2 s.
- An agent reporting `blocked` shows "Needs you" in the agents list, a dot on its space and tab, and a
  banner at the top; focusing it dismisses the banner.
- `python3 -m http.server 4174` in a Herdr terminal appears under Servers as `http.server :4174`.
- Clicking a Markdown file in Files opens an italic tab with the block editor; typing un-italicises it,
  and ⌘W then asks before discarding.
- From the repo root, `npm test`, `npm run lint` and `npm run check` pass.
- Changing an image in a repo and clicking it in Changes opens a diff tab with the two versions, a swipe
  slider, and the share of pixels that changed.
