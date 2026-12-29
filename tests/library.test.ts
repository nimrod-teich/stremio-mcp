import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { JobStore } from "../src/downloads/store.js";
import { buildServer } from "../src/server.js";
import { type FakeWeb, type FakeWebOptions, fakeWeb, sandbox } from "./helpers/fakes.js";

/** The clock every test runs at. */
const NOW = Date.parse("2026-06-05T12:00:00Z");

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

interface RowOptions {
  type?: string;
  removed?: boolean;
  temp?: boolean;
  added?: string;
  modified?: string;
  state?: Record<string, unknown>;
}

/** A library row in the shape the account API returns: empty strings where a value is absent. */
function row(id: string, name: string, options: RowOptions = {}) {
  return {
    _id: id,
    name,
    type: options.type ?? "movie",
    poster: "",
    removed: options.removed ?? false,
    temp: options.temp ?? false,
    _ctime: options.added ?? "2026-01-01T00:00:00.000Z",
    _mtime: options.modified ?? "2026-01-01T00:00:00.000Z",
    state: {
      lastWatched: "",
      timeWatched: 0,
      timeOffset: 0,
      overallTimeWatched: 0,
      timesWatched: 0,
      flaggedWatched: 0,
      duration: 0,
      video_id: "",
      watched: "",
      noNotif: false,
      ...options.state,
    },
    behaviorHints: { defaultVideoId: null },
  };
}

const weekly = (first: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(first) + index * 7 * 24 * 60 * 60 * 1000).toISOString(),
  );

function videos(id: string, season: number, releases: string[]) {
  return releases.map((released, index) => ({
    id: `${id}:${season}:${index + 1}`,
    season,
    episode: index + 1,
    name: `S${season} E${index + 1}`,
    released,
  }));
}

const SERIES: NonNullable<FakeWebOptions["series"]> = {
  // Specials come first in the catalog's answer; the viewing order puts them last.
  tt9000001: {
    name: "Harbor Lights",
    status: "Continuing",
    videos: [
      ...videos("tt9000001", 0, ["2026-03-01T00:00:00.000Z", "2026-03-08T00:00:00.000Z"]),
      ...videos("tt9000001", 1, weekly("2026-04-06T00:00:00.000Z", 10)),
    ],
  },
  tt9000002: {
    name: "Paper Lanterns",
    status: "Continuing",
    videos: [
      ...videos("tt9000002", 2, [
        "2026-05-18T00:00:00.000Z",
        "2026-05-25T00:00:00.000Z",
        "2026-06-01T00:00:00.000Z",
        "2026-06-10T00:00:00.000Z",
      ]),
      ...videos("tt9000002", 0, ["2025-12-01T00:00:00.000Z", "2025-12-08T00:00:00.000Z"]),
      ...videos("tt9000002", 1, weekly("2026-01-05T00:00:00.000Z", 6)),
    ],
  },
  tt9000003: {
    name: "Cold Meridian",
    status: "Ended",
    videos: videos("tt9000003", 1, weekly("2026-05-01T00:00:00.000Z", 3)),
  },
  tt9000004: {
    name: "Winter Atlas",
    videos: videos("tt9000004", 1, weekly("2026-01-01T00:00:00.000Z", 2)),
  },
};

