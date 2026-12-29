import type { ContentType } from "./cinemeta.js";
import { addonBaseUrl, type Config } from "./config.js";
import { StremioMcpError } from "./errors.js";
import { type FetchLike, fetchJson, safeOrigin } from "./http.js";
import { type RawStream, type TorrentStream, toTorrentStream } from "./streams.js";

interface Manifest {
  id?: unknown;
  name?: unknown;
  resources?: unknown;
  types?: unknown;
  idPrefixes?: unknown;
}

export interface Addon {
  /** The manifest's name, or the addon's host when the manifest is unreadable. */
  name: string;
  /** Never shown: an addon's configuration token lives in this URL's path. */
  baseUrl: string;
  manifest: Manifest | null;
}

/** Whether asking this addon for streams of this title is worth a request. */
export function supportsStreams(manifest: Manifest | null, type: ContentType, id: string): boolean {
  if (!manifest) return true;
  const resources = Array.isArray(manifest.resources) ? manifest.resources : [];
  const stream = resources.find(
    (resource) =>
      resource === "stream" ||
      (typeof resource === "object" &&
        resource !== null &&
        (resource as { name?: unknown }).name === "stream"),
  );
  if (stream === undefined) return false;
  const scoped = typeof stream === "object" && stream !== null ? (stream as Manifest) : {};
  const types = Array.isArray(scoped.types) ? scoped.types : manifest.types;
  if (Array.isArray(types) && types.length > 0 && !types.includes(type)) return false;
  const prefixes = Array.isArray(scoped.idPrefixes) ? scoped.idPrefixes : manifest.idPrefixes;
  if (Array.isArray(prefixes) && prefixes.length > 0) {
    return prefixes.some((prefix) => typeof prefix === "string" && id.startsWith(prefix));
  }
  return true;
}

function addonName(manifest: Manifest | null, baseUrl: string): string {
  return typeof manifest?.name === "string" && manifest.name.trim() !== ""
    ? manifest.name
    : new URL(baseUrl).host;
}

async function fromManifestUrl(
  config: Config,
  baseUrl: string,
  fetchImpl?: FetchLike,
): Promise<Addon> {
  let manifest: Manifest | null = null;
  try {
    manifest = await fetchJson<Manifest>(`${baseUrl}/manifest.json`, {
      timeoutMs: config.requestTimeoutMs,
      fetchImpl,
    });
  } catch {
    // An addon whose manifest is down may still answer stream requests.
  }
  return { name: addonName(manifest, baseUrl), baseUrl, manifest };
}

async function fromAccount(
  config: Config,
  authKey: string,
  fetchImpl?: FetchLike,
): Promise<Addon[]> {
  const payload = await fetchJson<{ result?: { addons?: unknown }; error?: { message?: unknown } }>(
    `${config.apiUrl}/api/addonCollectionGet`,
    {
      method: "POST",
      body: { type: "AddonCollectionGet", authKey, update: true },
      timeoutMs: config.requestTimeoutMs,
      fetchImpl,
      what: "the Stremio account API",
    },
  );
  if (payload.error) {
    throw new StremioMcpError(
      "config",
      "the Stremio account API refused STREMIO_AUTH_KEY",
      "The key may have expired. Read a new one from web.stremio.com, or list addons in STREMIO_ADDONS instead.",
    );
  }
  const addons = Array.isArray(payload.result?.addons) ? payload.result.addons : [];
  const resolved: Addon[] = [];
  for (const entry of addons as { transportUrl?: unknown; manifest?: Manifest }[]) {
    if (typeof entry.transportUrl !== "string") continue;
    let baseUrl: string;
    try {
      baseUrl = addonBaseUrl(entry.transportUrl);
    } catch {
      continue;
    }
    const manifest = entry.manifest ?? null;
    resolved.push({ name: addonName(manifest, baseUrl), baseUrl, manifest });
  }
  return resolved;
}

/**
 * Every addon the server may ask for streams: the ones listed in
 * STREMIO_ADDONS, then the ones installed on the account when a key is set.
 */
export async function resolveAddons(config: Config, fetchImpl?: FetchLike): Promise<Addon[]> {
  if (config.addonUrls.length === 0 && config.authKey === undefined) {
    throw new StremioMcpError(
      "config",
      "no stream addons are configured",
      "Set STREMIO_ADDONS to one or more addon manifest URLs, or STREMIO_AUTH_KEY to use the addons installed on your Stremio account.",
    );
  }
  const listed = await Promise.all(
    config.addonUrls.map((baseUrl) => fromManifestUrl(config, baseUrl, fetchImpl)),
  );
  const account =
    config.authKey === undefined ? [] : await fromAccount(config, config.authKey, fetchImpl);
  const seen = new Set<string>();
  return [...listed, ...account].filter((addon) => {
    if (seen.has(addon.baseUrl)) return false;
    seen.add(addon.baseUrl);
    return true;
  });
}

/** The addon's video id: the IMDb id, with `:season:episode` for a series. */
export function videoId(id: string, type: ContentType, season?: number, episode?: number): string {
  if (type !== "series") return id;
  if (season === undefined || episode === undefined) {
    throw new StremioMcpError("invalid_input", "a series needs both season and episode");
  }
  return `${id}:${season}:${episode}`;
}

export interface StreamLookup {
  /** Torrent streams from every addon, in addon order, uncut. */
  streams: TorrentStream[];
  /** Addons that were asked. */
  asked: string[];
  /** Addons that failed, with a reason that names no URL path. */
  failed: { addon: string; reason: string }[];
  /** Streams that are not torrents (direct links and the like); they are never returned. */
  skipped: number;
}

export async function findStreams(
  config: Config,
  addons: Addon[],
  type: ContentType,
  id: string,
  fetchImpl?: FetchLike,
): Promise<StreamLookup> {
  const imdbId = id.split(":")[0] ?? id;
  const providers = addons.filter((addon) => supportsStreams(addon.manifest, type, imdbId));
  const lookup: StreamLookup = { streams: [], asked: [], failed: [], skipped: 0 };

  const answers = await Promise.all(
    providers.map(async (addon) => {
      try {
        const payload = await fetchJson<{ streams?: unknown }>(
          `${addon.baseUrl}/stream/${type}/${encodeURIComponent(id)}.json`,
          { timeoutMs: config.requestTimeoutMs, fetchImpl, what: safeOrigin(addon.baseUrl) },
        );
        const streams: unknown[] = Array.isArray(payload.streams) ? payload.streams : [];
        return { addon, streams, error: null };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "request failed";
        return { addon, streams: null, error: reason };
      }
    }),
  );

  for (const answer of answers) {
    lookup.asked.push(answer.addon.name);
    if (answer.streams === null) {
      lookup.failed.push({ addon: answer.addon.name, reason: answer.error });
      continue;
    }
    for (const raw of answer.streams as RawStream[]) {
      const stream =
        typeof raw === "object" && raw !== null ? toTorrentStream(answer.addon.name, raw) : null;
      if (stream) lookup.streams.push(stream);
      else lookup.skipped += 1;
    }
  }
  return lookup;
}
