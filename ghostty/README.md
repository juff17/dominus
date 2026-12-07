# The Ghostty workspace

A [Ghostty](https://ghostty.org) configuration in which every new window opens
as one layout:

```
┌──────────────────────────────────────────────┐
│ btop (CPU only)                              │
├──────────────────────────────────────────────┤
│ [dir] 1:zsh 2:claude ✻                 ☰ 2/2 │ ← tmux tabs
│ claude / shell                               │
└──────────────────────────────────────────────┘
```

- **Top:** btop, showing only its CPU box. If btop isn't installed, htop runs
  instead. `GHOSTTY_HEADER=0` leaves it out.
- **Below:** a tmux session with its tab bar at the top. Ghostty's tab keys
  drive the tmux tabs: Ctrl+Shift+T new, Ctrl+Shift+X close, Ctrl+Tab /
  Ctrl+Shift+Tab or Ctrl+Shift+Right / Left next and previous, Ctrl+Shift+PgUp
  / PgDn move the tab. A tab's name is cut to 20 characters. When the tabs
  don't all fit, tmux keeps the active one in view and a yellow `◀` or `▶`
  marks the side with tabs cut off; `☰ 3/12` says you're on tab 3 of 12. A tab
  has a × that closes it, and dragging a tab moves it.

It needs only Ghostty, tmux, bash and (for the header) btop: nothing here
reads anything outside this folder.

## Settings

`~/.config/ghostty/layout.env` holds the workspace's own settings, one
`NAME=value` a line, read (never sourced) as each window opens; the
environment wins over the file:

| Name | Default | What |
|---|---|---|
| `GHOSTTY_HEADER` | `1` | `0` leaves btop out |
| `GHOSTTY_TOP_ROWS` | `10` | btop's height, 4 to 30 rows |

Write it yourself; nothing else does.

## How it works

Each window is one Ghostty split running two tmux servers, one inside the
other:

- **The outer tmux** (`layout.conf`, socket `ghostty-layout`) lays the window
  out. It runs one session per window, `layout-<n>`, with no status bar and
  no prefix key. Its panes are btop and the tab session. Ghostty's own splits
  can't do this: its D-Bus actions can open splits but not size them.
- **The tab session** (`tmux.conf`, socket `ghostty`) runs in the outer tmux's
  lower pane and keeps your tabs, as session `ghostty-<n>`. It has no prefix
  key either: `C-b` would swallow the key Claude uses to send a task to the
  background, and `C-b d` would detach the window's client and end the window.

The scripts in `bin/`, which share `bin/lib/workspace.sh`:

- **`ghostty-surface`** is Ghostty's `command`, so it runs in every new split.
  In the first split of a new window it builds that window's outer session at
  the window's size, then attaches to it. Any other split gets your shell. It
  also runs the outer panes: `ghostty-surface top` runs btop and
  `ghostty-surface tabs` the tab session. New windows are told apart from
  splits you open yourself by their D-Bus window number, recorded in
  `$XDG_RUNTIME_DIR/ghostty-layout/<ghostty pid>/known`.
- **`ghostty-tabs --close`** closes a tab: the × on a tab and Ctrl+Shift+X go
  through it. Closing a window's last tab closes the window.
- **Keeping btop's height:** tmux shares a window resize out between the
  panes, so a `window-resized` hook puts btop back to its height after one.

Their logs go to `~/.local/state/ghostty-layout/logs/<script>.log`
(`GHOSTTY_LOG_DIR` moves them), one line per event: the time, the level, the
script, a fixed message, then one JSON object.

## What Dominus relies on

Dominus (the rest of this repo) runs alongside without either reading the
other's files. What they share is the tab server, by name:

- Claude's tabs run on the tmux server `-L ghostty` (`GHOSTTY_TABS_SOCKET` moves
  it here, `AGENT_HUB_TABS_SOCKET` on Dominus's side). Dominus lists its panes
  to find Claude sessions, and makes sessions of its own there for the desktop
  app's terminals.
- A window's tab session is `ghostty-<n>`, and the Ghostty window's title
  names its layout session, `layout-<n>`, so Dominus can switch the window to
  a tab and the Agents widget raise it.
- Dominus sets a Claude tab's `@agent` (its state's glyph) and `@agent_fg`
  (its colour), which `tmux.conf` draws in the tab bar.
- Dominus starts its own tab server sessions with this folder's `tmux.conf`
  when it's linked at `~/.config/ghostty/tmux.conf`.

## Install

Dominus's `./install.sh` doesn't install the workspace. Link each file here
into `~/.config/ghostty/` yourself, file by file, so edits apply live: from the
repo's root,

```bash
mkdir -p ~/.config/ghostty
cp -rs "$PWD"/ghostty/* ~/.config/ghostty/
```

A file already in the way is left as it is, and `cp` says so: move it aside
and run it again. The workspace needs `ghostty`, `tmux` and, for the header,
`btop`.

## Trying a change

The tmux configs run `#{@conf}/bin/<script>`, and each sets `@conf` to the
folder its real file is in, so the scripts come from wherever the links lead.
To try a worktree's scripts in the open windows, point the layout's tmux at
it, and put it back when you're done:

```bash
tmux -L ghostty-layout set -g @conf <worktree>/ghostty
tmux -L ghostty-layout set -g @conf ~/projects/personal/dominus/ghostty
```

A change to `config.ghostty` needs Ghostty to reload its config
(Ctrl+Shift+,); a new window picks up a changed `layout.conf`.

## Limits

- **btop's pane** only displays. It ignores the mouse and never takes focus,
  so keys always go to the tabs. If btop exits anyway, it starts again a second
  later.
- **Dividers:** the line under btop can't be dragged.
- **Right-click** goes to the program under the pointer; tmux's own pane menu
  is turned off.
- **Ghostty tabs:** tabs made from Ghostty's own tab button don't get the
  layout.
- **`shift`+drag** selects across the whole window, btop included, since
  Ghostty sees one split.
