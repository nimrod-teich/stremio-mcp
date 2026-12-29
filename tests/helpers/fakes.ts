import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { type Config, loadConfig } from "../../src/config.js";

type Handler = (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  body: string,
) => void | Promise<void>;

export interface FakeServer {
  url: string;
  close: () => Promise<void>;
}

async function listen(handler: Handler): Promise<FakeServer> {
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      void Promise.resolve(handler(request, response, body)).catch(() => {
        response.statusCode = 500;
        response.end();
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function json(response: http.ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

export interface FakeTorrent {
  files: { name: string; path?: string; content: Buffer }[];
}

export interface FakeStremio extends FakeServer {
  /** Every body a create request carried, in order. */
  createBodies: unknown[];
  /** Every Range header a file request carried, in order. */
  ranges: (string | undefined)[];
  /** Close the next file response after this many bytes, once. */
  dropAfter: (bytes: number) => void;
  /** Send bytes this slowly: one chunk, then a pause in milliseconds. */
  setChunkDelay: (ms: number) => void;
}

/** A stand-in for Stremio's streaming server: settings, stats, create and ranged file bytes. */
export async function fakeStremio(torrents: Record<string, FakeTorrent>): Promise<FakeStremio> {
  const createBodies: unknown[] = [];
  const ranges: (string | undefined)[] = [];
  let dropAt: number | null = null;
  let chunkDelay = 0;

  const stats = (hash: string) => {
    const torrent = torrents[hash];
    if (!torrent) return null;
    return {
      infoHash: hash,
      name: "fixture",
      peers: 7,
      downloadSpeed: 1000,
      files: torrent.files.map((file) => ({
        name: file.name,
        path: file.path ?? file.name,
        length: file.content.length,
      })),
    };
  };

  const server = await listen(async (request, response, body) => {
    const url = new URL(request.url ?? "/", "http://fake");
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/settings") {
      return json(response, { values: { serverVersion: "4.20.0-fake", cacheSize: 2147483648 } });
    }
    if (url.pathname === "/stats.json") {
      return json(response, Object.fromEntries(Object.keys(torrents).map((h) => [h, stats(h)])));
    }
    const [hash, second, third] = parts;
    if (!hash) return json(response, {}, 404);
    if (second === "create") {
      createBodies.push(body ? JSON.parse(body) : null);
      return json(response, stats(hash) ?? { infoHash: hash, files: [] });
    }
    const torrent = torrents[hash];
    const file = torrent?.files[Number(second)];
    if (third === "stats.json") {
      return json(response, file ? { ...stats(hash), streamProgress: 0.5 } : null);
    }
    if (!file) return json(response, {}, 404);

    const range = request.headers.range;
    ranges.push(range);
    const start = range ? Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0) : 0;
    const slice = file.content.subarray(start);
    response.writeHead(range ? 206 : 200, {
      "content-type": "video/mp4",
      "content-length": slice.length,
      ...(range
        ? { "content-range": `bytes ${start}-${file.content.length - 1}/${file.content.length}` }
        : {}),
    });
    if (dropAt !== null) {
      const cut = dropAt;
      dropAt = null;
      // Give the bytes time to reach the client before the reset.
      response.write(slice.subarray(0, cut), () => setTimeout(() => response.destroy(), 60));
      return;
    }
    if (chunkDelay === 0) {
      response.end(slice);
      return;
    }
    for (let offset = 0; offset < slice.length && !response.destroyed; offset += 1024) {
      response.write(slice.subarray(offset, offset + 1024));
      await new Promise((resolve) => setTimeout(resolve, chunkDelay));
    }
    response.end();
  });

  return {
    ...server,
    createBodies,
    ranges,
    dropAfter: (bytes) => {
      dropAt = bytes;
    },
    setChunkDelay: (ms) => {
      chunkDelay = ms;
    },
  };
}

export interface FakeWebOptions {
  /** Cinemeta search results per query, lower-cased. */
  catalog?: Record<string, { id: string; name: string; releaseInfo?: string }[]>;
  /** Streams per video id, as an addon returns them. */
  streams?: Record<string, unknown[]>;
  /** Addon manifest; a secret path token is put in front of every addon route. */
  manifest?: unknown;
  /** Answer the addon's stream route with this status instead. */
  streamStatus?: number;
  /** The account's library rows, as the account API returns them. */
  library?: unknown[];
  /** Series with their whole episode list, by id, as the catalog's meta route returns them. */
  series?: Record<string, { name: string; status?: string; videos: unknown[] }>;
  /** Catalog pages by route, such as `movie/top` or `movie/top/genre=Comedy&skip=50`. */
  pages?: Record<string, unknown[]>;
}

export interface FakeWeb extends FakeServer {
  /** The addon's base URL, with a secret token in its path. */
  addonUrl: string;
  /** The secret token; it must never show up in a tool result. */
  token: string;
  requests: string[];
  /** Every body a library request carried, in order. */
  libraryBodies: unknown[];
  /** How many series each episode-feed request asked about, in order. */
  feedSizes: number[];
}

/** A stand-in for the Cinemeta catalog, the account API and one stream addon. */
export async function fakeWeb(options: FakeWebOptions = {}): Promise<FakeWeb> {
  const token = "secret-config-token-1a2b3c";
  const requests: string[] = [];
  const libraryBodies: unknown[] = [];
  const feedSizes: number[] = [];
  const server = await listen((request, response, body) => {
    const url = new URL(request.url ?? "/", "http://fake");
    const pathname = decodeURIComponent(url.pathname);
    requests.push(pathname);

    const search = /^\/catalog\/(movie|series)\/top\/search=(.+)\.json$/.exec(pathname);
    if (search?.[2]) {
      return json(response, { metas: options.catalog?.[search[2].toLowerCase()] ?? [] });
    }
    const meta = /^\/meta\/(movie|series)\/(tt\d+)\.json$/.exec(pathname);
    if (meta?.[2]) {
      const series = meta[1] === "series" ? options.series?.[meta[2]] : undefined;
      if (series) return json(response, { meta: { id: meta[2], ...series } });
      const known = Object.values(options.catalog ?? {})
        .flat()
        .find((entry) => entry.id === meta[2]);
      // The real catalog answers an id it does not know with HTTP 404.
      return known ? json(response, { meta: known }) : json(response, {}, 404);
    }
    const feed = /^\/catalog\/series\/(last-videos|calendar-videos)\/\w+=(.*)\.json$/.exec(
      pathname,
    );
    if (feed?.[1]) {
      const ids = (feed[2] ?? "").split(",").filter(Boolean);
      feedSizes.push(ids.length);
      const released = (video: unknown) => String((video as { released?: string }).released ?? "");
      return json(response, {
        metasDetailed: ids.map((id) => {
          const series = options.series?.[id];
          if (!series) return null;
          const videos = [...series.videos].sort((a, b) => released(a).localeCompare(released(b)));
          // The newest-episodes feed carries 20 a series; the calendar, the ones it has.
          return {
            id,
            name: series.name,
            videos: feed[1] === "last-videos" ? videos.slice(-20) : videos,
          };
        }),
      });
    }
    const page = /^\/catalog\/((?:movie|series)\/(?:top|year|imdbRating)(?:\/.+)?)\.json$/.exec(
      pathname,
    );
    if (page?.[1] && !page[1].includes("search=")) {
      return json(response, { metas: options.pages?.[page[1]] ?? [] });
    }
    if (pathname === "/api/datastoreGet") {
      const request = JSON.parse(body) as { authKey?: string };
      libraryBodies.push({ ...request, authKey: undefined });
      if (request.authKey !== "good-key") {
        return json(response, { error: { code: 1, message: "Session does not exist" } });
      }
      return json(response, { result: options.library ?? [] });
    }
    if (pathname === "/api/addonCollectionGet") {
      const { authKey } = JSON.parse(body) as { authKey?: string };
      if (authKey !== "good-key") return json(response, { error: { message: "bad key" } });
      return json(response, {
        result: {
          addons: [
            {
              transportUrl: `${server.url}/${token}/manifest.json`,
              manifest: options.manifest ?? defaultManifest,
            },
          ],
        },
      });
    }
    if (pathname === `/${token}/manifest.json`) {
      return json(response, options.manifest ?? defaultManifest);
    }
    const stream = new RegExp(`^/${token}/stream/(movie|series)/(.+)\\.json$`).exec(pathname);
    if (stream?.[2]) {
      if (options.streamStatus) return json(response, {}, options.streamStatus);
      return json(response, { streams: options.streams?.[stream[2]] ?? [] });
    }
    return json(response, {}, 404);
  });
  return {
    ...server,
    addonUrl: `${server.url}/${token}`,
    token,
    requests,
    libraryBodies,
    feedSizes,
  };
}

export const defaultManifest = {
  id: "org.example.fixture",
  name: "Fixture Addon",
  resources: ["stream"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
};

export function hash(char: string): string {
  return char.repeat(40);
}

export interface Sandbox {
  dir: string;
  config: Config;
  cleanup: () => Promise<void>;
}

/** A config that points every URL at the fakes and every path into one temp directory. */
export async function sandbox(env: Record<string, string>): Promise<Sandbox> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "stremio-mcp-test-")));
  const config = loadConfig({
    STREMIO_MCP_DOWNLOAD_DIR: path.join(dir, "downloads"),
    STREMIO_MCP_STATE_DIR: path.join(dir, "state"),
    STREMIO_MCP_REQUEST_TIMEOUT_MS: "3000",
    ...env,
  });
  return { dir, config, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

export async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!done(value)) {
    if (Date.now() > deadline) throw new Error(`timed out; last value ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
    value = await read();
  }
  return value;
}