const LIBRARY = [
  row("tt9100001", "Quiet Orbit", {
    added: "2026-05-01T00:00:00.000Z",
    state: {
      lastWatched: "2026-05-30T20:00:00.000Z",
      timesWatched: 1,
      flaggedWatched: 1,
      duration: 5_400_000,
      overallTimeWatched: 5_000_000,
      video_id: "tt9100001",
    },
  }),
  row("tt9100002", "Salt Road", {
    added: "2026-06-02T00:00:00.000Z",
    modified: "2026-06-04T21:00:00.000Z",
    state: {
      lastWatched: "2026-06-04T21:00:00.000Z",
      timeOffset: 1_800_000,
      duration: 7_200_000,
      overallTimeWatched: 1_800_000,
      video_id: "tt9100002",
    },
  }),
  // Added and never played: Stremio stamps lastWatched when it creates the row.
  row("tt9100003", "Glass Harbor", {
    added: "2026-06-03T00:00:00.000Z",
    state: { lastWatched: "2026-06-03T00:00:00.000Z" },
  }),
  row("tt9100004", "Night Ferry", {
    removed: true,
    temp: true,
    state: {
      lastWatched: "2026-03-02T20:00:00.000Z",
      timesWatched: 1,
      overallTimeWatched: 6_000_000,
    },
  }),
  row("tt9100005", "Low Tide", {
    state: { lastWatched: "2026-01-05T20:00:00.000Z", overallTimeWatched: 600_000 },
  }),
  row("tt9100006", "Dust Line", { removed: true }),
  row("tt9000001", "Harbor Lights", {
    type: "series",
    modified: "2026-05-20T19:00:00.000Z",
    state: {
      lastWatched: "2026-05-20T19:00:00.000Z",
      timeOffset: 600_000,
      duration: 2_400_000,
      overallTimeWatched: 12_000_000,
      timesWatched: 5,
      video_id: "tt9000001:1:5",
      // Episodes 1 to 4 and 7 of season 1, written before the specials existed.
      watched: "tt9000001:1:7:7:eJzzZwAAAKAAUA==",
    },
  }),
  row("tt9000002", "Paper Lanterns", {
    type: "series",
    modified: "2026-06-02T20:00:00.000Z",
    state: {
      lastWatched: "2026-06-02T20:00:00.000Z",
      overallTimeWatched: 20_000_000,
      timesWatched: 9,
      video_id: "tt9000002:2:3",
      // The first special, all of season 1 and episodes 1 to 3 of season 2.
      watched: "tt9000002:2:3:11:eJz7yw4AAgMBBQ==",
    },
  }),
  row("tt9000003", "Cold Meridian", {
    type: "series",
    modified: "2026-06-03T08:00:00.000Z",
    state: {
      lastWatched: "2026-04-01T20:00:00.000Z",
      timeOffset: 1,
      duration: 2_000_000,
      overallTimeWatched: 3_000_000,
      timesWatched: 5,
      video_id: "tt9000003:1:2",
      // Five episodes watched, anchored on an episode the catalog no longer lists.
      watched: "tt9000003:9:9:3:eJzzZwAAAKAAUA==",
      noNotif: true,
    },
  }),
  row("kitsu:777", "Tide Pool", {
    type: "series",
    state: { lastWatched: "2026-02-02T00:00:00.000Z" },
  }),
  row("tt9000004", "Winter Atlas", { type: "series" }),
  row("tt9000005", "Harbor Lights: Aftermath", {
    type: "series",
    removed: true,
    temp: true,
    state: {
      lastWatched: "2025-11-11T20:00:00.000Z",
      timesWatched: 1,
      overallTimeWatched: 2_000_000,
    },
  }),
  // Rows the app itself skips.
  row("", "No Id"),
  { ...row("tt9100009", "No Change Time"), _mtime: "" },
  { _id: "", removed: false, temp: false, _ctime: "", _mtime: "", state: {}, name: "", type: "" },
  null,
];

const PAGES: NonNullable<FakeWebOptions["pages"]> = {
  "movie/top": [
    {
      id: "tt9100001",
      name: "Quiet Orbit",
      releaseInfo: "2024",
      imdbRating: "7.4",
      genres: ["Drama"],
    },
    { id: "tt9100003", name: "Glass Harbor", releaseInfo: "2025", imdbRating: "" },
    { id: "tmdb:5", name: "No IMDb Id" },
    {
      id: "tt9200001",
      name: "Open Water",
      releaseInfo: "2026",
      imdbRating: "8.1",
      genres: ["Thriller", "Mystery"],
      description: "A crossing goes wrong. More at https://example.test/promo?token=abc123",
    },
    { id: "tt9200002", name: "Second Wind", releaseInfo: "2026" },
  ],
  "movie/top/genre=Comedy": [{ id: "tt9200003", name: "Small Talk", releaseInfo: "2023" }],
  "movie/top/skip=50": [{ id: "tt9200004", name: "Page Two", releaseInfo: "2022" }],
  "series/year/genre=2026": [{ id: "tt9000004", name: "Winter Atlas", releaseInfo: "2026–" }],
  "series/year/genre=2019": [{ id: "tt9200005", name: "Old Year", releaseInfo: "2019–2021" }],
};

interface CallResult {
  isError: boolean;
  text: string;
  data: Record<string, unknown>;
}

