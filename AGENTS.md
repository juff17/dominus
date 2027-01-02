# Working on Dominus

Rules a tool can check live in the checks, not here. When a check fails, its message names the fix.

## Commands

| When | Run |
|---|---|
| New checkout or worktree | `npm run setup` |
| Before you edit a file | `npm run constraints -- <files>`: the rules the code can't show by itself |
| After each change, about 2 s | `npm run check`: types, ratchets, knip, lint rules, links |
| After each change | `./test.sh changed`: the unit tests your changes reach |
| You changed an API route or its spec | `./test.sh api contract` |
| You changed an endpoint in a `backend/services/**/api.ts` | `npm run spec`, which writes its part of the spec |
| You changed a screen | the test file in `desktop/tests` that covers it, not the whole `desktop` suite |

To start the app, or drive it from a script, follow `docs/run-app.md`.

`npm run` lists every other command, and README › Development says what each does.

Pre-commit runs the check and every unit and hub test. CI runs everything. Don't wait on CI: open the PR and let its monitor report.

Never run load, soak or full mutation tests on the user's machine, such as `scripts/soak.sh`, `npm run mutation` on a whole area or a suite again and again, even when a ticket names the command. They belong to the nightly run. For a nightly failure, fix each issue, run the one test that shows the fix, and open the PR. Say there what you didn't run, and let the next nightly run check it.

## Where things go

- `backend/` is layered, lowest first: core, settings, clients (Jira, GitHub and GitLab), agents, server (routes and what a module is), services, then bin, daemon, mcp and release.
- `backend/services/` holds one module per feature: agents, approvals, automations, chat, logs, monitors, settings, tickets and workspace. Its `module.ts` hands over its routes, its jobs and the resources whose changes the app watches (`backend/server/module.ts`), and `backend/daemon/connect.ts` opens it with what it needs from the others, as functions. A new feature is a new module and a line there.
- A module uses another only through its `public.ts`, and never in a loop. The few events in `backend/server/module.ts` tell the others what happened. Everything else is a call.
- Work that repeats is a job in its module's `jobs`, which `backend/core/jobs.ts` runs. A new one goes in the list in `backend/daemon/timers.test.ts`.
- `desktop/src/main` is Electron, `desktop/src/renderer` is the app, and `docs/api/openapi.yaml` is the contract of the API between it and dominusd.
- An endpoint is described once, with Zod, in the `api.ts` beside its service, as `backend/services/workspace/todos/api.ts` does. Its checks, its spec, the app's types and the agents' tool inputs come from there. Most endpoints aren't moved yet: write a new one this way, and leave the rest until their module moves. `backend/daemon/apis.ts` lists every `api.ts`.
- Every word a user reads is in `backend/core/text.json`, or in the component that shows it.
- Colors, sizes and corners are in `theme/app.json`, buttons in `desktop/src/renderer/button.tsx`, icons in `icons.tsx`, other shared parts in `parts.tsx`, and styles in `styles/`. `docs/design.md` says how they fit together.
- Hooks to use in place of `useEffect` are in `desktop/src/renderer/effects.ts`.
- Tests use made-up names only, imported from `tests/fixtures/names.ts`: never a real repo, login, ticket key, team or environment.
- Use what's there before you write a helper: `backend/core/json.ts`, `lock.ts`, `log.ts`, `git.ts` and `proc.ts`.

## Habits

- Code carries no comments. A trap the code can't show, and no tool can check, goes in `docs/constraints.md`. A rule there that is wrong or in the way of a better change goes too: say why in the PR.
- Add or change the test that pins a behavior in the same commit as the behavior.
- Each change adds a file to `changelog.d/`. See [Changelog](README.md#changelog).
- See a new test fail with the behavior broken before you trust it. A loose match, a stand-in that accepts anything or an expected value worked out by the code under test passes with the bug in place.
- A pattern that looks for code or commands gets a test for each other way to write the same thing, and for the nearest thing it must leave alone.
- After an await, read shared state again before you use or write it, and drop a reply when a newer request has gone out.
- In a loop over items or listeners, one that fails or hangs doesn't stop the rest: give each a time limit, catch its error, log which one, and go on.
- A new action or event on state that random orders test (`tests/model`) joins them in the same commit.
- A mistake made twice becomes a lint rule in `scripts/ast-grep/rules` or a ratchet, not another line here.
