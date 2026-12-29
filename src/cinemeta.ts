import type { Config } from "./config.js";
import { StremioMcpError } from "./errors.js";
import { type FetchLike, fetchJson, fetchJsonOrMissing } from "./http.js";

export type ContentType = "movie" | "series";

export interface Title {
  /** IMDb id, such as `tt0063350`. */
  id: string;
  name: string;
  type: ContentType;
  year: number | null;
}

interface CinemetaMeta {
  id?: unknown;
  imdb_id?: unknown;
  name?: unknown;
  type?: unknown;
  year?: unknown;
  releaseInfo?: unknown;
}

const IMDB_ID = /^tt\d{5,}$/;

export function isImdbId(value: string): boolean {
  return IMDB_ID.test(value);
}

function parseYear(meta: CinemetaMeta): number | null {
  for (const value of [meta.releaseInfo, meta.year]) {
    const match = /\d{4}/.exec(typeof value === "number" ? String(value) : String(value ?? ""));
    if (match) return Number(match[0]);
  }
  return null;
}

function toTitle(meta: CinemetaMeta, type: ContentType): Title | null {
  const id = typeof meta.id === "string" ? meta.id : meta.imdb_id;
  if (typeof id !== "string" || !isImdbId(id) || typeof meta.name !== "string") return null;
  return { id, name: meta.name, type, year: parseYear(meta) };
}

/** Titles that match a name, in the catalog's own (popularity) order. */
export async function searchTitles(
  config: Config,
  query: string,
  type: ContentType,
  limit: number,
  fetchImpl?: FetchLike,
): Promise<Title[]> {
  const url = `${config.cinemetaUrl}/catalog/${type}/top/search=${encodeURIComponent(query)}.json`;
  const payload = await fetchJson<{ metas?: unknown }>(url, {
    timeoutMs: config.requestTimeoutMs,
    fetchImpl,
    what: "the Cinemeta catalog",
  });
  if (!Array.isArray(payload.metas)) {
    throw new StremioMcpError("upstream", "the Cinemeta catalog returned no result list");
  }
  return (payload.metas as CinemetaMeta[])
    .map((meta) => toTitle(meta, type))
    .filter((title): title is Title => title !== null)
    .slice(0, limit);
}

/** One title by IMDb id; null when the catalog does not know it. */
export async function getTitle(
  config: Config,
  id: string,
  type: ContentType,
  fetchImpl?: FetchLike,
): Promise<Title | null> {
  const url = `${config.cinemetaUrl}/meta/${type}/${encodeURIComponent(id)}.json`;
  const payload = await fetchJsonOrMissing<{ meta?: CinemetaMeta }>(url, {
    timeoutMs: config.requestTimeoutMs,
    fetchImpl,
    what: "the Cinemeta catalog",
  });
  return payload?.meta ? toTitle({ ...payload.meta, id }, type) : null;
}

export function normalizeName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export type TitleResolution =
  { kind: "match"; title: Title } | { kind: "ambiguous"; candidates: Title[] } | { kind: "none" };

/**
 * Picks the one title a name means. A name several titles share (a remake, a
 * sequel with the same name) is never guessed: the candidates come back, with
 * their years, for the caller to choose.
 */
export function resolveTitle(results: Title[], query: string, year?: number): TitleResolution {
  const pool = year === undefined ? results : results.filter((title) => title.year === year);
  if (pool.length === 0) return { kind: "none" };
  const wanted = normalizeName(query);
  const exact = pool.filter((title) => normalizeName(title.name) === wanted);
  if (exact.length === 1 && exact[0]) return { kind: "match", title: exact[0] };
  if (exact.length === 0 && pool.length === 1 && pool[0]) return { kind: "match", title: pool[0] };
  return { kind: "ambiguous", candidates: (exact.length > 0 ? exact : pool).slice(0, 8) };
}