interface Harness {
  client: Client;
  web: FakeWeb;
  call: (name: string, args?: Record<string, unknown>) => Promise<CallResult>;
}

async function harness(
  options: FakeWebOptions = {},
  key: string | null = "good-key",
): Promise<Harness> {
  const web = await fakeWeb({ library: LIBRARY, series: SERIES, pages: PAGES, ...options });
  const box = await sandbox({
    STREMIO_SERVER_URL: "http://127.0.0.1:9",
    STREMIO_CINEMETA_URL: web.url,
    STREMIO_API_URL: web.url,
    ...(key === null ? {} : { STREMIO_AUTH_KEY: key }),
  });
  const server = buildServer({
    config: box.config,
    store: new JobStore(box.config.stateDir),
    openLink: async () => undefined,
    now: () => NOW,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  cleanups.push(
    () => client.close(),
    () => server.close(),
    web.close,
    box.cleanup,
  );
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<CallResult> => {
    const result = await client.callTool({ name, arguments: args });
    const first = result.content[0];
    return {
      isError: result.isError === true,
      text: first?.type === "text" ? first.text : "",
      data: (result.structuredContent ?? {}) as Record<string, unknown>,
    };
  };
  return { client, web, call };
}

type Title = Record<string, unknown> & { name: string };
const names = (data: Record<string, unknown>, key = "titles") =>
  (data[key] as Title[]).map((title) => title.name);
const titled = (data: Record<string, unknown>, name: string) => {
  const found = (data.titles as Title[]).find((title) => title.name === name);
  if (!found) throw new Error(`${name} is not in the answer`);
  return found;
};

describe("stremio_library", () => {
  it("lists what the library keeps, last watched first, never-watched titles last", async () => {
    const { call, web } = await harness();
    const { data } = await call("stremio_library");

    expect(names(data)).toEqual([
      "Salt Road",
      "Paper Lanterns",
      "Quiet Orbit",
      "Harbor Lights",
      "Cold Meridian",
      "Low Tide",
      "Glass Harbor",
      "Tide Pool",
      "Winter Atlas",
    ]);
    expect(data).toMatchObject({
      total: 9,
      offset: 0,
      account: { in_library: 9, watched_outside_library: 2 },
    });
    expect(web.libraryBodies).toEqual([{ collection: "libraryItem", ids: [], all: true }]);
  });

  it("gives each title its status and progress", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_library", { scope: "all", limit: 100 });

    expect(titled(data, "Salt Road")).toMatchObject({
      id: "tt9100002",
      type: "movie",
      in_library: true,
      status: "in_progress",
      progress_percent: 25,
      position_seconds: 1800,
      duration_seconds: 7200,
      current_episode: null,
      next_episode_queued: false,
      episodes_watched: null,
      time_watched_seconds: 1800,
      last_watched: "2026-06-04T21:00:00.000Z",
      added: "2026-06-02T00:00:00.000Z",
    });
    expect(titled(data, "Quiet Orbit")).toMatchObject({
      status: "watched",
      times_watched: 1,
      progress_percent: null,
      position_seconds: null,
    });
    expect(titled(data, "Low Tide")).toMatchObject({ status: "stopped", times_watched: 0 });
    // The row carries the time it was created; that is not a time it was watched.
    expect(titled(data, "Glass Harbor")).toMatchObject({
      status: "not_started",
      last_watched: null,
      added: "2026-06-03T00:00:00.000Z",
    });
    expect(titled(data, "Night Ferry")).toMatchObject({ status: "watched", in_library: false });
    expect(titled(data, "Harbor Lights")).toMatchObject({
      type: "series",
      status: "in_progress",
      progress_percent: 25,
      current_episode: { season: 1, episode: 5 },
      episodes_watched: 5,
      times_watched: 5,
    });
    expect(titled(data, "Paper Lanterns")).toMatchObject({
      status: "watched",
      current_episode: { season: 2, episode: 3 },
      episodes_watched: 10,
    });
    expect(data.total).toBe(12);
  });

  it("shows a queued next episode as queued, not as one millisecond of progress", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_library", { query: "cold" });

    expect(titled(data, "Cold Meridian")).toMatchObject({
      status: "in_progress",
      next_episode_queued: true,
      current_episode: { season: 1, episode: 2 },
      progress_percent: null,
      position_seconds: null,
      duration_seconds: null,
    });
  });

  it("answers what was watched, in the library or not", async () => {
    const { call } = await harness();
    const history = await call("stremio_library", { scope: "history" });
    expect(names(history.data)).toEqual([
      "Salt Road",
      "Paper Lanterns",
      "Quiet Orbit",
      "Harbor Lights",
      "Cold Meridian",
      "Night Ferry",
      "Low Tide",
      "Harbor Lights: Aftermath",
    ]);

    const june = await call("stremio_library", {
      scope: "history",
      watched_after: "2026-06-01",
    });
    expect(names(june.data)).toEqual(["Salt Road", "Paper Lanterns"]);

    const lastYear = await call("stremio_library", {
      scope: "history",
      watched_before: "2026-01-01T00:00:00Z",
    });
    expect(names(lastYear.data)).toEqual(["Harbor Lights: Aftermath"]);

    const beforeFebruary = await call("stremio_library", { watched_before: "2026-02-01" });
    expect(names(beforeFebruary.data)).toEqual(["Low Tide"]);
    const sinceJune = await call("stremio_library", { watched_after: "2026-06-01" });
    expect(names(sinceJune.data)).toEqual(["Salt Road", "Paper Lanterns"]);
  });

  it("filters by status, type, name and date added, sorts and pages", async () => {
    const { call } = await harness();
    const notStarted = await call("stremio_library", { status: "not_started", sort: "name" });
    expect(names(notStarted.data)).toEqual(["Glass Harbor", "Tide Pool", "Winter Atlas"]);

    const movies = await call("stremio_library", { type: "movie", sort: "added" });
    expect(names(movies.data)).toEqual(["Glass Harbor", "Salt Road", "Quiet Orbit", "Low Tide"]);

    const added = await call("stremio_library", { added_after: "2026-06-01", sort: "added" });
    expect(names(added.data)).toEqual(["Glass Harbor", "Salt Road"]);

    const byTime = await call("stremio_library", { sort: "time_watched", limit: 2, offset: 1 });
    expect(names(byTime.data)).toEqual(["Harbor Lights", "Quiet Orbit"]);
    expect(byTime.data).toMatchObject({ total: 9, offset: 1 });

    const harbor = await call("stremio_library", { query: "HARBOR", scope: "all", sort: "name" });
    expect(names(harbor.data)).toEqual([
      "Glass Harbor",
      "Harbor Lights",
      "Harbor Lights: Aftermath",
    ]);
  });

  it("refuses a date it cannot read", async () => {
    const { call } = await harness();
    const result = await call("stremio_library", { watched_after: "last tuesday" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("watched_after is not a date");
  });
});

describe("stremio_continue_watching", () => {
  it("follows the app's rule and order", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_continue_watching");
    expect(names(data)).toEqual(["Salt Road", "Cold Meridian", "Harbor Lights"]);
    expect(data.total).toBe(3);

    const one = await call("stremio_continue_watching", { limit: 1 });
    expect(names(one.data)).toEqual(["Salt Road"]);
    expect(one.data.total).toBe(3);
  });

  it("keeps a title that was only played, and leaves out one taken out of the library", async () => {
    const played = row("tt9100007", "Borrowed Time", {
      removed: true,
      temp: true,
      modified: "2026-06-05T00:00:00.000Z",
      state: { timeOffset: 60_000, duration: 600_000 },
    });
    const removed = row("tt9100008", "Left Behind", {
      removed: true,
      modified: "2026-06-05T01:00:00.000Z",
      state: { timeOffset: 60_000, duration: 600_000 },
    });
    // A live channel left playing has a position and no place in the row.
    const channel = row("ch:news", "News Channel", {
      type: "tv",
      modified: "2026-06-05T09:00:00.000Z",
      state: { timeOffset: 90_000, overallTimeWatched: 90_000 },
    });
    const hinted = {
      ...row("ch:sports", "Sports Channel", {
        type: "channel",
        modified: "2026-06-05T09:30:00.000Z",
        state: { timeOffset: 90_000, overallTimeWatched: 90_000 },
      }),
      behaviorHints: { defaultVideoId: null, isLive: true },
    };
    const { call } = await harness({ library: [played, removed, channel, hinted] });
    const { data } = await call("stremio_continue_watching");
    expect(names(data)).toEqual(["Borrowed Time"]);
  });
});

describe("stremio_series_progress", () => {
  it("reports a series in progress, episode by episode", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_series_progress", { query: "Harbor Lights" });

    expect(data).toMatchObject({
      status: "ok",
      title: { id: "tt9000001", status: "in_progress" },
      series_status: "Continuing",
      watched_flags_known: true,
      totals: {
        episodes: 10,
        released: 9,
        upcoming: 1,
        watched: 5,
        unwatched_released: 4,
        specials: 2,
        specials_watched: 0,
      },
      caught_up: false,
      seasons: [{ season: 1, episodes: 10, released: 9, watched: 5 }],
      resume: {
        season: 1,
        episode: 5,
        queued_not_started: false,
        position_seconds: 600,
        duration_seconds: 2400,
        progress_percent: 25,
      },
      next_unwatched: { season: 1, episode: 8, released: "2026-05-25T00:00:00.000Z" },
      next_release: { season: 1, episode: 10, released: "2026-06-08T00:00:00.000Z" },
      listed_season: 1,
      episodes_in_season: 10,
    });
    const episodes = data.episodes as { episode: number; watched: boolean; is_released: boolean }[];
    expect(episodes.map((episode) => episode.episode)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(episodes.map((episode) => episode.watched)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
    expect(episodes.map((episode) => episode.is_released)).toEqual([
      ...Array.from({ length: 9 }, () => true),
      false,
    ]);
  });

  it("reads the flags in Stremio's numbering, where specials come first", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_series_progress", { imdb_id: "tt9000002" });

    expect(data).toMatchObject({
      status: "ok",
      totals: {
        episodes: 10,
        released: 9,
        upcoming: 1,
        watched: 9,
        unwatched_released: 0,
        specials: 2,
        specials_watched: 1,
      },
      caught_up: true,
      seasons: [
        { season: 1, episodes: 6, released: 6, watched: 6 },
        { season: 2, episodes: 4, released: 3, watched: 3 },
      ],
      resume: null,
      next_unwatched: null,
      next_release: { season: 2, episode: 4 },
      listed_season: 2,
    });

    const specials = await call("stremio_series_progress", { imdb_id: "tt9000002", season: 0 });
    expect(specials.data.episodes).toMatchObject([
      { season: 0, episode: 1, watched: true },
      { season: 0, episode: 2, watched: false },
    ]);
  });

  it("says unknown, never zero, when the watched flags cannot be placed", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_series_progress", { imdb_id: "tt9000003" });

    expect(data).toMatchObject({
      status: "ok",
      title: { episodes_watched: 5 },
      watched_flags_known: false,
      totals: { episodes: 3, released: 3, watched: null, unwatched_released: null },
      caught_up: null,
      seasons: [{ season: 1, watched: null }],
      resume: { season: 1, episode: 2, queued_not_started: true, progress_percent: null },
      next_unwatched: null,
    });
    expect((data.episodes as { watched: unknown }[]).map((episode) => episode.watched)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("asks which series is meant instead of guessing", async () => {
    const { call, web } = await harness();
    const { data } = await call("stremio_series_progress", { query: "harbor" });

    expect(data.status).toBe("needs_title_choice");
    expect(data.candidates).toEqual([
      {
        id: "tt9000001",
        name: "Harbor Lights",
        in_library: true,
        last_watched: "2026-05-20T19:00:00.000Z",
      },
      {
        id: "tt9000005",
        name: "Harbor Lights: Aftermath",
        in_library: false,
        last_watched: "2025-11-11T20:00:00.000Z",
      },
    ]);
    expect(web.requests.some((request) => request.startsWith("/meta/"))).toBe(false);
  });

  it("says so when the account has no such series or the catalog has no episode list", async () => {
    const { call } = await harness();
    expect((await call("stremio_series_progress", { query: "nothing like it" })).data).toEqual({
      status: "not_in_library",
    });
    expect((await call("stremio_series_progress", { imdb_id: "tt1" })).data).toEqual({
      status: "not_in_library",
    });
    const otherCatalog = await call("stremio_series_progress", { query: "tide pool" });
    expect(otherCatalog.data).toMatchObject({
      status: "episode_list_unavailable",
      title: { id: "kitsu:777" },
    });
    const unknownId = await call("stremio_series_progress", { imdb_id: "tt9000005" });
    expect(unknownId.data.status).toBe("episode_list_unavailable");

    const neither = await call("stremio_series_progress");
    expect(neither.isError).toBe(true);
  });
});

describe("stremio_new_episodes", () => {
  it("lists episodes released since each series was last watched", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_new_episodes");

    expect(data).toEqual({
      total: 2,
      series: [
        {
          id: "tt9000001",
          name: "Harbor Lights",
          last_watched: "2026-05-20T19:00:00.000Z",
          counted_since: "2026-05-20T19:00:00.000Z",
          new_episodes: 2,
          episodes: [
            { season: 1, episode: 9, name: "S1 E9", released: "2026-06-01T00:00:00.000Z" },
            { season: 1, episode: 8, name: "S1 E8", released: "2026-05-25T00:00:00.000Z" },
          ],
        },
        {
          id: "tt9000004",
          name: "Winter Atlas",
          last_watched: null,
          counted_since: null,
          new_episodes: 2,
          episodes: [
            { season: 1, episode: 2, name: "S1 E2", released: "2026-01-08T00:00:00.000Z" },
            { season: 1, episode: 1, name: "S1 E1", released: "2026-01-01T00:00:00.000Z" },
          ],
        },
      ],
      series_checked: 3,
      series_skipped: { muted: 1, not_in_catalog: 1, over_limit: 0 },
    });
  });

  it("counts a never-played series from the time it was added", async () => {
    const added = row("tt9000004", "Winter Atlas", {
      type: "series",
      added: "2026-01-05T00:00:00.000Z",
      state: { lastWatched: "2026-01-05T00:00:00.000Z" },
    });
    const { call } = await harness({ library: [added] });
    const { data } = await call("stremio_new_episodes");

    expect(data.series).toEqual([
      {
        id: "tt9000004",
        name: "Winter Atlas",
        last_watched: null,
        counted_since: "2026-01-05T00:00:00.000Z",
        new_episodes: 1,
        episodes: [{ season: 1, episode: 2, name: "S1 E2", released: "2026-01-08T00:00:00.000Z" }],
      },
    ]);
  });

  it("narrows to recent days and can include muted series", async () => {
    const { call } = await harness();
    const week = await call("stremio_new_episodes", { days: 7 });
    expect(week.data).toMatchObject({
      total: 1,
      series: [{ name: "Harbor Lights", new_episodes: 1, episodes: [{ episode: 9 }] }],
    });

    const muted = await call("stremio_new_episodes", { include_muted: true });
    expect(names(muted.data, "series")).toEqual(["Harbor Lights", "Cold Meridian", "Winter Atlas"]);
    expect(muted.data).toMatchObject({
      series_checked: 4,
      series_skipped: { muted: 0, not_in_catalog: 1 },
    });
  });

  it("asks the catalog about 100 series a request, and about the 300 most recent at most", async () => {
    const many = Array.from({ length: 350 }, (_, index) =>
      row(`tt80${String(index).padStart(5, "0")}`, `Series ${index}`, {
        type: "series",
        modified: new Date(NOW - index * 60_000).toISOString(),
      }),
    );
    const { call, web } = await harness({ library: many, series: {} });
    const { data } = await call("stremio_new_episodes");

    expect(web.feedSizes).toEqual([100, 100, 100]);
    expect(data).toMatchObject({
      total: 0,
      series_checked: 300,
      series_skipped: { over_limit: 50 },
    });
    expect(web.requests.find((request) => request.includes("lastVideosIds="))).toContain(
      "lastVideosIds=tt8000000,tt8000001,",
    );
  });
});

describe("stremio_upcoming_episodes", () => {
  it("lists the coming episodes of library series, soonest first", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_upcoming_episodes");

    expect(data).toEqual({
      total: 2,
      episodes: [
        {
          series_id: "tt9000001",
          series: "Harbor Lights",
          season: 1,
          episode: 10,
          name: "S1 E10",
          released: "2026-06-08T00:00:00.000Z",
        },
        {
          series_id: "tt9000002",
          series: "Paper Lanterns",
          season: 2,
          episode: 4,
          name: "S2 E4",
          released: "2026-06-10T00:00:00.000Z",
        },
      ],
      series_checked: 4,
      series_skipped: { muted: 0, not_in_catalog: 1, over_limit: 0 },
    });
  });

  it("looks only as far ahead as asked", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_upcoming_episodes", { days: 4 });
    expect(data).toMatchObject({ total: 1, episodes: [{ series: "Harbor Lights" }] });
  });
});

