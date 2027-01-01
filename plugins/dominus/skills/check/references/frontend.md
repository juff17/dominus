# Frontend testing

Walk the ticket's flow in the running app, then check what a UI QA tester
would for what the change touched. Take screenshots as you go. Only a clean
run's screenshots are posted, except a failed test's own with `--proof`
(`evidence.md`).

## The browser

Use Playwright: `mcp__plugin_playwright_playwright__*`, from the plugin
`playwright@claude-plugins-official`. Find its tools with ToolSearch, and
call them as installed. If they aren't there, ask with AskUserQuestion:
"Playwright isn't connected. Install the playwright plugin (the dominus
install script adds it), then start a new session." Options: "I've
installed it", "Stop".

## Workflow

1. Walk the ticket's flow end to end. Screenshot each step, and each
   component the change adds or touches, to `screens/NN-<step>.png` in the
   run folder. Shoot the component or the viewport, not a full page every
   time.
   For a case the plan marks for both versions, shoot the same step on each,
   at the same window size.
   Record a short video too only when a before and an after screenshot can't
   show that it works: motion, or a bug that shows only while something
   happens (`video.md`).
2. Run the checks from `ui-qa-checklist.md` that fit what the change
   touched.
3. If the ticket links a Figma frame and the Figma MCP is connected, compare
   each changed screen with its frame for layout, spacing, type, color and
   states. If the MCP isn't connected, say so in the report and go on.
4. After each step, read the console, the failed network requests and the
   backend's logs (`logs.md`). An error there is a failure too. Decide each
   failure with `design-escalation.md`.
5. After any fix, walk the flow again, so the screenshots show the fixed
   app.
6. From the clean run, pick the screenshots that show the flow working, in
   order, each with a caption, for `evidence.md`. Leave out every screenshot
   of a deferred case.

Use real interactions: click, type, resize. Don't set state with `evaluate`,
except to throttle the network or resize. Never post a screenshot of a
failing or broken screen, except a failed test's own with `--proof`.
