# Run the app

How an agent starts, checks, drives and stops Dominus to test a change. Everything here runs on fake data in a throwaway home. Never drive the user's own Dominus, its socket or its windows: other agents and the user are working in it.

## Start

Once per checkout or worktree, run `npm run setup`, then `node build.mjs` in `desktop/`. Build again after every change to `desktop/`, and whenever you can't tell how old the build is.

| To test | Run |
|---|---|
| How a screen looks | `npm run look -- <view>`, with `--compare` for before and after. `npm run look` alone lists the views |
| What a screen does | A script of your own, as [Drive](#drive) says |
| An API route | A script of your own with `world()` from `tests/e2e/world.mjs` |

Each start makes its own home, data folder and socket, so several can run at once. `npm run look` builds the app itself.

## Check

`launch()` returns once the window shows it is connected, and throws with the app's errors when it doesn't start. `world().dominusd()` returns once the API answers. Neither needs a login.

Screenshots need Xvfb (`xvfb` and `x11-utils` on Ubuntu). Without it, or in a sandbox that blocks `/tmp`, the app runs headless and takes none. Run it outside the sandbox then.

## Drive

Keep your script in your run folder, not in the repo, and give it the checkout to test:

```js
import { join } from 'node:path'
const [root, out] = process.argv.slice(2)
const { launch } = await import(join(root, 'desktop/tests/harness.mjs'))
const t = await launch()
try {
  await t.nav('approvals')
  await t.page.screenshot({ path: join(out, 'approvals.png') })
  const api = await t.d.get('/v1/health')
  console.log(api.status, api.body)
} finally {
  await t.close()
}
```

Run it from `desktop/` with `tests/xvfb.sh node <script> <checkout> <run folder>`.

- To record a video, call `await t.page.screencast.start({ path: join(out, 'flow.webm'), size: { width: 1440, height: 900 } })` before the steps and `await t.page.screencast.stop()` after them. It needs Playwright's ffmpeg: `npx playwright install ffmpeg`. `t.page.screencast.showActions()` adds the cursor and a label for each click.
- `t.page` is a Playwright page, `t.nav('<screen>')` opens a screen by its name in the sidebar's `data-screen`, and `t.d` calls the API with `get`, `post` and `call`.
- For the API alone, use `const w = await world()`, then `const d = await w.dominusd()`, and `await w.close()` at the end.
- `gh`, `glab`, `claude` and Jira are fakes. `w.calls('forge-calls')` and `w.calls('claude-calls')` list what they were asked to do.
- To try the old version beside the new one, run the same script with a second worktree's folder. It needs the setup and the build too.

## Stop

`t.close()` and `w.close()` stop everything and delete the throwaway home, so call them in a `finally`. `npm run look` cleans up by itself.

## Features

`desktop/tests/features.mjs` maps every screen to what it does, its code, its routes and its tests. `npm run look` prints it.

## Gotchas

- The app's logs are inside the throwaway home and go with it. Read `t.w.root` before closing, or set `DESKTOP_TEST_LOG=1` to print the end of them.
- A blank or stale screen after an edit usually means the desktop app wasn't built again.
