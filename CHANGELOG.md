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
- `stremio_library`: the account's titles with status, progress, current
  episode, times and time watched, filtered by status, type, name and dates.
- `stremio_continue_watching`: the titles with a point to resume from, by the
  rule of the app's Continue Watching row.
- `stremio_series_progress`: one series episode by episode, read from the
  account's watched flags: watched and left per season, the episode being
  resumed, the next unwatched episode and the next release.
- `stremio_new_episodes` and `stremio_upcoming_episodes`: episodes released
  since each library series was last watched, and the release calendar.
- `stremio_watch_stats`: totals by type and status, time watched, top titles.
- `stremio_discover`: browse the Cinemeta catalog, with the account's titles
  marked.
- Resumable `.part` files, retry after a dropped connection, a free-space
  check and a stall timeout.
- Addon sources from `STREMIO_ADDONS` (manifest URLs) or `STREMIO_AUTH_KEY`
  (the account's installed addons). The library tools read the account with
  `STREMIO_AUTH_KEY` and change nothing in it.

[Unreleased]: https://github.com/nimrod-teich/stremio-mcp/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/nimrod-teich/stremio-mcp/releases/tag/v0.1.0