export interface Episode {
  /** Video id, such as `tt0903747:1:2`. */
  id: string;
  /** Null for a video that is not an episode; 0 for a special. */
  season: number | null;
  episode: number | null;
  name: string | null;
  /** Release time in milliseconds; null when the catalog gives none. */
  released: number | null;
}

export interface Series {
  id: string;
  name: string;
  /** The catalog's own word, such as `Ended` or `Continuing`. */
  status: string | null;
  /** In viewing order: seasons ascending, specials (season 0) last. */
  episodes: Episode[];
}

interface CinemetaVideo {
  id?: unknown;
  season?: unknown;
  episode?: unknown;
  number?: unknown;
  name?: unknown;
  title?: unknown;
  released?: unknown;
  firstAired?: unknown;
}

function wholeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function timestamp(value: unknown): number | null {
  if (typeof value !== "string" || value === "") return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function toEpisode(video: CinemetaVideo): Episode | null {
  if (typeof video.id !== "string" || video.id === "") return null;
  const season = wholeNumber(video.season);
  const episode = wholeNumber(video.episode) ?? wholeNumber(video.number);
  const numbered = season !== null && episode !== null;
  return {
    id: video.id,
    season: numbered ? season : null,
    episode: numbered ? episode : null,
    name: text(video.name) ?? text(video.title),
    released: timestamp(video.released) ?? timestamp(video.firstAired),
  };
}

function toEpisodes(videos: unknown): Episode[] {
  if (!Array.isArray(videos)) return [];
  return (videos as (CinemetaVideo | null)[])
    .map((video) => (video ? toEpisode(video) : null))
    .filter((episode): episode is Episode => episode !== null);
}

const LAST = Number.MAX_SAFE_INTEGER;
const FIRST = Number.MIN_SAFE_INTEGER;

/** Seasons ascending with specials last, then episode number: the order Stremio lists them in. */
function viewingOrder(episodes: Episode[]): Episode[] {
  const seasonRank = (episode: Episode) =>
    episode.season === null ? LAST : episode.season === 0 ? LAST - 1 : episode.season;
  return [...episodes].sort(
    (a, b) => seasonRank(a) - seasonRank(b) || (a.episode ?? LAST) - (b.episode ?? LAST),
  );
}

/**
 * The order Stremio numbers a title's watched flags in: season (specials
 * first), episode, release time. It differs from the viewing order, so the
 * flags are read against this list and nothing else.
 */
export function watchedOrder(episodes: Episode[]): Episode[] {
  return [...episodes].sort(
    (a, b) =>
      (a.season ?? FIRST) - (b.season ?? FIRST) ||
      (a.episode ?? FIRST) - (b.episode ?? FIRST) ||
      (a.released ?? FIRST) - (b.released ?? FIRST),
  );
}

/** A series with its whole episode list; null when the catalog does not know the id. */
export async function getSeries(
  config: Config,
  id: string,
  fetchImpl?: FetchLike,
): Promise<Series | null> {
  const url = `${config.cinemetaUrl}/meta/series/${encodeURIComponent(id)}.json`;
  const payload = await fetchJsonOrMissing<{
    meta?: { name?: unknown; status?: unknown; videos?: unknown };
  }>(url, { timeoutMs: config.requestTimeoutMs, fetchImpl, what: "the Cinemeta catalog" });
  const meta = payload?.meta;
  if (!meta || typeof meta.name !== "string") return null;
  return {
    id,
    name: meta.name,
    status: text(meta.status),
    episodes: viewingOrder(toEpisodes(meta.videos)),
  };
}

export type EpisodeFeed = "last-videos" | "calendar-videos";

const FEED_EXTRA: Record<EpisodeFeed, string> = {
  "last-videos": "lastVideosIds",
  "calendar-videos": "calendarVideosIds",
};

/** The catalog takes this many series in one feed request. */
export const FEED_PAGE = 100;

export interface FeedSeries {
  id: string;
  name: string;
  episodes: Episode[];
}

/**
 * The newest episodes (`last-videos`) or the episodes around today
 * (`calendar-videos`) of many series at once. A feed carries a few episodes a
 * series, never its whole list.
 */
export async function episodeFeed(
  config: Config,
  feed: EpisodeFeed,
  ids: string[],
  fetchImpl?: FetchLike,
): Promise<FeedSeries[]> {
  const found: FeedSeries[] = [];
  for (let start = 0; start < ids.length; start += FEED_PAGE) {
    const page = ids
      .slice(start, start + FEED_PAGE)
      .map(encodeURIComponent)
      .join(",");
    const url = `${config.cinemetaUrl}/catalog/series/${feed}/${FEED_EXTRA[feed]}=${page}.json`;
    const payload = await fetchJson<{ metasDetailed?: unknown }>(url, {
      timeoutMs: config.requestTimeoutMs,
      fetchImpl,
      what: "the Cinemeta catalog",
    });
    if (!Array.isArray(payload.metasDetailed)) {
      throw new StremioMcpError("upstream", "the Cinemeta catalog returned no episode feed");
    }
    for (const meta of payload.metasDetailed as ({
      id?: unknown;
      name?: unknown;
      videos?: unknown;
    } | null)[]) {
      if (!meta || typeof meta.id !== "string" || typeof meta.name !== "string") continue;
      found.push({ id: meta.id, name: meta.name, episodes: toEpisodes(meta.videos) });
    }
  }
  return found;
}

export type CatalogList = "popular" | "new" | "featured";

const CATALOG_ID: Record<CatalogList, string> = {
  popular: "top",
  new: "year",
  featured: "imdbRating",
};

/** The catalog answers this many titles a page. */
export const CATALOG_PAGE = 50;

export interface CatalogTitle extends Title {
  /** Place in the catalog page, counted from 0. */
  position: number;
  imdbRating: number | null;
  genres: string[];
  description: string | null;
}

export interface CatalogQuery {
  list: CatalogList;
  type: ContentType;
  /** A genre name, for `popular` and `featured`. */
  genre?: string | undefined;
  /** A release year, for `new`. */
  year?: number | undefined;
  skip: number;
}

export interface CatalogPage {
  titles: CatalogTitle[];
  /** Entries the catalog answered, the ones without an IMDb id included. */
  entries: number;
}

/** One page of a Cinemeta catalog, in the catalog's own order. */
export async function browseCatalog(
  config: Config,
  query: CatalogQuery,
  fetchImpl?: FetchLike,
): Promise<CatalogPage> {
  const extras: string[] = [];
  const genre = query.list === "new" ? String(query.year) : query.genre;
  if (genre !== undefined) extras.push(`genre=${encodeURIComponent(genre)}`);
  if (query.skip > 0) extras.push(`skip=${query.skip}`);
  const base = `${config.cinemetaUrl}/catalog/${query.type}/${CATALOG_ID[query.list]}`;
  const url = extras.length > 0 ? `${base}/${extras.join("&")}.json` : `${base}.json`;
  const payload = await fetchJson<{ metas?: unknown }>(url, {
    timeoutMs: config.requestTimeoutMs,
    fetchImpl,
    what: "the Cinemeta catalog",
  });
  if (!Array.isArray(payload.metas)) {
    throw new StremioMcpError("upstream", "the Cinemeta catalog returned no title list");
  }
  const metas = payload.metas as ((CinemetaMeta & Record<string, unknown>) | null)[];
  const titles: CatalogTitle[] = [];
  for (const [position, meta] of metas.entries()) {
    const title = meta ? toTitle(meta, query.type) : null;
    if (!meta || !title) continue;
    const rating = Number(meta.imdbRating);
    const genres = Array.isArray(meta.genres) ? meta.genres : meta.genre;
    titles.push({
      ...title,
      position,
      imdbRating: meta.imdbRating !== "" && Number.isFinite(rating) && rating > 0 ? rating : null,
      genres: Array.isArray(genres) ? genres.filter((g): g is string => typeof g === "string") : [],
      description: text(meta.description),
    });
  }
  return { titles, entries: metas.length };
}
