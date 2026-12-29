# Contributing

Thank you for helping. Issues and pull requests are welcome.

## Setup

```bash
git clone https://github.com/nimrod-teich/stremio-mcp.git
cd stremio-mcp
npm ci
npm run check
```

Node.js 24 or later is required.

## The checks

`npm run check` runs everything CI runs:

| Command             | What it checks                                                            |
| ------------------- | ------------------------------------------------------------------------- |
| `npm run lint`      | Formatting and lint rules (Biome). `npm run format` fixes what it can.    |
| `npm run typecheck` | Types, in strict mode.                                                    |
| `npm test`          | The test suite. It uses fake servers on localhost and no outside network. |
| `npm run build`     | The compiled output in `dist/`.                                           |

`npm run smoke` drives the built server over stdio against a running Stremio.
Run it when you change how the server talks to Stremio.

## What a change needs

- **A test.** Each fix has a case that fails when the fix alone is undone.
- **No real network in tests.** Add to the fakes in `tests/helpers/fakes.ts`.
- **Synthetic fixtures.** Test data and examples use made-up names or openly
  licensed films such as Sintel. No real addon URLs, tokens or account keys.
- **Docs in the same change.** The README and `docs/` describe what the server
  does now, in the present tense.
- **A changelog line** under `Unreleased` in `CHANGELOG.md`.

## Rules the code keeps

- No URL, token or account key in a tool result, an error message or a log.
- Nothing is guessed for the user: an ambiguous title or a missing peer count
  is returned as a question.
- Files are written only inside the download folder.
- The streaming server gets the requests the Stremio clients send, nothing
  that would disturb what the user is watching.

## Commits and pull requests

Use [Conventional Commits](https://www.conventionalcommits.org) for titles:
`feat(download): ...`, `fix(streams): ...`, `docs: ...`. Say what changed and
how you verified it.

## Translations

The README is translated in `docs/i18n/`. The English README is the source.
When you change it, update the translations you can and say in the pull request
which ones still need it.