describe("stremio_watch_stats", () => {
  it("adds up the account", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_watch_stats", { top: 3 });

    expect(data).toMatchObject({
      titles: { in_library: 9, watched_outside_library: 2, with_playback: 8 },
      by_status: { in_progress: 3, watched: 4, stopped: 1, not_started: 3 },
      by_type: [
        { type: "series", in_library: 5, with_playback: 4, time_watched_seconds: 37000 },
        { type: "movie", in_library: 4, with_playback: 4, time_watched_seconds: 13400 },
      ],
      time_watched_seconds: 50400,
      movies_watched: 2,
      episodes_watched: 20,
      top_by_time: [
        { name: "Paper Lanterns", time_watched_seconds: 20000 },
        { name: "Harbor Lights", time_watched_seconds: 12000 },
        { name: "Night Ferry", time_watched_seconds: 6000 },
      ],
      latest: { name: "Salt Road", last_watched: "2026-06-04T21:00:00.000Z" },
    });
    const months = data.last_watched_by_month as { month: string; titles: number }[];
    expect(months).toHaveLength(12);
    expect(months.slice(0, 6)).toEqual([
      { month: "2026-06", titles: 2 },
      { month: "2026-05", titles: 2 },
      { month: "2026-04", titles: 1 },
      { month: "2026-03", titles: 1 },
      { month: "2026-02", titles: 0 },
      { month: "2026-01", titles: 1 },
    ]);
    expect(months.at(-1)).toEqual({ month: "2025-07", titles: 0 });
    expect(months.find((entry) => entry.month === "2025-11")).toEqual({
      month: "2025-11",
      titles: 1,
    });
  });
});

