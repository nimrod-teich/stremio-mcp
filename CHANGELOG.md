# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0]

### Added

- `stremio_search`: find movies and series by name in the Cinemeta catalog.
- `stremio_streams`: list a title's torrent streams from every configured
  addon, ranked by the peer count each addon reports.
- `stremio_download`: download a title by name, IMDb id or info hash through
  Stremio's streaming server, in a detached worker that outlives the session.
- `stremio_downloads` and `stremio_cancel_download`: follow and stop downloads.
- `stremio_status`: check the streaming server, the addons and the download
  folder.
- `stremio_open`: open a title's page in the Stremio desktop app.
- Resumable `.part` files, retry after a dropped connection, a free-space
  check and a stall timeout.
- Addon sources from `STREMIO_ADDONS` (manifest URLs) or `STREMIO_AUTH_KEY`
  (the account's installed addons).

[Unreleased]: https://github.com/nimrod-teich/stremio-mcp/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/nimrod-teich/stremio-mcp/releases/tag/v0.1.0
