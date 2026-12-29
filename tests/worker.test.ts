import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cancelDownload, startDownload, viewJob } from "../src/downloads/manager.js";
import { effectiveState, JobStore } from "../src/downloads/store.js";
import { runWorker, safeFileName } from "../src/downloads/worker.js";
import {
  type FakeStremio,
  type FakeTorrent,
  fakeStremio,
  hash,
  type Sandbox,
  sandbox,
  until,
} from "./helpers/fakes.js";

const MOVIE = randomBytes(64 * 1024);
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function setup(
  files: FakeTorrent["files"] = [{ name: "Sintel.2010.mkv", content: MOVIE }],
  env: Record<string, string> = {},
): Promise<{ stremio: FakeStremio; box: Sandbox; store: JobStore }> {
  const stremio = await fakeStremio({ [hash("a")]: { files } });
  const box = await sandbox({ STREMIO_SERVER_URL: stremio.url, ...env });
  cleanups.push(stremio.close, box.cleanup);
  return { stremio, box, store: new JobStore(box.config.stateDir) };
}

const spec = { infoHash: hash("a"), fileIdx: null, title: "Sintel (2010)", sources: [] };
const fast = { tickMs: 20, retryDelaysMs: [10, 10, 10] };

describe("runWorker", () => {
  it("downloads the file and renames it into place", async () => {
    const { stremio, box, store } = await setup();
    const job = await store.create({ ...spec, sources: ["tracker:udp://t.example:1"] });
    const done = await runWorker(box.config, store, job.id, fast);

    expect(done.state).toBe("completed");
    expect(done.destination).toBe(path.join(box.config.downloadDir, "Sintel.2010.mkv"));
    expect(await fs.readFile(done.destination as string)).toEqual(MOVIE);
    await expect(fs.stat(done.partFile as string)).rejects.toThrow();
    expect(viewJob(done)).toMatchObject({ percent: 100, state: "completed", eta_seconds: null });
    // The create request is the one Stremio's own clients send: peer search only.
    expect(stremio.createBodies).toEqual([
      {
        peerSearch: {
          sources: [`dht:${hash("a")}`, "tracker:udp://t.example:1"],
          min: 40,
          max: 200,
        },
      },
    ]);
  });

  it("resumes with a Range request after the connection drops", async () => {
    const { stremio, box, store } = await setup();
    stremio.dropAfter(10_000);
    const job = await store.create(spec);
    const done = await runWorker(box.config, store, job.id, fast);

    expect(done.state).toBe("completed");
    expect(await fs.readFile(done.destination as string)).toEqual(MOVIE);
    expect(stremio.ranges[0]).toBe("bytes=0-");
    expect(stremio.ranges.length).toBeGreaterThan(1);
    expect(stremio.ranges.at(-1)).not.toBe("bytes=0-");
  });

  it("continues a partial file an earlier run left", async () => {
    const { stremio, box, store } = await setup();
    await fs.mkdir(box.config.downloadDir, { recursive: true });
    await fs.writeFile(
      path.join(box.config.downloadDir, "Sintel.2010.mkv.aaaaaaaa.part"),
      MOVIE.subarray(0, 30_000),
    );
    const job = await store.create(spec);
    const done = await runWorker(box.config, store, job.id, fast);

    expect(stremio.ranges).toEqual(["bytes=30000-"]);
    expect(await fs.readFile(done.destination as string)).toEqual(MOVIE);
  });

  it("never resumes another torrent's partial file of the same name", async () => {
    const { stremio, box, store } = await setup();
    await fs.mkdir(box.config.downloadDir, { recursive: true });
    const foreign = path.join(box.config.downloadDir, "Sintel.2010.mkv.bbbbbbbb.part");
    await fs.writeFile(foreign, "bytes of a different torrent");
    const done = await runWorker(box.config, store, (await store.create(spec)).id, fast);

    expect(stremio.ranges).toEqual(["bytes=0-"]);
    expect(done.partFile).toBe(path.join(box.config.downloadDir, "Sintel.2010.mkv.aaaaaaaa.part"));
    expect(await fs.readFile(done.destination as string)).toEqual(MOVIE);
    expect(await fs.readFile(foreign, "utf8")).toBe("bytes of a different torrent");
  });

  it("finishes at once when the whole file is already there", async () => {
    const { stremio, box, store } = await setup();
    await fs.mkdir(box.config.downloadDir, { recursive: true });
    await fs.writeFile(path.join(box.config.downloadDir, "Sintel.2010.mkv"), MOVIE);
    const done = await runWorker(box.config, store, (await store.create(spec)).id, fast);

    expect(done.state).toBe("completed");
    expect(stremio.ranges).toEqual([]);
  });

  it("leaves a different file of the same name alone", async () => {
    const { box, store } = await setup();
    await fs.mkdir(box.config.downloadDir, { recursive: true });
    const other = path.join(box.config.downloadDir, "Sintel.2010.mkv");
    await fs.writeFile(other, "someone else's file");
    const done = await runWorker(box.config, store, (await store.create(spec)).id, fast);

    expect(done.fileName).toBe("Sintel.2010.aaaaaaaa.mkv");
    expect(await fs.readFile(other, "utf8")).toBe("someone else's file");
    expect(await fs.readFile(done.destination as string)).toEqual(MOVIE);
  });

  it("writes only inside the download directory, whatever the torrent names its file", async () => {
    const { box, store } = await setup([
      { name: "../../../outside.mkv", path: "/etc/outside.mkv", content: MOVIE },
    ]);
    const done = await runWorker(box.config, store, (await store.create(spec)).id, fast);

    expect(done.state).toBe("completed");
    expect(path.dirname(done.destination as string)).toBe(box.config.downloadDir);
    expect(done.fileName).toBe("outside.mkv");
    expect(await fs.readdir(box.dir)).toEqual(expect.arrayContaining(["downloads", "state"]));
    expect(await fs.readdir(box.dir)).toHaveLength(2);
  });

  it("picks the largest video file when the stream names no index", async () => {
    const { box, store } = await setup([
      { name: "sample.mkv", content: MOVIE.subarray(0, 100) },
      { name: "Sintel.2010.mkv", content: MOVIE },
      { name: "poster.jpg", content: Buffer.alloc(10) },
    ]);
    const done = await runWorker(box.config, store, (await store.create(spec)).id, fast);
    expect(done).toMatchObject({ fileIdx: 1, fileName: "Sintel.2010.mkv", state: "completed" });
  });

  it("fails with the reason when the server keeps dropping the file", async () => {
    const { stremio, box, store } = await setup();
    const job = await store.create({ ...spec, fileIdx: 7 });
    const failed = await runWorker(box.config, store, job.id, fast);
    expect(failed.state).toBe("failed");
    expect(failed.error).toMatch(/no file at index 7/);
    expect(stremio.ranges).toEqual([]);
  });

  it("fails a download that stalls, and keeps the partial file", async () => {
    const { stremio, box, store } = await setup(undefined, { STREMIO_MCP_STALL_TIMEOUT_MS: "150" });
    stremio.setChunkDelay(5000);
    const failed = await runWorker(box.config, store, (await store.create(spec)).id, fast);

    expect(failed.state).toBe("failed");
    expect(failed.error).toMatch(/no data arrived/);
    const part = await fs.stat(failed.partFile as string);
    expect(part.size).toBeGreaterThan(0);
    expect(part.size).toBeLessThan(MOVIE.length);
  });

  it("fails when the streaming server is not running", async () => {
    const box = await sandbox({ STREMIO_SERVER_URL: "http://127.0.0.1:9" });
    cleanups.push(box.cleanup);
    const store = new JobStore(box.config.stateDir);
    const failed = await runWorker(box.config, store, (await store.create(spec)).id, fast);
    expect(failed.state).toBe("failed");
    expect(failed.error).toMatch(/streaming server is not answering/);
  });
});