describe("stremio_discover", () => {
  it("marks what the account already has", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_discover");

    expect(data).toMatchObject({ list: "popular", year: null, library_checked: true });
    expect(data.titles).toEqual([
      {
        imdb_id: "tt9100001",
        name: "Quiet Orbit",
        type: "movie",
        year: 2024,
        imdb_rating: 7.4,
        genres: ["Drama"],
        description: null,
        in_library: true,
        status: "watched",
      },
      {
        imdb_id: "tt9100003",
        name: "Glass Harbor",
        type: "movie",
        year: 2025,
        imdb_rating: null,
        genres: [],
        description: null,
        in_library: true,
        status: "not_started",
      },
      {
        imdb_id: "tt9200001",
        name: "Open Water",
        type: "movie",
        year: 2026,
        imdb_rating: 8.1,
        genres: ["Thriller", "Mystery"],
        description: "A crossing goes wrong. More at [link]",
        in_library: false,
        status: "not_started",
      },
      {
        imdb_id: "tt9200002",
        name: "Second Wind",
        type: "movie",
        year: 2026,
        imdb_rating: null,
        genres: [],
        description: null,
        in_library: false,
        status: "not_started",
      },
    ]);
    expect(data).toMatchObject({ next_skip: 50, library_error: null });
  });

  it("leaves out known titles on request and says where the list continues", async () => {
    const { call } = await harness();
    const fresh = await call("stremio_discover", { exclude_known: true, limit: 1 });
    expect(names(fresh.data)).toEqual(["Open Water"]);
    expect(fresh.data.next_skip).toBe(4);

    const firstTwo = await call("stremio_discover", { limit: 2 });
    expect(names(firstTwo.data)).toEqual(["Quiet Orbit", "Glass Harbor"]);
    // The entry without an IMDb id still takes a place in the catalog.
    expect(firstTwo.data.next_skip).toBe(3);

    const pageTwo = await call("stremio_discover", { skip: 50 });
    expect(names(pageTwo.data)).toEqual(["Page Two"]);
    expect(pageTwo.data.next_skip).toBe(100);

    const end = await call("stremio_discover", { skip: 50, genre: "Comedy" });
    expect(end.data).toMatchObject({ titles: [], next_skip: null });
  });

  it("asks the catalog for whole pages and cuts inside them", async () => {
    const { call, web } = await harness();
    const fromThree = await call("stremio_discover", { skip: 3, limit: 1 });
    expect(names(fromThree.data)).toEqual(["Open Water"]);
    expect(fromThree.data.next_skip).toBe(4);

    const inPageTwo = await call("stremio_discover", { skip: 51 });
    expect(inPageTwo.data).toMatchObject({ titles: [], next_skip: 100 });

    const catalogRequests = web.requests.filter((request) => request.startsWith("/catalog/"));
    expect(catalogRequests).toEqual(["/catalog/movie/top.json", "/catalog/movie/top/skip=50.json"]);
  });

  it("lists the catalog unmarked when the account API refuses the key", async () => {
    const { call } = await harness({}, "expired-key");
    const { data, isError } = await call("stremio_discover", { limit: 1 });
    expect(isError).toBe(false);
    expect(data).toMatchObject({
      library_checked: false,
      library_error: "the Stremio account API refused STREMIO_AUTH_KEY",
      titles: [{ name: "Quiet Orbit", in_library: null, status: null }],
    });

    const excluded = await call("stremio_discover", { exclude_known: true });
    expect(excluded.isError).toBe(true);
    expect(excluded.text).toContain("refused STREMIO_AUTH_KEY");
  });

  it("browses by genre and by year", async () => {
    const { call } = await harness();
    expect(names((await call("stremio_discover", { genre: "Comedy" })).data)).toEqual([
      "Small Talk",
    ]);

    const thisYear = await call("stremio_discover", { list: "new", type: "series" });
    expect(thisYear.data).toMatchObject({
      year: 2026,
      titles: [{ name: "Winter Atlas", in_library: true, status: "not_started" }],
    });
    const older = await call("stremio_discover", { list: "new", type: "series", year: 2019 });
    expect(older.data).toMatchObject({ year: 2019, titles: [{ name: "Old Year", year: 2019 }] });

    const both = await call("stremio_discover", { list: "new", genre: "Comedy" });
    expect(both.isError).toBe(true);
    expect(both.text).toContain("takes a year, not a genre");
  });

  it("lists the catalog without an account key, and reads no library", async () => {
    const { call, web } = await harness({}, null);
    const { data } = await call("stremio_discover", { limit: 1 });

    expect(data).toMatchObject({
      library_checked: false,
      titles: [{ name: "Quiet Orbit", in_library: null, status: null }],
    });
    expect(web.libraryBodies).toEqual([]);

    const excluded = await call("stremio_discover", { exclude_known: true });
    expect(excluded.isError).toBe(true);
    expect(excluded.text).toContain("exclude_known needs STREMIO_AUTH_KEY");
  });
});

