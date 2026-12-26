# The design canvas

The [Dominus design canvas](https://claude.ai/artifact/5Z3YhJdxjDvq1FJ23EQ1Wj) shows the desktop app exactly as it is: every screen, error, toast and component, one panel for each state. Nothing on it is drawn by hand. This folder runs the app's real renderer in headless Chromium against fake API replies, drives it into a state, turns the live page into a board, and compares the board with the app pixel by pixel.

After a UI change is merged, capture the pages it touched and put them on the canvas. Ideas that aren't built go on another canvas.

## Capture a page

Run these in `desktop/`, after `npm ci` here and in the repo's root. Setup also needs `tmux`.

```bash
node canvas/prepare.mjs               # builds the app, reads sample replies from a throwaway dominusd
node canvas/capture.mjs board         # one page, named as in canvas/pages.mjs
node canvas/capture.mjs board Hover   # only the boards whose id contains "Hover"
node canvas/assemble.mjs              # builds the whole canvas in canvas/out/upload/project
node canvas/check.mjs board           # compares the built boards with the app, for one page or all
```

Run `prepare.mjs` again after any change to the app. `assemble.mjs` needs every page captured once.

To compare boards with the app, the kit needs the canvas's own runtime, which isn't ours to keep in this repo. Ask Claude Code to read `artifact-type/dc-runtime.js` from the canvas and save it as `desktop/canvas/out/vendor/support.js`. Without it, capturing still works and each board says it wasn't compared.

## Publish

Ask Claude Code to update the canvas from `canvas/out/upload/project`:

- Read the live `project/canvas.json` first, in case someone changed the canvas since.
- Send the changed files, remove the boards that are gone, and send `canvas.json` last.
- A canvas holds 512 files and 40 pages. One call takes 256 files and about 16 MB.

## What's here

| File | What it does |
| --- | --- |
| `pages.mjs` | The pages, in the order the canvas lists them |
| `areas/<page>.mjs` | One page: its flows, and how to reach each state |
| `areas/*-data.mjs` | Fake data that several boards or pages share |
| `areas/*-make.mjs` | Scripts that make data or pages the app can't show, such as the installer's screens |
| `world.mjs` | The fake world every board starts from, with one reply for each endpoint |
| `gallery/` | The Foundations and Components pages, drawn with the app's own components and the values in `theme/verdigris.json`. `gallery.test.mjs` fails when a new color or shared part isn't on them |
| `stage.mjs`, `bridge.js` | Open the app with fake replies in place of Electron |
| `serialize.js` | Turns the page into static markup, and holds hover, focus, scroll and open dropdowns |
| `css.mjs` | Makes the one stylesheet all boards share from the app's own |
| `sheets.mjs`, `start.mjs` | Put a flow's other states on one sheet, and draw the first page |

## Add or change a board

```js
{
  id: 'Stop-Refused',
  title: 'Stop refused: toast',
  when: 'The monitor had already ended when you clicked Stop.',
  replies: { 'POST /v1/monitors/*/stop': ok({ isOk: false, message: 'That monitor has ended' }) },
  act: async t => {
    await t.button('Stop monitor').first().click()
  },
}
```

| Field | Use |
| --- | --- |
| `id`, `title`, `when` | The board's name on its page, what it shows, and what brings it about |
| `world(w)` | Changes the fake world: `w.snapshot`, `w.replies`, `w.setting(key, value)`, `w.pty`, `w.logs`, `w.app`, `w.win`, `w.storage` |
| `replies` | Answers for this board, as `METHOD /path`. `*` stands for one part of the path. Use `ok(body)`, `fail(status, message)`, `PENDING`, or a function |
| `act(t)` | Steps to reach the state: `t.page` (Playwright), `t.button(name)`, `t.snapshot()`, `t.connection(false)`, `t.reply(key, value)`, `t.fire(event, …)` |
| `hash`, `size`, `isShut` | Where the app opens, the window's size (1440×900 unless you say), and a folded sidebar |
| `clip`, `crop` | Show one element, or a part of the window. Leave both out for the whole window |
| `hover` | Keep the pointer where `act` left it |

Keep to these rules:

- One state for each board. No tours, and no controls that work.
- The state must be one the app can reach. Take messages from the backend, word for word.
- When a label in the app changes, change the steps, the captions and the messages that name it. A caption nobody updated still passes the check.
- Order a flow the way a person meets it: the normal state, the steps, then what goes wrong.
- Cover everything: empty, loading, busy, every error, every toast, open menus and dialogs, hover, and narrow windows.
- Use the made-up people and repos in `world.mjs`. Never use real names, paths or tokens.
- A board passes when `capture.mjs` says `ok`. `CHECK` means it differs from the app, an API call had no reply, or the page logged an error.
- A change to the window rules in the app's stylesheets may need a line in `css.mjs`, which says so when it does.
