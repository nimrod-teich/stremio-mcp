# AGENTS.md

Guidance for a coding agent working in this repository.

## What this is

An MCP server (TypeScript, stdio) for the Stremio desktop app. Read
[README.md](README.md) for what it does and
[docs/architecture.md](docs/architecture.md) for how.

## Before you finish a change

```bash
npm run check    # lint, type check, tests, build: all must pass
```

Run `npm run smoke` as well when you change `src/streaming-server.ts`,
`src/downloads/` or `src/main.ts`. It needs the Stremio desktop app running.

## Rules

- No URL, token or account key in a tool result, an error message or a log.
  Addon URLs carry tokens in their path. `tests/tools.test.ts` holds the check.
- Never guess for the user. An ambiguous title or a missing peer count is a
  question, not a default.
- Write files only inside the download folder, under a sanitized base name.
- Send the streaming server only what the Stremio clients send. Never call
  `/remove` or `/removeAll`: the user may be watching that torrent.
- Tests use the fakes in `tests/helpers/fakes.ts`. No outside network.
- Fixtures are synthetic or openly licensed (Sintel). No real addon URLs.
- Each fix ships a test that fails when the fix alone is undone.
- Docs describe current behavior in the present tense.
- A dispatcher or state list has a mapping table beside it.

## Layout

`src/tools.ts` is the MCP surface. Everything it calls is plain functions that
take the config and an optional `fetch`, so a test can point them at a fake.
