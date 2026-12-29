import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { JobStore } from "../src/downloads/store.js";
import { runWorker } from "../src/downloads/worker.js";
import { buildServer } from "../src/server.js";
import {
  type FakeStremio,
  type FakeWeb,
  type FakeWebOptions,
  fakeStremio,
  fakeWeb,
  hash,
  sandbox,
  until,
} from "./helpers/fakes.js";

const MOVIE = randomBytes(32 * 1024);
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const CATALOG = {
  sintel: [{ id: "tt1727587", name: "Sintel", releaseInfo: "2010" }],
  "the lost world": [
    { id: "tt0016039", name: "The Lost World", releaseInfo: "1925" },
    { id: "tt0054038", name: "The Lost World", releaseInfo: "1960" },
  ],
};

const STREAMS = [
  { name: "Fixture\n720p", title: "Sintel.720p.mkv\n👤 12 💾 700 MB", infoHash: hash("b") },
  {
    name: "Fixture\n1080p",
    title: "Sintel.1080p.mkv\n👤 340 💾 1.1 GB\nhttps://tracker.example/private?passkey=abc",
    infoHash: hash("a"),
    sources: ["tracker:udp://t.example:1337/announce"],
  },
  { name: "Fixture\n2160p", title: "Sintel.2160p.mkv\n👤 55 💾 6.2 GB", infoHash: hash("c") },
  { name: "Direct", url: "https://cdn.example/secret-direct-link.mp4" },
];

interface Harness {
  client: Client;
  stremio: FakeStremio;
  web: FakeWeb;
  opened: string[];
  call: (name: string, args?: Record<string, unknown>) => Promise<CallResult>;
}

interface CallResult {
  isError: boolean;
  text: string;
  data: Record<string, unknown>;
}

async function harness(
  options: FakeWebOptions = { catalog: CATALOG, streams: { tt1727587: STREAMS } },
  env: (web: FakeWeb, stremio: FakeStremio) => Record<string, string> = (web) => ({
    STREMIO_ADDONS: `${web.addonUrl}/manifest.json`,
  }),
): Promise<Harness> {
  const stremio = await fakeStremio({
    [hash("a")]: { files: [{ name: "Sintel.1080p.mkv", content: MOVIE }] },
    [hash("b")]: { files: [{ name: "Sintel.720p.mkv", content: MOVIE }] },
  });
  const web = await fakeWeb(options);
  const box = await sandbox({
    STREMIO_SERVER_URL: stremio.url,
    STREMIO_CINEMETA_URL: web.url,
    STREMIO_API_URL: web.url,
    ...env(web, stremio),
  });
  const store = new JobStore(box.config.stateDir);
  const opened: string[] = [];
  const server = buildServer({
    config: box.config,
    store,
    openLink: async (link) => {
      opened.push(link);
    },
    spawnWorker: async (jobStore, id) => {
      void runWorker(box.config, jobStore, id, { tickMs: 20, retryDelaysMs: [10] });
    },
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  cleanups.push(
    () => client.close(),
    () => server.close(),
    stremio.close,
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
  return { client, stremio, web, opened, call };
}

describe("the tool list", () => {
  it("offers fourteen tools, each with a title, a description and its hints", async () => {
    const { client } = await harness();
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "stremio_cancel_download",
      "stremio_continue_watching",
      "stremio_discover",
      "stremio_download",
      "stremio_downloads",
      "stremio_library",
      "stremio_new_episodes",
      "stremio_open",
      "stremio_search",
      "stremio_series_progress",
      "stremio_status",
      "stremio_streams",
      "stremio_upcoming_episodes",
      "stremio_watch_stats",
    ]);
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.description?.length, tool.name).toBeGreaterThan(60);
      expect(tool.outputSchema, tool.name).toBeDefined();
      expect(tool.annotations?.readOnlyHint, tool.name).toBeTypeOf("boolean");
    }
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((t) => t.name);
    expect(readOnly.sort()).toEqual([
      "stremio_continue_watching",
      "stremio_discover",
      "stremio_downloads",
      "stremio_library",
      "stremio_new_episodes",
      "stremio_search",
      "stremio_series_progress",
      "stremio_status",
      "stremio_streams",
      "stremio_upcoming_episodes",
      "stremio_watch_stats",
    ]);
  });
});