describe("startDownload and cancelDownload", () => {
  const inProcess = (box: Sandbox) => async (store: JobStore, id: string) => {
    void runWorker(box.config, store, id, fast);
  };

  it("returns the running job instead of starting the same file twice", async () => {
    const { stremio, box, store } = await setup();
    stremio.setChunkDelay(30);
    const first = await startDownload(store, spec, inProcess(box), 2000);
    const second = await startDownload(store, spec, inProcess(box), 2000);

    expect(first.reused).toBe(false);
    expect(first.job.state).toBe("downloading");
    expect(second).toMatchObject({ reused: true, job: { id: first.job.id } });
    await cancelDownload(store, first.job.id, true);
  });

  it("cancels a running download and keeps the partial file by default", async () => {
    const { stremio, box, store } = await setup();
    stremio.setChunkDelay(30);
    const { job } = await startDownload(store, spec, inProcess(box), 2000);
    await until(
      () => store.read(job.id),
      (current) => (current?.downloadedBytes ?? 0) > 0,
    );
    const cancelled = await cancelDownload(store, job.id, false);

    expect(cancelled.state).toBe("cancelled");
    expect((await fs.stat(cancelled.partFile as string)).size).toBeGreaterThan(0);
    expect(await store.cancelRequest(job.id)).toBeNull();
  });

  it("deletes the partial file when asked", async () => {
    const { stremio, box, store } = await setup();
    stremio.setChunkDelay(30);
    const { job } = await startDownload(store, spec, inProcess(box), 2000);
    const cancelled = await cancelDownload(store, job.id, true);

    expect(cancelled.state).toBe("cancelled");
    await expect(fs.stat(cancelled.partFile as string)).rejects.toThrow();
  });

  it("reports a job whose worker is gone as interrupted, and cancels it without a worker", async () => {
    const { box, store } = await setup();
    const job = await store.create(spec);
    job.state = "downloading";
    job.pid = 2 ** 22 + 12345; // no such process
    job.destination = path.join(box.config.downloadDir, "Sintel.2010.mkv");
    await fs.mkdir(box.config.downloadDir, { recursive: true });
    job.partFile = `${job.destination}.aaaaaaaa.part`;
    await fs.writeFile(job.partFile, "partial");
    await store.write(job);

    expect(effectiveState(job)).toBe("interrupted");
    const cancelled = await cancelDownload(store, job.id, true);
    expect(cancelled.state).toBe("cancelled");
    await expect(fs.stat(job.partFile as string)).rejects.toThrow();
  });

  it("leaves a finished download and its file untouched", async () => {
    const { box, store } = await setup();
    const done = await runWorker(box.config, store, (await store.create(spec)).id, fast);
    const after = await cancelDownload(store, done.id, true);
    expect(after.state).toBe("completed");
    expect(await fs.readFile(done.destination as string)).toEqual(MOVIE);
  });
});

