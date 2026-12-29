<p align="center">
  <img src="assets/banner.svg" alt="stremio-mcp: ask your assistant, Stremio downloads it" width="100%">
</p>

<p align="center">
  <a href="https://github.com/nimrod-teich/stremio-mcp/actions/workflows/ci.yml"><img src="https://github.com/nimrod-teich/stremio-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8f7bff.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2024-35e0c2.svg" alt="Node 24 or later">
  <img src="https://img.shields.io/badge/MCP-2026--07--28-8f7bff.svg" alt="MCP specification 2026-07-28">
  <img src="https://img.shields.io/badge/TypeScript-7-3178c6.svg" alt="TypeScript 7">
</p>

<p align="center">
  <b>English</b> ·
  <a href="docs/i18n/README.he.md">עברית</a> ·
  <a href="docs/i18n/README.es.md">Español</a> ·
  <a href="docs/i18n/README.pt-BR.md">Português</a> ·
  <a href="docs/i18n/README.fr.md">Français</a> ·
  <a href="docs/i18n/README.de.md">Deutsch</a>
</p>

# stremio-mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server for the
[Stremio](https://www.stremio.com) desktop app. It lets an assistant such as
Claude find a title, rank its torrent streams by peers, and download the best
one to disk through Stremio's own streaming server.

> "Download His Girl Friday with the most peers."

The assistant resolves the name, asks your addons for every stream, picks the
one with the most reported peers, starts the download and reports progress
until the file is in your downloads folder.

> "Download Night of the Living Dead."

Stremio's catalog lists several films with exactly that name, so the assistant
asks which one you mean before anything starts.

## What it does

- **Picks by peers.** Every stream from every configured addon is ranked by the
  peer count the addon reports. No addon's list is cut short.
- **Downloads to a real file.** Bytes come from Stremio's local streaming
  server and land in a folder you choose, under the torrent's own file name.
- **Survives the chat.** A download runs in its own process. It continues after
  the assistant's session ends, and a later call reports where it stands.
- **Resumes.** A dropped connection is retried from the last byte. An
  interrupted download continues from its partial file when asked again.
- **Never guesses.** Two films with the same name, or streams with no peer
  counts, come back as a question instead of a silent choice.
- **Keeps secrets in.** Addon URLs carry configuration tokens. No URL, token or
  account key appears in a tool result or an error message.

## Requirements

- [Stremio](https://www.stremio.com/downloads) desktop (or
  [Stremio Service](https://github.com/Stremio/stremio-service)) running on the
  same machine. Its streaming server listens on `http://127.0.0.1:11470`.
- [Node.js](https://nodejs.org) 24 or later.
- At least one stream addon: either its manifest URL, or the key of a Stremio
  account that has addons installed.

## Quick start

```bash
git clone https://github.com/nimrod-teich/stremio-mcp.git
cd stremio-mcp
npm ci
npm run build
```

Then register the server with your MCP client.

**Claude Code**

```bash
claude mcp add stremio --scope user \
  -e STREMIO_ADDONS=https://your-addon.example/manifest.json \
  -- node /absolute/path/to/stremio-mcp/dist/main.js
```

**Claude Desktop, Cursor and other clients** (`mcpServers` in the client's
configuration file):

```json
{
  "mcpServers": {
    "stremio": {
      "command": "node",
      "args": ["/absolute/path/to/stremio-mcp/dist/main.js"],
      "env": {
        "STREMIO_ADDONS": "https://your-addon.example/manifest.json"
      }
    }
  }
}
```

**Configuration in a file.** Node can load the variables from a file, which
keeps an account key out of the client's configuration and your shell history:

```bash
claude mcp add stremio --scope user \
  -- node --env-file-if-exists=/absolute/path/to/stremio-mcp.env \
  /absolute/path/to/stremio-mcp/dist/main.js
```

[.env.example](.env.example) lists every variable.

Restart the client, then ask: _"Is Stremio set up?"_ The assistant calls
`stremio_status` and tells you what is missing.

## Configuration

Everything is read from environment variables. All are optional except a
stream source: set `STREMIO_ADDONS`, `STREMIO_AUTH_KEY`, or both.

| Variable                         | Default                     | What it sets                                                                 |
| -------------------------------- | --------------------------- | ---------------------------------------------------------------------------- |
| `STREMIO_ADDONS`                 | none                        | Addon manifest URLs, separated by commas or new lines. Needs no account.     |
| `STREMIO_AUTH_KEY`               | none                        | Your Stremio account key. The addons installed on the account are used.      |
| `STREMIO_SERVER_URL`             | `http://127.0.0.1:11470`    | Where Stremio's streaming server listens.                                    |
| `STREMIO_MCP_DOWNLOAD_DIR`       | `~/Downloads/Stremio`       | Where finished files are written.                                            |
| `STREMIO_MCP_STATE_DIR`          | the platform's state folder | Download job files and logs.                                                 |
| `STREMIO_MCP_STALL_TIMEOUT_MS`   | `600000`                    | A download with no new bytes for this long fails and keeps its partial file. |
| `STREMIO_MCP_REQUEST_TIMEOUT_MS` | `15000`                     | Timeout for catalog, addon and control requests.                             |

**Finding your account key.** Sign in at [web.stremio.com](https://web.stremio.com),
open the browser console and run:

```js
JSON.parse(localStorage.getItem("profile")).auth.key;
```

Treat the key like a password. Prefer `STREMIO_ADDONS` when you can: the server
then holds no account credential at all.

## Tools

| Tool                      | What it does                                                  | Changes anything?      |
| ------------------------- | ------------------------------------------------------------- | ---------------------- |
| `stremio_search`          | Finds movies or series by name, with IMDb id and year.        | No                     |
| `stremio_streams`         | Lists a title's torrent streams, most peers first.            | No                     |
| `stremio_download`        | Downloads a title: by name, by IMDb id, or one exact torrent. | Starts a download      |
| `stremio_downloads`       | Reports progress: state, percent, speed, time left, peers.    | No                     |
| `stremio_cancel_download` | Stops a download; can delete its partial file.                | Stops a download       |
| `stremio_status`          | Checks Stremio, the addons and the download folder.           | No                     |
| `stremio_open`            | Opens a title's page in the Stremio app.                      | Changes the app's page |

Every tool declares its input and output schema and its MCP behavior hints, so
a client can tell the read-only tools from the ones that act.

### How `stremio_download` answers

| Status               | Meaning                                                   | What the assistant does next                          |
| -------------------- | --------------------------------------------------------- | ----------------------------------------------------- |
| `started`            | The download is running.                                  | Follows it with `stremio_downloads`.                  |
| `already_running`    | This file is already downloading.                         | Follows the existing job.                             |
| `completed`          | The whole file is already in the folder.                  | Nothing.                                              |
| `needs_title_choice` | Several titles share the name.                            | Asks you, then calls again with `imdb_id` or `year`.  |
| `no_peer_counts`     | No addon reports a peer count.                            | Shows the streams, then calls again with `info_hash`. |
| `no_streams`         | No addon has a torrent stream, or none passes the filter. | Tells you.                                            |
| `failed`             | The download could not start; the reason is included.     | Tells you.                                            |

## What "most peers" means

The Stremio addon protocol has no field for a peer count. Addons that know one
write it into the stream's description. The server reads these forms:

| Form in the description                                    | Example        |
| ---------------------------------------------------------- | -------------- |
| A person, group or sprout symbol, then a number            | `👤 214`       |
| `Seeders`, `Seeds` or `Peers`, a `:` or `=`, then a number | `Seeders: 214` |
| A number, then `seeders`, `seeds` or `peers`               | `214 seeders`  |
| `S:` then a number, with an optional `L:`                  | `S: 214 L: 9`  |

The number is what the addon reports, not a measurement. A torrent that several
addons list keeps its highest count. Streams with no count sort last, and when
no stream has one, `stremio_download` starts nothing and returns the list.

## How it works

```mermaid
flowchart LR
  A["MCP client<br/>Claude, Cursor, ..."] -- stdio --> B["stremio-mcp"]
  B -- search --> C["Cinemeta catalog"]
  B -- streams --> D["Your stream addons"]
  B -- spawns --> W["Download worker"]
  W -- "create engine, read file bytes" --> S["Stremio streaming server<br/>127.0.0.1:11470"]
  S -- BitTorrent --> P(("Peers"))
  W -- writes --> F[("Download folder")]
```

1. The title is resolved in Cinemeta, Stremio's own catalog.
2. Each addon is asked for the title's streams, as the Stremio app asks.
3. The stream with the most reported peers is chosen.
4. A detached worker asks the streaming server to start the torrent, with the
   same request the Stremio clients send, and copies the file's bytes into a
   `.part` file. Stremio does all the BitTorrent work.
5. When every byte is there, the `.part` file is renamed to its final name.

The server speaks only to Stremio's documented surfaces: the streaming server's
HTTP API ([enginefs](https://github.com/Stremio/enginefs)), the
[addon protocol](https://github.com/Stremio/stremio-addon-sdk), the account API
for the addon list, and the `stremio:///` links
[stremio-core](https://github.com/Stremio/stremio-core) defines.

## Good to know

- **Stremio must be running.** The streaming server belongs to the desktop app.
- **Stremio's speed limits apply.** They are set in the app's settings.
- **Disk use.** Stremio keeps the pieces it downloads in its own cache as well.
  The project's live check downloads a 129 MB film; a file larger than the cache
  size set in the app is not covered by it.
- **A name that is taken.** A different file that already holds the name is
  left alone; the download takes the name with the torrent's short hash in it.
- **`stremio_open` is not exercised by the live checks in this repository**; its
  links and platform commands are unit-tested only.

## Security and privacy

- No telemetry. The server contacts the Cinemeta catalog, your addons, the
  Stremio account API (only when `STREMIO_AUTH_KEY` is set) and your local
  streaming server.
- File names come from torrent metadata and are reduced to a safe base name.
  Files are written only inside the download folder.
- Job files and logs are created readable by your user only.
- Report a vulnerability privately: see [SECURITY.md](SECURITY.md).

## Development

```bash
npm ci
npm run check      # lint, type check, tests, build
npm test           # tests only; they use local fakes and no network
npm run smoke      # drives the built server over stdio against your Stremio
```

`npm run smoke -- --download <info hash>` also downloads one torrent and waits
for it. The project's own live check uses [Sintel](https://durian.blender.org),
the Blender Foundation's open film.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/architecture.md](docs/architecture.md).

## Responsible use

This server downloads what your addons offer. You are responsible for what you
download and for having the right to download it where you live.

## Not affiliated

This is an independent project. It is not affiliated with, endorsed by or
supported by Stremio. "Stremio" is a trademark of its owner.

## License

[MIT](LICENSE)