describe("stremio_search and stremio_streams", () => {
  it("finds titles with their ids and years", async () => {
    const { call } = await harness();
    const result = await call("stremio_search", { query: "The Lost World" });
    expect(result.data.titles).toEqual([
      { imdb_id: "tt0016039", name: "The Lost World", type: "movie", year: 1925 },
      { imdb_id: "tt0054038", name: "The Lost World", type: "movie", year: 1960 },
    ]);
  });

  it("ranks every torrent stream by reported peers", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_streams", { imdb_id: "tt1727587" });
    const streams = data.streams as { rank: number; info_hash: string; peers: number }[];

    expect(streams.map((stream) => [stream.rank, stream.info_hash[0], stream.peers])).toEqual([
      [1, "a", 340],
      [2, "c", 55],
      [3, "b", 12],
    ]);
    expect(data).toMatchObject({
      total: 3,
      with_peer_counts: 3,
      skipped_non_torrent: 1,
      addons_asked: ["Fixture Addon"],
      addons_failed: [],
    });
  });

  it("does not cut an addon's list", async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      title: `Stream ${index} 👤 ${index}`,
      infoHash: index.toString(16).padStart(40, "0"),
    }));
    const { call } = await harness({ catalog: CATALOG, streams: { tt1727587: many } });
    const { data } = await call("stremio_streams", { imdb_id: "tt1727587", limit: 100 });
    expect(data.total).toBe(60);
    expect((data.streams as { peers: number }[])[0]?.peers).toBe(59);
  });

  it("applies the quality and size filters", async () => {
    const { call } = await harness();
    const byQuality = await call("stremio_streams", { imdb_id: "tt1727587", quality: "720p" });
    expect(byQuality.data.total).toBe(1);
    const bySize = await call("stremio_streams", { imdb_id: "tt1727587", max_size_gb: 2 });
    expect(bySize.data.total).toBe(2);
  });

  it("reads the addons from the account when a key is set", async () => {
    const { call } = await harness(undefined, () => ({ STREMIO_AUTH_KEY: "good-key" }));
    const { data } = await call("stremio_streams", { imdb_id: "tt1727587" });
    expect(data.total).toBe(3);
  });

  it("explains a refused account key and a missing configuration", async () => {
    const refused = await harness(undefined, () => ({ STREMIO_AUTH_KEY: "bad-key" }));
    const first = await refused.call("stremio_streams", { imdb_id: "tt1727587" });
    expect(first.isError).toBe(true);
    expect(first.text).toMatch(/refused STREMIO_AUTH_KEY/);
    expect(first.text).not.toContain("bad-key");

    const unset = await harness(undefined, () => ({}));
    const second = await unset.call("stremio_streams", { imdb_id: "tt1727587" });
    expect(second.text).toMatch(/no stream addons are configured.*STREMIO_ADDONS/);
  });

  it("reports an addon that fails without failing the call", async () => {
    const { call } = await harness({ catalog: CATALOG, streamStatus: 503 });
    const { data, isError } = await call("stremio_streams", { imdb_id: "tt1727587" });
    expect(isError).toBe(false);
    expect(data.addons_failed).toEqual([
      { addon: "Fixture Addon", reason: expect.stringMatching(/answered HTTP 503/) },
    ]);
  });

  it("requires season and episode for a series", async () => {
    const { call } = await harness();
    const result = await call("stremio_streams", { imdb_id: "tt1727587", type: "series" });
    expect(result.text).toMatch(/needs both season and episode/);
  });
});

describe("stremio_download", () => {
  it("downloads the stream with the most peers and reports it done", async () => {
    const { call, stremio } = await harness();
    const started = await call("stremio_download", { query: "sintel" });

    expect(started.isError).toBe(false);
    expect(started.data).toMatchObject({
      title: { imdb_id: "tt1727587", name: "Sintel", year: 2010 },
      chosen: { rank: 1, info_hash: hash("a"), peers: 340 },
    });
    const job = started.data.job as { job_id: string };
    const finished = await until(
      () => call("stremio_downloads", { job_id: job.job_id }),
      (result) => (result.data.downloads as { state: string }[])[0]?.state === "completed",
    );
    const [download] = finished.data.downloads as {
      destination: string;
      percent: number;
      title: string;
    }[];
    expect(download).toMatchObject({ percent: 100, title: "Sintel (2010)" });
    expect(await fs.readFile(download?.destination as string)).toEqual(MOVIE);
    // The addon's trackers travel with the stream it chose.
    expect(stremio.createBodies[0]).toMatchObject({
      peerSearch: { sources: [`dht:${hash("a")}`, "tracker:udp://t.example:1337/announce"] },
    });
  });

  it("asks which title is meant instead of guessing", async () => {
    const { call, stremio } = await harness();
    const result = await call("stremio_download", { query: "The Lost World" });

    expect(result.data.status).toBe("needs_title_choice");
    expect((result.data.candidates as { year: number }[]).map((c) => c.year)).toEqual([1925, 1960]);
    expect(stremio.createBodies).toEqual([]);
  });

  it("starts nothing when no addon reports a peer count", async () => {
    const uncounted = [
      { title: "Sintel.720p.mkv", infoHash: hash("b") },
      { title: "Sintel.1080p.mkv", infoHash: hash("a") },
    ];
    const { call, stremio } = await harness({
      catalog: CATALOG,
      streams: { tt1727587: uncounted },
    });
    const result = await call("stremio_download", { imdb_id: "tt1727587" });

    expect(result.data.status).toBe("no_peer_counts");
    expect(result.data.streams).toHaveLength(2);
    expect(stremio.createBodies).toEqual([]);

    const chosen = await call("stremio_download", { imdb_id: "tt1727587", info_hash: hash("B") });
    expect(chosen.data).toMatchObject({ chosen: { info_hash: hash("b") } });
    expect(["started", "completed"]).toContain(chosen.data.status);
  });

  it("downloads a torrent by its info hash alone, with no addon configured", async () => {
    const { call } = await harness(undefined, () => ({}));
    const started = await call("stremio_download", { info_hash: hash("a") });
    const job = started.data.job as { job_id: string };
    const finished = await until(
      () => call("stremio_downloads", { job_id: job.job_id }),
      (result) => (result.data.downloads as { state: string }[])[0]?.state === "completed",
    );
    expect((finished.data.downloads as { file_name: string }[])[0]?.file_name).toBe(
      "Sintel.1080p.mkv",
    );
  });

  it("says so when nothing matches", async () => {
    const { call } = await harness();
    const unknown = await call("stremio_download", { query: "no such film" });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/no movie named "no such film"/);

    const filtered = await call("stremio_download", { query: "sintel", quality: "480p" });
    expect(filtered.data.status).toBe("no_streams");

    const foreign = await call("stremio_download", { query: "sintel", info_hash: hash("f") });
    expect(foreign.text).toMatch(/not among this title's streams/);

    const empty = await call("stremio_download", {});
    expect(empty.text).toMatch(/give a query, an imdb_id or an info_hash/);
  });

  it("fails at once, with the fix, when Stremio is not running", async () => {
    const { call } = await harness(undefined, (web) => ({
      STREMIO_ADDONS: web.addonUrl,
      STREMIO_SERVER_URL: "http://127.0.0.1:9",
    }));
    const result = await call("stremio_download", { query: "sintel" });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/streaming server is not answering.*Start the Stremio desktop app/);
  });
});

