# Videos

Screenshots are the default. Record a video only when the answer to this is no:
could a reviewer tell that it works, or how it fails, from a before and an
after screenshot?

| Record | Keep to screenshots |
| --- | --- |
| Motion: an animation, a drag, scrolling, live updates | Layout, text, color, one screen or one state, a loading state included |
| A bug that shows only while something happens, such as a flicker or a jump | An error that stays on screen |
| Steps where what happens between them is the point, such as focus moving or an undo | A form, a wizard or any other flow whose screens each show their own result |

Many steps alone are no reason to record: take a screenshot of each. When in
doubt, take screenshots. A video goes with the screenshots, never in their place.

One video per flow, 30 seconds at most, and at most two in a proof.

## Record it

Playwright records any page it drives, with `page.screencast`. Log in before
you start: the labels `showActions` draws print the text typed into a field, and a
password would be in the video. Never record a page that shows a secret.

**A web app**, in the browser `frontend.md` names. Run this with
`browser_run_code_unsafe`, then walk the flow with the usual browser tools:

```js
async (page) => {
  await page.screencast.start({ path: '<run>/videos/NN-<flow>.webm', size: { width: 1280, height: 800 } })
  await page.screencast.showActions()
}
```

To end it, run `async (page) => { await page.screencast.stop() }` the same way.
The time you take between two tool calls is in the video too, so walk a flow of more than
a few steps in one script, with a `page.waitForTimeout(800)` after each step so
a person can follow it.

**An Electron app**, in the script that drives it: the same calls on the page
Playwright's `_electron` gives. The repo's `docs/run-app.md` names that page.

**Any other desktop app**: only when it runs on a virtual display of its own, such as Xvfb, which
ffmpeg records with `-f x11grab -i $DISPLAY`. Never record the user's own
screen. With no such display, take screenshots.

Recording needs Playwright's own ffmpeg, which is not the system's. When it says
"Executable doesn't exist", run `npx playwright install ffmpeg` in the repo and
try once more. When that fails, or `page.screencast` isn't there because the
repo's Playwright is too old, take screenshots and say so in the report.

## Make it ready to post

1. With ffmpeg installed, turn it into an MP4, which every browser plays and is
   smaller: `ffmpeg -i NN-<flow>.webm -c:v libx264 -pix_fmt yuv420p -movflags +faststart NN-<flow>.mp4`.
   Without ffmpeg you can't do step 2 either, so take screenshots instead.
2. Look at it before it goes in the report. You can't play it, so make a
   sheet with a frame for each second, 30 at most, and read that:
   `ffmpeg -i NN-<flow>.mp4 -vf "fps=1,scale=480:-1,tile=6x5" -frames:v 1 NN-<flow>-frames.png`.
   Record it again when it shows a secret, a blank page, a failure or the
   wrong thing.
3. Keep it under 10 MB on GitHub and 20 MB elsewhere. Too big means too long.

It goes in `images` with the screenshots, and in the text as
`![caption](NN-<flow>.mp4)`. Dominus turns that into a player on GitHub and GitLab, and
attaches it on Jira.
