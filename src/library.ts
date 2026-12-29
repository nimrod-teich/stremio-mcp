import type { Config } from "./config.js";
import { StremioMcpError } from "./errors.js";
import { type FetchLike, fetchJson } from "./http.js";
import { countWatched, parseWatchedField, type WatchedField } from "./watched.js";

/**
 * One row of the account's library. Stremio keeps one row a title, holding
 * its latest state: where playback stopped, how long it ran in total, and
 * which episodes are marked watched. It is not a log of plays.
 */
export interface LibraryItem {
  /** The catalog id; an IMDb id for a Cinemeta title. */
  id: string;
  name: string;
  /** `movie`, `series`, or whatever type the title's addon uses. */
  type: string;
  /** Not in the library: taken out of it, or only ever played. */
  removed: boolean;
  /** Kept for its watch state alone; the title was played without being added. */
  temp: boolean;
  /** When the account first held the row: when the title was added, or first played. */
  addedAt: number | null;
  modifiedAt: number;
  /**
   * The latest playback, mark-as-watched or dismissed notification. Stremio
   * also sets it when a row is created, so a title that was added and never
   * played carries the time it was added here.
   */
  lastWatched: number | null;
  /** Where playback stopped, in the video named by videoId. */
  timeOffsetMs: number;
  /** Length of the video named by videoId. */
  durationMs: number;
  /** Playback time across every video of the title. */
  overallTimeWatchedMs: number;
  /** Once per finished movie play; once per finished episode for a series. */
  timesWatched: number;
  /** The video last played or queued. */
  videoId: string | null;
  watched: WatchedField | null;
  /** Episodes marked watched; 0 for a title without episodes. */
  episodesWatched: number;
  /** New-episode notifications are off for this title. */
  muted: boolean;
  /** The title plays as one video although its type has episodes. */
  singleVideo: boolean;
  /** A live channel: it has no position to resume from and no episodes to follow. */
  live: boolean;
}

interface RawItem {
  _id?: unknown;
  name?: unknown;
  type?: unknown;
  removed?: unknown;
  temp?: unknown;
  _ctime?: unknown;
  _mtime?: unknown;
  state?: Record<string, unknown> | null;
  behaviorHints?: { defaultVideoId?: unknown; isLive?: unknown } | null;
}