describe("the account key", () => {
  const LIBRARY_TOOLS: [string, Record<string, unknown>][] = [
    ["stremio_library", {}],
    ["stremio_continue_watching", {}],
    ["stremio_series_progress", { query: "Harbor Lights" }],
    ["stremio_new_episodes", {}],
    ["stremio_upcoming_episodes", {}],
    ["stremio_watch_stats", {}],
  ];

  it("is asked for, with where to set it, by every library tool", async () => {
    const { call, web } = await harness({}, null);
    for (const [tool, args] of LIBRARY_TOOLS) {
      const result = await call(tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.text, tool).toContain("STREMIO_AUTH_KEY is not set");
      expect(result.text, tool).toContain("README");
    }
    expect(web.requests).toEqual([]);
  });

  it("is reported as refused when the account API refuses it", async () => {
    const { call } = await harness({}, "expired-key");
    const result = await call("stremio_library");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("refused STREMIO_AUTH_KEY");
    expect(result.text).not.toContain("expired-key");
  });

  it("shows in the status as set or not, never as a value", async () => {
    const withKey = await (await harness()).call("stremio_status");
    expect(withKey.data.account).toEqual({ key_configured: true });
    const without = await (await harness({}, null)).call("stremio_status");
    expect(without.data.account).toEqual({ key_configured: false });
  });

  it("never shows up in a result, and neither does a link from the catalog", async () => {
    const { call } = await harness();
    const results = [await call("stremio_status"), await call("stremio_discover")];
    for (const [tool, args] of LIBRARY_TOOLS) results.push(await call(tool, args));
    const everything = results
      .map((result) => result.text + JSON.stringify(result.data))
      .join("\n");

    expect(results.filter((result) => result.isError)).toEqual([]);
    expect(everything).not.toContain("good-key");
    expect(everything).not.toContain("token=abc123");
    expect(everything).not.toContain("example.test");
    expect(everything).toContain("[link]");
  });
});
