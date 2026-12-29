import fs from "node:fs/promises";
import path from "node:path";
import type { Config } from "../config.js";
import { describeError, StremioMcpError } from "../errors.js";
import type { FetchLike } from "../http.js";
import { pickFile, StreamingServer } from "../streaming-server.js";
import type { Job, JobStore } from "./store.js";

export interface WorkerOptions {
  fetchImpl?: FetchLike;
  /** How often progress is recorded and a cancel request is looked for. */
  tickMs?: number;
  /** Waits between attempts after a dropped connection; its length is the retry limit. */
  retryDelaysMs?: number[];
}

/** Free space the disk keeps beyond the file itself. */
const DISK_MARGIN_BYTES = 256 * 1024 ** 2;

const SPEED_WINDOW_MS = 15_000;

const RESERVED_CHARS = new Set('<>:"/\\|?*');

/**
 * A file name from torrent metadata, made safe to create inside one
 * directory: no separators, no control characters, no leading dots.
 */
export function safeFileName(name: string, fallback: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = Array.from(base, (char) =>
    RESERVED_CHARS.has(char) || (char.codePointAt(0) ?? 0) < 0x20 ? "_" : char,
  )
    .join("")
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "")
    .slice(0, 200);
  return cleaned === "" ? fallback : cleaned;
}

async function sizeOf(file: string): Promise<number | null> {
  try {
    return (await fs.stat(file)).size;
  } catch {
    return null;
  }
}

/**
 * Where the file lands. A different file that already holds the name is left
 * alone: this download takes the name with the torrent's short hash in it.
 */
async function destinationFor(
  downloadDir: string,
  fileName: string,
  totalBytes: number,
  infoHash: string,
): Promise<string> {
  const direct = path.join(downloadDir, fileName);
  if (path.dirname(direct) !== downloadDir) {
    throw new StremioMcpError("internal", "the file name escapes the download directory");
  }
  const existing = await sizeOf(direct);
  if (existing === null || existing === totalBytes) return direct;
  const extension = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  return path.join(downloadDir, `${stem}.${infoHash.slice(0, 8)}${extension}`);
}