describe("safeFileName", () => {
  it.each([
    ["Sintel.2010.mkv", "Sintel.2010.mkv"],
    ["dir/inner/Sintel.mkv", "Sintel.mkv"],
    ["..\\..\\evil.mkv", "evil.mkv"],
    ['a<b>:"c"|?*.mkv', "a_b___c____.mkv"],
    ["..hidden.mkv ", "hidden.mkv"],
    ["line\nbreak.mkv", "line_break.mkv"],
    ["...", "fallback.bin"],
    ["", "fallback.bin"],
  ])("makes %j into %j", (name, expected) => {
    expect(safeFileName(name, "fallback.bin")).toBe(expected);
  });
});

describe("JobStore", () => {
  it("takes many writes of one job at the same moment", async () => {
    const { store } = await setup();
    const job = await store.create(spec);
    await Promise.all(
      Array.from({ length: 50 }, (_, index) => {
        job.downloadedBytes = index;
        return store.write(job);
      }),
    );
    expect((await store.read(job.id))?.downloadedBytes).toBe(49);
    expect((await fs.readdir(store.dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("reads nothing for an id that is not a job id", async () => {
    const { store } = await setup();
    expect(await store.read("../../etc/passwd")).toBeNull();
    expect(await store.list()).toEqual([]);
  });
});
