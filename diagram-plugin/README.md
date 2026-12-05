# diagram-pane

Renders the Mermaid diagrams the agent draws (`mcp__diagram-pane__show`) to
PNGs and shows them beside the chat. Asked for a high-quality image, the
agent hand-places an SVG instead (`mcp__diagram-pane__show_svg`, following
`skills/make-diagram/svg-kit.md`). `render/svg-render.mjs` draws it with
Chrome through the puppeteer mermaid-cli brings, and measures its layout in
the same page: labels that overlap, sit on a line or cross a box's edge, and
lines through a box, go back to the agent like a Mermaid parse error, and
nothing shows until they're fixed. The SVG stays beside its PNG in the
cache.

## Viewer

Diagrams can show in one of two places. Pick one with the `VIEWER` constant at
the top of `hooks/register.tsx`.

| `VIEWER`            | Where diagrams show                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `'ghostty'` (default) | dv, the diagram viewer in the left pane of the Ghostty layout. The in-chat pane never opens on its own. |
| `'claude'`          | The pane inside Claude Code, opened each time a diagram is drawn and on resume when tabs were saved.                  |

Both modes render every diagram. The tabs belong to the session that drew
them: a new session starts with none, `claude --resume` brings that session's
own back, and `/clear` starts over. The store keeps the 20 sessions that drew
something used last (and any whose pictures a pane file still lists), each
under a key of its own (`session:<id>`), so sessions saving at once don't
overwrite each other; one that drew nothing keeps no record.
`/diagram-pane` opens the in-chat pane in either mode.

dv lives in this repo's `ghostty/viewer/`, not in the mod. In the Ghostty
layout `Alt+D` opens it in a window of its own (`~/.config/ghostty/bin/ghostty-diagrams`),
showing the active tab's diagrams. Outside that layout, with `'ghostty'` set, nothing shows a diagram until you run
`/diagram-pane` or start dv yourself; it then shows the tabs written last:

```sh
node ~/.config/ghostty/viewer/diagrams/diagram-view.ts
```

## Pane files

dv reads only these, so they're the contract between the mod and dv. A session
running in tmux writes its tabs to
`$XDG_CACHE_HOME/claude-diagram-pane/panes/<socket>-<pane>.json` (default
`~/.cache/...`): `<socket>` is the tmux socket's name, `<pane>` the pane id
without its `%`, so `ghostty-12.json`. A background job (`claude --bg`, which
runs outside tmux, with `CLAUDE_JOB_DIR` set) writes `panes/job-<id>.json`
instead, `<id>` being its job folder's name, which dominusd and the hub call its
`jobId`. Each change rewrites it whole. A tmux session deletes its file when it
exits, if the file is its own; a session with no tabs leaves another session's
tabs in it as they are (a `claude -p` run from an agent's shell shares its
pane), and `/clear` empties it for whichever session goes on there. A job keeps
its file while the job folder is there, and a job session starting deletes the
files of jobs whose folder is gone. Outside both, nothing is written.

```json
{
  "session": "6f1c2e…",
  "diagrams": [
    { "id": "1729800000000-ab12", "title": "Diagram pane flow", "file": "/home/you/.cache/claude-diagram-pane/1729800000000-ab12.png", "width": 1200, "height": 2000 }
  ],
  "current": 0,
  "closes": 1
}
```

- `session`: the id of the session that wrote it.
- `diagrams`: the tabs in order. `file` is the PNG's absolute path; `width` and `height` are its size in pixels.
- `current`: the index of the tab Claude last drew or showed.
- `closes`: 1 when the mod takes close requests (below); a file without it is an older mod's.

dv closes a tab by leaving a request beside the file: an empty file named
for the diagram's `id` (URL-encoded, dots too) in `<socket>-<pane>.closed/`.
It never writes the pane file, which the mod writes too, so neither can undo
the other. The mod can't watch either, so before each change it takes the
requests: it drops those tabs, writes the pane file again, then deletes the
requests it took. Until then dv and dominusd leave those tabs out. A file
written before the tab server started (an earlier server's, its pane number
reused) is an ended session's, and dv shows none of it.

An older dv wrote the file back without the tab; the mod still keeps only the
tabs the file lists, when `session` is its own.

Changing these fields breaks dv; change `ghostty/viewer/diagrams/state.ts` and
`diagram.ts` with them. `tests/contract/diagram-panes.test.mjs` checks that
both sides use the same folder and file names.

## Rendering

mermaid-cli (from npm) draws each diagram with the system's Google Chrome
(`hooks/chrome.ts`). A PNG over 2048 pixels a side, or 2 MiB, is shrunk with
ImageMagick, `magick` or else `convert`, which `install.sh` installs with the
Side panel. Without either it stays as drawn, and the log says so.

## Logs

The mod logs as the rest of the hub does (`docs/logging.md` in dominus): one
line per event, appended to `diagram-pane.log` in
`$XDG_STATE_HOME/agent-hub/logs` (or `$AGENT_HUB_LOG_DIR`). The pane's log view
(`d`) shows the last 300 lines, debug ones included.

## Tests

```sh
claude plugin test .
```