describe("stremio_cancel_download, stremio_status and stremio_open", () => {
  it("cancels a download", async () => {
    const { call, stremio } = await harness();
    stremio.setChunkDelay(40);
    const started = await call("stremio_download", { query: "sintel" });
    const job = started.data.job as { job_id: string };
    const cancelled = await call("stremio_cancel_download", {
      job_id: job.job_id,
      delete_partial: true,
    });
    expect(cancelled.data.download).toMatchObject({ state: "cancelled", job_id: job.job_id });

    const bad = await call("stremio_cancel_download", { job_id: "../../etc/passwd" });
    expect(bad.text).toMatch(/not a job id/);
  });

  it("reports the setup", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_status");
    expect(data).toMatchObject({
      streaming_server: { reachable: true, version: "4.20.0-fake", active_torrents: 2 },
      addons: { configured: true, names: ["Fixture Addon"], error: null },
      downloads: { active: 0 },
    });
  });

  it("only reads: it does not create the download folder", async () => {
    const { call } = await harness();
    const { data } = await call("stremio_status");
    const downloads = data.downloads as { directory: string; free_bytes: number };
    expect(downloads.free_bytes).toBeGreaterThan(0);
    await expect(fs.stat(downloads.directory)).rejects.toThrow();
  });

  it("reports a stopped Stremio without failing", async () => {
    const { call } = await harness(undefined, () => ({ STREMIO_SERVER_URL: "http://127.0.0.1:9" }));
    const { data, isError } = await call("stremio_status");
    expect(isError).toBe(false);
    expect(data).toMatchObject({
      streaming_server: { reachable: false, error: expect.stringMatching(/not answering/) },
      addons: { configured: false, error: expect.stringMatching(/no stream addons/) },
    });
  });

  it("opens a title's page in the app", async () => {
    const { call, opened } = await harness();
    const result = await call("stremio_open", { imdb_id: "tt1727587" });
    expect(result.data).toEqual({ opened: true, link: "stremio:///detail/movie/tt1727587" });
    expect(opened).toEqual(["stremio:///detail/movie/tt1727587"]);
  });
});

describe("what never leaves the server", () => {
  it("keeps addon URLs, their tokens, direct links and quoted links out of every result", async () => {
    const { call, web } = await harness();
    const results = [
      await call("stremio_status"),
      await call("stremio_search", { query: "sintel" }),
      await call("stremio_streams", { imdb_id: "tt1727587" }),
      await call("stremio_download", { query: "sintel" }),
      await call("stremio_downloads"),
    ];
    const everything = results
      .map((result) => result.text + JSON.stringify(result.data))
      .join("\n");

    expect(web.requests.some((request) => request.includes(web.token))).toBe(true);
    expect(everything).not.toContain(web.token);
    expect(everything).not.toContain("secret-direct-link");
    expect(everything).not.toContain("passkey");
    expect(everything).toContain("[link]");
  });
});