async function assertFreeSpace(dir: string, neededBytes: number): Promise<void> {
  const stats = await fs.statfs(dir);
  const free = Number(stats.bavail) * Number(stats.bsize);
  if (free < neededBytes + DISK_MARGIN_BYTES) {
    const gib = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
    throw new StremioMcpError(
      "disk",
      `not enough free space: the file needs ${gib(neededBytes)} GiB and ${gib(free)} GiB is free`,
      "Free some space or point STREMIO_MCP_DOWNLOAD_DIR at another disk.",
    );
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type StopReason = "cancel" | "stall";

/**
 * Runs one download to its end: asks the streaming server for the torrent,
 * copies the file's bytes to a `.part` file, and renames it when whole. It
 * resumes a `.part` file an earlier run left, and records progress in the job
 * file on every tick.
 */
export async function runWorker(
  config: Config,
  store: JobStore,
  jobId: string,
  options: WorkerOptions = {},
): Promise<Job> {
  const loaded = await store.read(jobId);
  if (!loaded) throw new StremioMcpError("not_found", `no download job ${jobId}`);
  const job: Job = loaded;
  const tickMs = options.tickMs ?? 1000;
  const retryDelaysMs = options.retryDelaysMs ?? [2000, 5000, 10_000, 20_000, 30_000];
  const server = new StreamingServer(config, options.fetchImpl);
  const fetchImpl = options.fetchImpl ?? fetch;

  const finish = async (state: Job["state"], error: string | null = null): Promise<Job> => {
    job.state = state;
    job.error = error;
    job.speedBps = 0;
    if (state === "completed") job.completedAt = new Date().toISOString();
    await store.write(job);
    await store.clearCancel(job.id);
    return job;
  };

  let partFile: string | null = null;
  const cancelled = async (): Promise<Job> => {
    const request = await store.cancelRequest(job.id);
    if (request?.deletePartial && partFile) await fs.rm(partFile, { force: true });
    return finish("cancelled");
  };

  try {
    job.pid = process.pid;
    job.state = "connecting";
    await store.write(job);

    const engine = await server.createEngine(job.infoHash, job.sources);
    if (await store.cancelRequest(job.id)) return await cancelled();

    const fileIdx = pickFile(engine.files, job.fileIdx);
    const file = engine.files[fileIdx];
    if (!file || file.length <= 0) {
      throw new StremioMcpError("not_found", "the torrent's file has no length");
    }
    const totalBytes = file.length;
    const fileName = safeFileName(file.name || file.path, `${job.infoHash}.bin`);

    await fs.mkdir(config.downloadDir, { recursive: true });
    const destination = await destinationFor(
      config.downloadDir,
      fileName,
      totalBytes,
      job.infoHash,
    );
    // The partial file is this torrent's alone: another torrent with the same file name never resumes it.
    partFile = path.join(config.downloadDir, `${fileName}.${job.infoHash.slice(0, 8)}.part`);

    job.fileIdx = fileIdx;
    job.fileName = path.basename(destination);
    job.destination = destination;
    job.partFile = partFile;
    job.totalBytes = totalBytes;

    if ((await sizeOf(destination)) === totalBytes) {
      job.downloadedBytes = totalBytes;
      return await finish("completed");
    }

    let have = (await sizeOf(partFile)) ?? 0;
    if (have > totalBytes) {
      await fs.rm(partFile, { force: true });
      have = 0;
    }
    await assertFreeSpace(config.downloadDir, totalBytes - have);

    job.downloadedBytes = have;
    job.state = "downloading";
    await store.write(job);

    let failures = 0;
    while (have < totalBytes) {
      const controller = new AbortController();
      let stop: StopReason | null = null;
      let lastByteAt = Date.now();
      // Bytes arrive in bursts, one torrent piece at a time: speed is an average over a window.
      const samples: { at: number; bytes: number }[] = [{ at: Date.now(), bytes: have }];
      const startedWith = have;

      const ticker = setInterval(() => {
        void (async () => {
          const now = Date.now();
          job.downloadedBytes = have;
          samples.push({ at: now, bytes: have });
          while (samples.length > 2 && now - (samples[0]?.at ?? now) > SPEED_WINDOW_MS)
            samples.shift();
          const oldest = samples[0] ?? { at: now, bytes: have };
          job.speedBps = Math.round(((have - oldest.bytes) * 1000) / Math.max(1, now - oldest.at));
          try {
            job.connectedPeers = (await server.fileStats(job.infoHash, fileIdx))?.peers ?? null;
          } catch {
            // progress is still recorded when the stats read fails
          }
          await store.write(job).catch(() => undefined);
          if (stop === null && (await store.cancelRequest(job.id))) {
            stop = "cancel";
            controller.abort();
          } else if (stop === null && now - lastByteAt > config.stallTimeoutMs) {
            stop = "stall";
            controller.abort();
          }
        })();
      }, tickMs);

      let attemptError: unknown = null;
      try {
        const response = await fetchImpl(server.fileUrl(job.infoHash, fileIdx), {
          headers: { range: `bytes=${have}-` },
          signal: controller.signal,
        });
        if (response.status === 200 && have > 0) {
          // The server ignored the range and sends the file from its start.
          await fs.rm(partFile, { force: true });
          have = 0;
        } else if (response.status !== 206 && response.status !== 200) {
          await response.body?.cancel().catch(() => undefined);
          throw new StremioMcpError(
            "upstream",
            `the streaming server answered HTTP ${response.status} for the file`,
          );
        }
        if (!response.body) throw new StremioMcpError("upstream", "the file request has no body");

        const handle = await fs.open(partFile, have > 0 ? "a" : "w");
        try {
          for await (const chunk of response.body) {
            await handle.write(chunk);
            have += chunk.byteLength;
            lastByteAt = Date.now();
          }
        } finally {
          await handle.close();
        }
      } catch (error) {
        attemptError = error;
      } finally {
        clearInterval(ticker);
      }

      job.downloadedBytes = have;
      if ((stop as StopReason | null) === "cancel") return await cancelled();
      if ((stop as StopReason | null) === "stall") {
        throw new StremioMcpError(
          "stalled",
          `no data arrived for ${Math.round(config.stallTimeoutMs / 60_000)} minutes`,
          "The swarm may have no seeders left. The partial file is kept; start the download again to resume, or choose another stream.",
        );
      }
      if (have >= totalBytes) break;

      // The connection ended early. Progress resets the retry budget.
      failures = have > startedWith ? 1 : failures + 1;
      const delay = retryDelaysMs[failures - 1];
      if (delay === undefined) {
        const reason = attemptError
          ? describeError(attemptError).message
          : "the stream ended early";
        throw new StremioMcpError("upstream", `the download kept failing: ${reason}`);
      }
      await store.write(job);
      await sleep(delay);
      if (await store.cancelRequest(job.id)) return await cancelled();
    }

    if (have > totalBytes) {
      throw new StremioMcpError("internal", "more bytes arrived than the file holds");
    }
    await fs.rename(partFile, destination);
    return await finish("completed");
  } catch (error) {
    const described = describeError(error);
    const text = described.hint ? `${described.message}. ${described.hint}` : described.message;
    return await finish("failed", text);
  }
}
