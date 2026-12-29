import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/*
 * A download's life:
 *
 * | State        | Meaning                                                    |
 * |--------------|------------------------------------------------------------|
 * | queued       | the job file exists; its worker has not started yet        |
 * | connecting   | the worker waits for the torrent's metadata                |
 * | downloading  | bytes are arriving in the `.part` file                     |
 * | completed    | the file sits in the download directory under its name     |
 * | failed       | the worker gave up; `error` says why; the `.part` is kept   |
 * | cancelled    | a cancel request stopped it                                |
 * | interrupted  | the worker is gone without finishing (reboot, kill)        |
 *
 * `interrupted` is never written: it is what a reader reports for a job in one
 * of the first three states whose worker process no longer runs.
 */
export type JobState =
  "queued" | "connecting" | "downloading" | "completed" | "failed" | "cancelled" | "interrupted";

export const ACTIVE_STATES: readonly JobState[] = ["queued", "connecting", "downloading"];

export interface Job {
  id: string;
  infoHash: string;
  fileIdx: number | null;
  /** The title the download was asked for, when it came from a search. */
  title: string | null;
  sources: string[];
  state: JobState;
  fileName: string | null;
  destination: string | null;
  /** The file the bytes are appended to until the download is whole. */
  partFile: string | null;
  totalBytes: number | null;
  downloadedBytes: number;
  speedBps: number;
  /** Peers the engine is connected to, from the streaming server. */
  connectedPeers: number | null;
  error: string | null;
  pid: number | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CancelRequest {
  deletePartial: boolean;
}

const JOB_ID = /^dl_[0-9a-f]{12}$/;

export function isJobId(value: string): boolean {
  return JOB_ID.test(value);
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The state a reader reports: a live state whose worker is gone reads `interrupted`. */
export function effectiveState(job: Job): JobState {
  if (!ACTIVE_STATES.includes(job.state)) return job.state;
  if (job.pid === null) {
    // A queued job gets a moment for its worker to start and record its pid.
    return Date.now() - Date.parse(job.createdAt) > 30_000 ? "interrupted" : job.state;
  }
  return processAlive(job.pid) ? job.state : "interrupted";
}

export class JobStore {
  readonly dir: string;
  readonly logDir: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(stateDir: string) {
    this.dir = path.join(stateDir, "jobs");
    this.logDir = path.join(stateDir, "logs");
  }

  private jobPath(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  private cancelPath(id: string): string {
    return path.join(this.dir, `${id}.cancel`);
  }

  logPath(id: string): string {
    return path.join(this.logDir, `${id}.log`);
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.logDir, { recursive: true, mode: 0o700 });
  }

  async create(spec: Pick<Job, "infoHash" | "fileIdx" | "title" | "sources">): Promise<Job> {
    await this.init();
    const now = new Date().toISOString();
    const job: Job = {
      id: `dl_${randomBytes(6).toString("hex")}`,
      ...spec,
      state: "queued",
      fileName: null,
      destination: null,
      partFile: null,
      totalBytes: null,
      downloadedBytes: 0,
      speedBps: 0,
      connectedPeers: null,
      error: null,
      pid: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    await this.write(job);
    return job;
  }

  /**
   * Replaces the job file in one step, so a reader never sees half a file.
   * Writes from one process run one after another: a progress tick and a
   * state change may ask at the same moment.
   */
  write(job: Job): Promise<void> {
    const next = this.writes.then(async () => {
      job.updatedAt = new Date().toISOString();
      const target = this.jobPath(job.id);
      const temporary = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(job, null, 2), { mode: 0o600 });
      await fs.rename(temporary, target);
    });
    this.writes = next.catch(() => undefined);
    return next;
  }

  async read(id: string): Promise<Job | null> {
    if (!isJobId(id)) return null;
    try {
      return JSON.parse(await fs.readFile(this.jobPath(id), "utf8")) as Job;
    } catch {
      return null;
    }
  }

  /** Every job, newest first. */
  async list(): Promise<Job[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const jobs = await Promise.all(
      names
        .filter((name) => name.endsWith(".json"))
        .map((name) => this.read(name.slice(0, -".json".length))),
    );
    return jobs
      .filter((job): job is Job => job !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async requestCancel(id: string, request: CancelRequest): Promise<void> {
    await fs.writeFile(this.cancelPath(id), JSON.stringify(request), { mode: 0o600 });
  }

  async cancelRequest(id: string): Promise<CancelRequest | null> {
    try {
      return JSON.parse(await fs.readFile(this.cancelPath(id), "utf8")) as CancelRequest;
    } catch {
      return null;
    }
  }

  async clearCancel(id: string): Promise<void> {
    await fs.rm(this.cancelPath(id), { force: true });
  }
}
