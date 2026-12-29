# Architecture

## The pieces

| File                           | What it holds                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------- |
| `src/main.ts`                  | The entry point: the stdio server, the `worker` command, `--version`, `--help`. |
| `src/server.ts`                | The MCP server: its name, version and instructions.                             |
| `src/tools.ts`                 | The search, stream, download, status and open tools: schemas, hints, handlers.  |
| `src/library-tools.ts`         | The library tools: schemas, hints, handlers.                                    |
| `src/library.ts`               | The account's library rows and the rules that read a status from one.           |
| `src/watched.ts`               | Stremio's watched field: which episodes of a title are marked watched.          |
| `src/results.ts`               | The shape of a tool answer; links stripped from third-party text.               |
| `src/config.ts`                | Configuration from environment variables.                                       |
| `src/cinemeta.ts`              | Title search, the rule that picks one title from a name, episode lists, feeds.  |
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

## The library tools

All of them read; none writes to the account.

| Tool                        | Reads from the account API         | Reads from Cinemeta                            |
| --------------------------- | ---------------------------------- | ---------------------------------------------- |
| `stremio_library`           | every library row                  | nothing                                        |
| `stremio_continue_watching` | every library row                  | nothing                                        |
| `stremio_series_progress`   | every library row                  | the series' whole episode list                 |
| `stremio_new_episodes`      | every library row                  | the newest-episodes feed, 100 series a request |
| `stremio_upcoming_episodes` | every library row                  | the calendar feed, 100 series a request        |
| `stremio_watch_stats`       | every library row                  | nothing                                        |
| `stremio_discover`          | every library row, if a key is set | one catalog page                               |

The account API is asked once a call: `POST /api/datastoreGet` with the
collection `libraryItem` and `all: true`, the request the Stremio clients send.

### A library row

Stremio keeps one row a title. The fields the tools read:

| Field                      | Meaning                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `removed`, `temp`          | Both false: the title is in the library. Both true: it was only played.                           |
| `state.timeOffset`         | Where playback stopped, in ms. `1` means the next episode is queued.                              |
| `state.duration`           | Length of the video named by `state.video_id`, in ms.                                             |
| `state.overallTimeWatched` | Playback time across the whole title, in ms.                                                      |
| `state.timesWatched`       | Finished plays: of the movie, or of episodes.                                                     |
| `state.lastWatched`        | The latest playback, mark-as-watched or dismissed notification; also set when the row is created. |
| `_ctime`                   | When the row was created: the title was added, or first played.                                   |
| `behaviorHints.isLive`     | A live channel, as is any row of type `tv`.                                                       |
| `state.video_id`           | The video last played or queued.                                                                  |
| `state.watched`            | The watched field: which episodes are marked watched.                                             |
| `state.noNotif`            | New-episode notifications are off for the title.                                                  |

A row without an id, a type or a change time is skipped, as Stremio skips it.

Stremio stamps `state.lastWatched` when it creates a row, so a title that was
added and never played carries its creation time there. The tools report a
last-watched time only for a row with playback recorded. `stremio_new_episodes`
reads the stored value, as Stremio's notifications do: a never-played series
counts episodes from the time it was added.

### From a row to a status

| Status        | Rule, first match wins                             |
| ------------- | -------------------------------------------------- |
| `in_progress` | `timeOffset` is above 0                            |
| `watched`     | `timesWatched` is above 0, or an episode is marked |
| `stopped`     | `overallTimeWatched` is above 0                    |
| `not_started` | none of the above                                  |

### The watched field

`{anchor video id}:{anchor length}:{base64 of zlib-packed bits}`. Bit N is
episode N of the title's episode list, lowest bit of a byte first. The list is
numbered by season with specials first, then episode, then release time, which
is not the order episodes are shown in. The anchor names one episode and the
position it had when the field was written; when the catalog's list has
changed since, the bits are shifted by the difference. A field whose anchor is
not in the list cannot be placed: the tools then report the counts as unknown.

`tests/watched.test.ts` holds strings and their flags as printed by the
`stremio-watched-bitfield` crate of stremio-core, for unchanged, extended and
shortened lists.

### Which episodes are new

| Tool                        | Series asked about                                | Episodes kept                                  |
| --------------------------- | ------------------------------------------------- | ---------------------------------------------- |
| `stremio_new_episodes`      | type `series`, in the library, IMDb id, not muted | released after `lastWatched` and not after now |
| `stremio_upcoming_episodes` | type `series`, in the library, IMDb id            | released after now, within the days asked      |

Both ask about the 300 most recently changed series at most and report how many
series they left out, by reason. Neither follows a live channel.

### Catalog pages

Cinemeta answers a catalog 50 entries a page, and a page can leave entries out.
A skip that is not a multiple of 50 shifts its answer by the entries left out,
so `stremio_discover` asks for the whole page a skip falls in and cuts inside
it. Its `next_skip` continues the list without a repeat.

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
