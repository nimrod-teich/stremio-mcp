import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { StremioMcpError } from "../errors.js";
import { ACTIVE_STATES, effectiveState, type Job, type JobState, type JobStore } from "./store.js";

export interface DownloadSpec {
  infoHash: string;
  fileIdx: number | null;
  title: string | null;
  sources: string[];
}

/** Starts the process that runs one job. It must outlive the MCP server's own process. */
export type SpawnWorker = (store: JobStore, jobId: string) => Promise<void>;

/**
 * Starts the worker as a detached process of this same program, so a download
 * goes on after the MCP client closes its session. Its output goes to the
 * job's log file.
 */
export const spawnDetachedWorker: SpawnWorker = async (store, jobId) => {
  const entry = process.argv[1];
  if (!entry) throw new StremioMcpError("internal", "cannot find this program's entry file");
  const log = await fs.open(store.logPath(jobId), "a", 0o600);
  try {
    const child = spawn(process.execPath, [...process.execArgv, entry, "worker", jobId], {
      detached: true,
      stdio: ["ignore", log.fd, log.fd],
      windowsHide: true,
    });
    child.unref();
  } finally {
    await log.close();
  }
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(
  store: JobStore,
  id: string,
  done: (state: JobState) => boolean,
  timeoutMs: number,
): Promise<Job | null> {
  const deadline = Date.now() + timeoutMs;
  let job = await store.read(id);
  while (job && !done(effectiveState(job)) && Date.now() < deadline) {
    await sleep(150);
    job = await store.read(id);
  }
  return job;
}

export interface StartResult {
  job: Job;
  /** True when a running download of the same file was found and returned. */
  reused: boolean;
}

/**
 * Starts a download, or returns the one already running for the same torrent
 * file. It waits a few seconds so the answer usually carries the file's name
 * and size; the download itself runs on in the worker.
 */
export async function startDownload(
  store: JobStore,
  spec: DownloadSpec,
  spawnWorker: SpawnWorker = spawnDetachedWorker,
  settleMs = 6000,
): Promise<StartResult> {
  const running = (await store.list()).find(
    (job) =>
      job.infoHash === spec.infoHash &&
      ACTIVE_STATES.includes(effectiveState(job)) &&
      (spec.fileIdx === null || job.fileIdx === null || job.fileIdx === spec.fileIdx),
  );
  if (running) return { job: running, reused: true };

  const created = await store.create(spec);
  await spawnWorker(store, created.id);
  const settled = await waitFor(
    store,
    created.id,
    (state) => state !== "queued" && state !== "connecting",
    settleMs,
  );
  return { job: settled ?? created, reused: false };
}

/**
 * Stops a download. A running worker sees the request on its next tick; a job
 * whose worker is already gone is marked cancelled here.
 */
export async function cancelDownload(
  store: JobStore,
  id: string,
  deletePartial: boolean,
  waitMs = 8000,
): Promise<Job> {
  const job = await store.read(id);
  if (!job) throw new StremioMcpError("not_found", `no download job ${id}`);
  const state = effectiveState(job);

  if (state === "interrupted") {
    if (deletePartial && job.partFile) {
      await fs.rm(job.partFile, { force: true });
    }
    job.state = "cancelled";
    job.speedBps = 0;
    await store.write(job);
    return job;
  }
  if (!ACTIVE_STATES.includes(state)) return job;

  await store.requestCancel(id, { deletePartial });
  const stopped = await waitFor(store, id, (current) => !ACTIVE_STATES.includes(current), waitMs);
  return stopped ?? job;
}

export interface JobView {
  job_id: string;
  state: JobState;
  title: string | null;
  info_hash: string;
  file_name: string | null;
  destination: string | null;
  total_bytes: number | null;
  downloaded_bytes: number;
  percent: number | null;
  speed_bytes_per_second: number;
  eta_seconds: number | null;
  connected_peers: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export function viewJob(job: Job): JobView {
  const state = effectiveState(job);
  const live = state === "downloading";
  const remaining = job.totalBytes === null ? null : job.totalBytes - job.downloadedBytes;
  return {
    job_id: job.id,
    state,
    title: job.title,
    info_hash: job.infoHash,
    file_name: job.fileName,
    destination: job.destination,
    total_bytes: job.totalBytes,
    downloaded_bytes: job.downloadedBytes,
    percent:
      job.totalBytes === null || job.totalBytes === 0
        ? null
        : Math.floor((job.downloadedBytes * 1000) / job.totalBytes) / 10,
    speed_bytes_per_second: live ? job.speedBps : 0,
    eta_seconds:
      live && remaining !== null && job.speedBps > 0 ? Math.ceil(remaining / job.speedBps) : null,
    connected_peers: live ? job.connectedPeers : null,
    error: job.error,
    created_at: job.createdAt,
    updated_at: job.updatedAt,
    completed_at: job.completedAt,
  };
}
