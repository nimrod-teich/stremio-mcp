# Security policy

## Reporting a vulnerability

Report it privately through GitHub:
**Security → Report a vulnerability** on
[this repository](https://github.com/nimrod-teich/stremio-mcp/security/advisories/new).
Do not open a public issue for it.

Include what you found, how to reproduce it, and the version or commit.

## Supported versions

The latest release receives security fixes.

## What the server protects

| Asset                                     | How it is protected                                                                                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Your Stremio account key                  | Read from the environment only. Never logged, returned by a tool or written to disk.                                                                              |
| Your Stremio account                      | The library tools send read requests only. No tool adds, removes or marks a title.                                                                                |
| Your library                              | Returned to the MCP client that asked, and to no one else. The ids of its series go to the Cinemeta catalog to ask for episodes, as the Stremio app sends them.   |
| Addon URLs and their configuration tokens | Used for requests only. Tool results and error messages name an addon by its manifest name, and a host at most.                                                   |
| Your file system                          | A downloaded file's name is reduced to a safe base name and written only inside the download folder. Job ids are validated before they reach a path.              |
| Tracker URLs                              | A stream's tracker list can hold a private tracker's passkey. It is kept in the download's job file, readable by your user only, and is never returned by a tool. |
| The streaming server                      | The server sends the same requests the Stremio clients send, and never removes a torrent engine.                                                                  |

## What is out of scope

- The content your addons offer and what you choose to download.
- The security of Stremio itself, of the addons you configure, and of the MCP
  client that runs this server.
