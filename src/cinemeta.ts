import type { Config } from "./config.js";
import { StremioMcpError } from "./errors.js";
import { type FetchLike, fetchJson } from "./http.js";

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
  const payload = await fetchJson<{ meta?: CinemetaMeta }>(url, {
    timeoutMs: config.requestTimeoutMs,
    fetchImpl,
    what: "the Cinemeta catalog",
  });
  return payload.meta ? toTitle({ ...payload.meta, id }, type) : null;
}

function normalizeName(name: string): string {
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
