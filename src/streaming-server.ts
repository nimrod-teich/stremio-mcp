import type { Config } from "./config.js";
import { StremioMcpError } from "./errors.js";
import { type FetchLike, fetchJson } from "./http.js";

export interface TorrentFile {
  name: string;
  path: string;
  length: number;
}

export interface EngineStats {
  infoHash: string;
  name: string | null;
  /** Peers the engine is connected to now. */
  peers: number;
  downloadSpeed: number;
  files: TorrentFile[];
}

export interface FileStats extends EngineStats {
  /** Share of the file's pieces the engine holds, 0 to 1. */
  streamProgress: number | null;
}

const VIDEO_FILE = /\.(mkv|mp4|avi|mov|m4v|webm|ts|wmv|mpg|mpeg|flv)$/i;

/** The streaming server's peer search bounds, as the Stremio clients send them. */
const PEER_SEARCH = { min: 40, max: 200 } as const;

function unreachable(): StremioMcpError {
  return new StremioMcpError(
    "server_unreachable",
    "Stremio's streaming server is not answering",
    "Start the Stremio desktop app (or Stremio Service) and check STREMIO_SERVER_URL.",
  );
}

function toEngineStats(raw: unknown): EngineStats | null {
  if (typeof raw !== "object" || raw === null) return null;
  const stats = raw as Record<string, unknown>;
  if (typeof stats.infoHash !== "string") return null;
  const files = Array.isArray(stats.files) ? stats.files : [];
  return {
    infoHash: stats.infoHash.toLowerCase(),
    name: typeof stats.name === "string" ? stats.name : null,
    peers: typeof stats.peers === "number" ? stats.peers : 0,
    downloadSpeed: typeof stats.downloadSpeed === "number" ? stats.downloadSpeed : 0,
    files: files
      .filter((file): file is Record<string, unknown> => typeof file === "object" && file !== null)
      .map((file) => ({
        name: typeof file.name === "string" ? file.name : "",
        path: typeof file.path === "string" ? file.path : "",
        length: typeof file.length === "number" ? file.length : 0,
      })),
  };
}

/** The file a stream means: the addon's index, or the largest video file in the torrent. */
export function pickFile(files: TorrentFile[], fileIdx: number | null): number {
  if (fileIdx !== null) {
    if (!files[fileIdx]) {
      throw new StremioMcpError("not_found", `the torrent has no file at index ${fileIdx}`);
    }
    return fileIdx;
  }
  let best = -1;
  const videos = files.some((file) => VIDEO_FILE.test(file.name));
  files.forEach((file, index) => {
    if (videos && !VIDEO_FILE.test(file.name)) return;
    if (best === -1 || file.length > (files[best]?.length ?? 0)) best = index;
  });
  if (best === -1) throw new StremioMcpError("not_found", "the torrent holds no files");
  return best;
}

export class StreamingServer {
  private readonly config: Config;
  private readonly fetchImpl: FetchLike | undefined;

  constructor(config: Config, fetchImpl?: FetchLike) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  private async request<T>(path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    try {
      return await fetchJson<T>(`${this.config.serverUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        body,
        timeoutMs: timeoutMs ?? this.config.requestTimeoutMs,
        fetchImpl: this.fetchImpl,
        what: "Stremio's streaming server",
      });
    } catch (error) {
      if (error instanceof StremioMcpError && /could not be reached/.test(error.message)) {
        throw unreachable();
      }
      throw error;
    }
  }

  /** The server's settings values: version, cache size and the like. */
  async settings(): Promise<Record<string, unknown>> {
    const payload = await this.request<{ values?: Record<string, unknown> }>("/settings");
    return payload.values ?? {};
  }

  /** Every torrent engine the server runs now. */
  async engines(): Promise<EngineStats[]> {
    const payload = await this.request<Record<string, unknown>>("/stats.json");
    return Object.values(payload ?? {})
      .map(toEngineStats)
      .filter((stats): stats is EngineStats => stats !== null);
  }

  /**
   * Starts (or joins) the torrent's engine and waits for its metadata. The
   * torrent's own DHT source is always searched; an addon's trackers are added.
   */
  async createEngine(
    infoHash: string,
    sources: string[],
    timeoutMs = 90_000,
  ): Promise<EngineStats> {
    const all = [...new Set([`dht:${infoHash}`, ...sources])];
    const stats = toEngineStats(
      await this.request(
        `/${infoHash}/create`,
        { peerSearch: { sources: all, ...PEER_SEARCH } },
        timeoutMs,
      ),
    );
    if (!stats || stats.files.length === 0) {
      throw new StremioMcpError(
        "upstream",
        "the streaming server found no metadata for this torrent",
        "The torrent may have no reachable peers. Try another stream.",
      );
    }
    return stats;
  }

  async fileStats(infoHash: string, fileIdx: number): Promise<FileStats | null> {
    const raw = await this.request<Record<string, unknown> | null>(
      `/${infoHash}/${fileIdx}/stats.json`,
    );
    const stats = toEngineStats(raw);
    if (!stats || !raw) return null;
    return {
      ...stats,
      streamProgress: typeof raw.streamProgress === "number" ? raw.streamProgress : null,
    };
  }

  /** The URL that serves a torrent file's bytes. It accepts a Range header. */
  fileUrl(infoHash: string, fileIdx: number): string {
    return `${this.config.serverUrl}/${infoHash}/${fileIdx}`;
  }
}