function timestamp(value: unknown): number | null {
  if (typeof value !== "string" || value === "") return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function amount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function toItem(raw: RawItem | null): LibraryItem | null {
  if (!raw || typeof raw._id !== "string" || raw._id === "") return null;
  if (typeof raw.type !== "string" || raw.type === "") return null;
  // Stremio drops a row without a change time; so does this.
  const modifiedAt = timestamp(raw._mtime);
  if (modifiedAt === null) return null;
  const state = raw.state ?? {};
  const watched =
    typeof state.watched === "string" && state.watched !== ""
      ? parseWatchedField(state.watched)
      : null;
  return {
    id: raw._id,
    name: typeof raw.name === "string" && raw.name !== "" ? raw.name : raw._id,
    type: raw.type,
    removed: raw.removed === true,
    temp: raw.temp === true,
    addedAt: timestamp(raw._ctime),
    modifiedAt,
    lastWatched: timestamp(state.lastWatched),
    timeOffsetMs: amount(state.timeOffset),
    durationMs: amount(state.duration),
    overallTimeWatchedMs: Math.max(amount(state.overallTimeWatched), amount(state.timeWatched)),
    timesWatched: amount(state.timesWatched),
    videoId: typeof state.video_id === "string" && state.video_id !== "" ? state.video_id : null,
    watched,
    episodesWatched: watched ? countWatched(watched) : 0,
    muted: state.noNotif === true,
    singleVideo:
      typeof raw.behaviorHints?.defaultVideoId === "string" &&
      raw.behaviorHints.defaultVideoId !== "",
    // `tv` is the channel type of addons that predate the isLive hint.
    live: raw.behaviorHints?.isLive === true || raw.type === "tv",
  };
}

const NO_KEY_HINT =
  "This tool reads your Stremio account. Put the account key in STREMIO_AUTH_KEY; the README's Configuration section says where to find it.";

/** Every row of the account's library, the removed and the only-played ones included. */
export async function fetchLibrary(config: Config, fetchImpl?: FetchLike): Promise<LibraryItem[]> {
  if (!config.authKey) {
    throw new StremioMcpError("config", "STREMIO_AUTH_KEY is not set", NO_KEY_HINT);
  }
  const payload = await fetchJson<{ result?: unknown; error?: unknown }>(
    `${config.apiUrl}/api/datastoreGet`,
    {
      method: "POST",
      body: { authKey: config.authKey, collection: "libraryItem", ids: [], all: true },
      timeoutMs: config.requestTimeoutMs,
      fetchImpl,
      what: "the Stremio account API",
    },
  );
  if (payload.error) {
    throw new StremioMcpError(
      "config",
      "the Stremio account API refused STREMIO_AUTH_KEY",
      "The key may have expired, or its session was signed out. Read a new one from web.stremio.com.",
    );
  }
  if (!Array.isArray(payload.result)) {
    throw new StremioMcpError("upstream", "the Stremio account API returned no library");
  }
  return (payload.result as (RawItem | null)[])
    .map(toItem)
    .filter((item): item is LibraryItem => item !== null);
}

export function inLibrary(item: LibraryItem): boolean {
  return !item.removed && !item.temp;
}

/** Stremio queues the next episode by setting the position to 1 ms. */
const QUEUED_OFFSET_MS = 1;

/** The next episode is lined up and has not been played. */
export function isQueued(item: LibraryItem): boolean {
  return item.timeOffsetMs > 0 && item.timeOffsetMs <= QUEUED_OFFSET_MS;
}

export type WatchStatus = "in_progress" | "watched" | "stopped" | "not_started";

/**
 * - `in_progress`: there is a point to resume from, or a next episode queued.
 * - `watched`: finished at least once (a movie) or episodes watched (a
 *   series), with nothing left to resume. A series here may still have
 *   unwatched episodes: only its episode list says.
 * - `stopped`: played for a while, never finished, resume point cleared.
 * - `not_started`: no playback recorded.
 */
export function watchStatus(item: LibraryItem): WatchStatus {
  if (item.timeOffsetMs > 0) return "in_progress";
  if (item.timesWatched > 0 || item.episodesWatched > 0) return "watched";
  if (item.overallTimeWatchedMs > 0) return "stopped";
  return "not_started";
}

/**
 * When the title was last played; null when no playback is recorded, whatever
 * time the row carries from its creation.
 */
export function lastPlayed(item: LibraryItem): number | null {
  return watchStatus(item) === "not_started" ? null : item.lastWatched;
}

/** The rule of Stremio's own Continue Watching row. */
export function isInContinueWatching(item: LibraryItem): boolean {
  return (
    !item.live && item.type !== "other" && (!item.removed || item.temp) && item.timeOffsetMs > 0
  );
}

/** The rule Stremio follows new episodes by: series in the library, not muted. */
export function isFollowed(item: LibraryItem, includeMuted: boolean): boolean {
  return (
    item.type === "series" &&
    inLibrary(item) &&
    !item.singleVideo &&
    !item.live &&
    (includeMuted || !item.muted)
  );
}

/** Season and episode of a video id such as `tt0903747:2:5`; null for any other id. */
export function episodeOf(videoId: string): { season: number; episode: number } | null {
  const match = /:(\d{1,5}):(\d{1,5})$/.exec(videoId);
  return match ? { season: Number(match[1]), episode: Number(match[2]) } : null;
}

/** Percent of the current video played; null when nothing is being resumed. */
export function progressPercent(item: LibraryItem): number | null {
  if (item.timeOffsetMs <= QUEUED_OFFSET_MS || item.durationMs <= 0) return null;
  return Math.min(100, Math.round((item.timeOffsetMs / item.durationMs) * 1000) / 10);
}
