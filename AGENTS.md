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
| You changed a screen | the test file in `desktop/tests` that covers it, not the whole `desktop` suite |

To start the app, or drive it from a script, follow `docs/run-app.md`.

`npm run` lists every other command, and README › Development says what each does.

Pre-commit runs the check and every unit and hub test. CI runs everything. Don't wait on CI: open the PR and let its monitor report.

## Where things go

- `backend/` is layered: core < settings < agents < services < bin, daemon, mcp, release. Imports point down only.
- `desktop/src/main` is Electron, `desktop/src/renderer` is the app. The renderer talks to dominusd only through its API.
- `docs/api/openapi.yaml` is the API's contract. Change it in the same commit as the route.
- Every word a user reads is in `backend/core/text.json`, or in the component that shows it.
- Colors, text sizes and corners come from `theme/verdigris.json`. Shared parts are in `desktop/src/renderer/parts.tsx`.
- Tests use made-up names only, imported from `tests/fixtures/names.ts`: never a real repo, login, ticket key, team or environment.
- Use what's there before you write a helper: `backend/core/json.ts`, `lock.ts`, `log.ts` and `proc.ts`.

## Habits

- No code comments. A rule the code can't show goes in `docs/constraints.md`.
- Log through `backend/core/log.ts`: fixed words, then one JSON object. Never drop an error silently.
- Add or change the test that pins a behavior in the same commit as the behavior.
- Delete what your change leaves unused. The next agent copies what it finds.
- Each change adds a file to `changelog.d/`. See [Changelog](README.md#changelog).
- A mistake made twice becomes a lint rule in `scripts/ast-grep/rules` or a ratchet, not another line here.
