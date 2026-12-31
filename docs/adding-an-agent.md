# Adding a coding agent

Dominus runs coding agents through a shared path: one job record in `state/jobs`, one hidden tmux server (`dominus-jobs`), and a small adapter per agent in `backend/agents/coders/`.

## What an adapter implements

Create `backend/agents/coders/<id>.ts` implementing `HookedCoder` from [coder.ts](../backend/agents/coders/coder.ts):

- `id` and `program` — unique identifier and binary name.
- `isHeadless(argv)` — returns `true` for one-shot or non-interactive runs.
- `transcriptOf(sessionId)` — absolute path to the agent's transcript file.
- `entriesOf(line)` — translates one transcript line into the JSONL shape Dominus reads.
- `sessionOf(event)` — maps hook events to `{ sessionId, cwd, status }`.
- `toolOf(event)` and `refusal(reason)` — maps tool-call hooks into `plugins/shared/tool-guard.ts`.

For launching on the shared host, also provide:

- Launch flag mapping (model, effort, mode, resume, initial prompt).
- Refusal helper for capabilities the agent cannot enforce yet (for example, read-only starts).
- Permission prompt detector for answering prompts on screen.

## Where to register it

1. Add the ID to `CoderId` in `backend/agents/coders/coder.ts`.
2. Register the adapter in `backend/agents/coders/hooked.ts`.
3. Add a script branch in `writeJobScript` inside `backend/agents/coders/jobs.ts`.
4. Add the choice to `general.coder` in `backend/settings/catalog.ts` and to `NewAgent` in `backend/services/agents/api.ts`, then run `npm run spec`.
5. Add unit tests alongside the adapter (`<id>.test.ts`).
