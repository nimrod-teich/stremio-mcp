# Architecture

## The pieces

| File                           | What it holds                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------- |
| `src/main.ts`                  | The entry point: the stdio server, the `worker` command, `--version`, `--help`. |
| `src/server.ts`                | The MCP server: its name, version and instructions.                             |
| `src/tools.ts`                 | The seven tools: schemas, behavior hints and handlers.                          |
| `src/config.ts`                | Configuration from environment variables.                                       |
| `src/cinemeta.ts`              | Title search and the rule that picks one title from a name.                     |
| `src/addons.ts`                | The addon list (URLs or the account) and stream lookups.                        |
| `src/streams.ts`               | Reading peers, size and quality from stream text; ranking.                      |
| `src/streaming-server.ts`      | The client for Stremio's streaming server.                                      |
| `src/downloads/store.ts`       | Download job files and cancel requests.                                         |
| `src/downloads/worker.ts`      | One download, from the create request to the rename.                            |
| `src/downloads/manager.ts`     | Starting a worker, cancelling, and the view a tool returns.                     |
| `src/open.ts`                  | `stremio:///` links and the platform command that opens one.                    |
| `src/http.ts`, `src/errors.ts` | JSON requests with timeouts; errors that are safe to show.                      |

## A download, step by step

```mermaid
sequenceDiagram
  participant C as MCP client
  participant S as stremio-mcp
  participant W as Worker process
  participant X as Stremio streaming server
  C->>S: stremio_download (query)
  S->>S: resolve title, rank streams
  S->>W: spawn detached, job id
  S-->>C: started, job_id
  W->>X: POST /{infoHash}/create (peer search sources)
  X-->>W: torrent name and files
  W->>X: GET /{infoHash}/{fileIdx} (Range from byte N)
  X-->>W: file bytes
  W->>W: append to the .part file, record progress
  C->>S: stremio_downloads (job_id)
  S-->>C: percent, speed, peers
  W->>W: rename the .part file to its final name
```

## Download jobs

A job is one JSON file in the state folder. The worker rewrites it once a
second; the tools only read it.

| State         | Meaning                                                         |
| ------------- | --------------------------------------------------------------- |
| `queued`      | The job file exists; its worker has not started yet.            |
| `connecting`  | The worker waits for the torrent's metadata.                    |
| `downloading` | Bytes are arriving in the `.part` file.                         |
| `completed`   | The file sits in the download folder under its name.            |
| `failed`      | The worker gave up; `error` says why; the `.part` file is kept. |
| `cancelled`   | A cancel request stopped it.                                    |
| `interrupted` | The worker is gone without finishing (reboot, kill).            |

`interrupted` is never written. It is what a reader reports for a job in one of
the first three states whose worker process no longer runs.

The partial file is named `<file name>.<first 8 characters of the info hash>.part`,
so a different torrent with the same file name never resumes it.

A cancel request is a small file beside the job file. The worker looks for it on
every tick, so cancelling works the same on every platform and needs no signal.

## Why a separate worker process

An MCP client starts a stdio server for a session and stops it when the session
ends. A film takes longer than that. The worker is the same program started
with `worker <job id>`, detached from the server, so the download continues and
a later session reads its job file.

## What the streaming server is asked

| Request                                  | When                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /settings`                          | Before a download starts, and in `stremio_status`.                                               |
| `GET /stats.json`                        | In `stremio_status`, to count running torrents.                                                  |
| `POST /<infoHash>/create`                | Once per download, with `peerSearch` sources: the torrent's DHT source and the addon's trackers. |
| `GET /<infoHash>/<fileIdx>/stats.json`   | Each tick, for the connected peer count.                                                         |
| `GET /<infoHash>/<fileIdx>` with `Range` | The file's bytes.                                                                                |

The server never calls `/remove` or `/removeAll`. Torrent engines are Stremio's
to manage; it closes an idle engine on its own.

## Choosing a title

A name is matched in Cinemeta after folding case, accents and punctuation.

| The catalog returns                   | Result                                     |
| ------------------------------------- | ------------------------------------------ |
| One title with exactly this name      | That title.                                |
| Several titles with exactly this name | A question, listing them with their years. |
| No exact name, and one result         | That result.                               |
| No exact name, and several results    | A question, listing them.                  |
| Nothing                               | A not-found error.                         |

A year narrows the results before the rule runs.

## Choosing a stream

Streams from every addon are merged into one entry per torrent file, keeping the
highest reported peer count. They are sorted by that count; streams without one
keep their addon order at the end. The quality and size filters run before the
ranking. When the top stream has no count, nothing is chosen.
