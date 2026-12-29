import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  browseCatalog,
  CATALOG_PAGE,
  type Episode,
  episodeFeed,
  getSeries,
  isImdbId,
  normalizeName,
  watchedOrder,
} from "./cinemeta.js";
import { describeError, StremioMcpError } from "./errors.js";
import {
  episodeOf,
  fetchLibrary,
  inLibrary,
  isFollowed,
  isInContinueWatching,
  isQueued,
  type LibraryItem,
  lastPlayed,
  progressPercent,
  type WatchStatus,
  watchStatus,
} from "./library.js";
import { fail, ok, withoutLinks } from "./results.js";
import type { ToolDeps } from "./tools.js";
import { watchedFlags } from "./watched.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Series asked about in one new-episode or calendar read: three catalog requests. */
const MAX_SERIES_CHECKED = 300;
const MAX_SEASON_EPISODES = 500;

const STATUS_VALUES = ["in_progress", "watched", "stopped", "not_started"] as const;

const statusSchema = z
  .enum(STATUS_VALUES)
  .describe(
    "in_progress: a point to resume from, or a next episode queued. watched: a movie finished at least once, or a series with episodes watched and nothing left to resume (it may still have unwatched episodes; stremio_series_progress says). stopped: played for a while, never finished, resume point cleared. not_started: no playback recorded.",
  );

const episodeRefSchema = z.object({ season: z.number(), episode: z.number() });

const titleSchema = z.object({
  id: z.string().describe("Catalog id; an IMDb id for most titles."),
  name: z.string(),
  type: z.string(),
  in_library: z.boolean().describe("False for a title that was played or removed, not kept."),
  status: statusSchema,
  progress_percent: z
    .number()
    .nullable()
    .describe("How far into the current video playback stopped; null when nothing is resumed."),
  position_seconds: z.number().nullable(),
  duration_seconds: z.number().nullable(),
  current_episode: episodeRefSchema
    .nullable()
    .describe("The episode last played or queued; null for a movie."),
  next_episode_queued: z
    .boolean()
    .describe("True when current_episode is lined up to play next and has not been started."),
  times_watched: z
    .number()
    .describe("Finished plays of a movie; finished episode plays of a series."),
  episodes_watched: z
    .number()
    .nullable()
    .describe("Episodes marked watched; null for a title without episodes."),
  time_watched_seconds: z.number().describe("Playback time across the whole title, ever."),
  last_watched: z.string().nullable().describe("Null when no playback is recorded."),
  added: z
    .string()
    .nullable()
    .describe("When the account first held the title: when it was added, or first played."),
});

const episodeSchema = z.object({
  season: z.number().nullable(),
  episode: z.number().nullable(),
  name: z.string().nullable(),
  released: z.string().nullable(),
});

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function seconds(ms: number): number {
  return Math.round(ms / 1000);
}

function viewTitle(item: LibraryItem) {
  const resuming = item.timeOffsetMs > 0 && !isQueued(item);
  return {
    id: item.id,
    name: item.name,
    type: item.type,
    in_library: inLibrary(item),
    status: watchStatus(item),
    progress_percent: progressPercent(item),
    position_seconds: resuming ? seconds(item.timeOffsetMs) : null,
    duration_seconds: resuming && item.durationMs > 0 ? seconds(item.durationMs) : null,
    current_episode: item.videoId ? episodeOf(item.videoId) : null,
    next_episode_queued: isQueued(item),
    times_watched: item.timesWatched,
    episodes_watched: item.watched ? item.episodesWatched : null,
    time_watched_seconds: seconds(item.overallTimeWatchedMs),
    last_watched: iso(lastPlayed(item)),
    added: iso(item.addedAt),
  };
}

function viewEpisode(episode: Episode) {
  return {
    season: episode.season,
    episode: episode.episode,
    name: episode.name,
    released: iso(episode.released),
  };
}

function instant(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new StremioMcpError(
      "invalid_input",
      `${name} is not a date`,
      "Use an ISO date such as 2026-12-01, or a date-time such as 2026-12-01T18:00:00Z.",
    );
  }
  return parsed;
}

const dateInput = (what: string) =>
  z
    .string()
    .optional()
    .describe(
      `${what} An ISO date (2026-12-01, read as 00:00 UTC) or date-time (2026-12-01T18:00:00+02:00).`,
    );

/** Newest first; rows without the date last. */
function byNewest(read: (item: LibraryItem) => number | null) {
  return (a: LibraryItem, b: LibraryItem) => (read(b) ?? -Infinity) - (read(a) ?? -Infinity);
}

const SORTS = {
  last_watched: byNewest(lastPlayed),
  added: byNewest((item) => item.addedAt),
  time_watched: byNewest((item) => item.overallTimeWatchedMs),
  name: (a: LibraryItem, b: LibraryItem) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
} as const;

/** Whether an episode is out. The catalog gives some episodes no date; Stremio counts those as out. */
function isReleased(episode: Episode, now: number): boolean {
  return episode.released === null || episode.released <= now;
}

function seriesToFollow(items: LibraryItem[], includeMuted: boolean) {
  const followed = items.filter((item) => isFollowed(item, includeMuted));
  const withCatalogId = followed
    .filter((item) => isImdbId(item.id))
    .sort(byNewest((item) => item.modifiedAt));
  return {
    checked: withCatalogId.slice(0, MAX_SERIES_CHECKED),
    skipped: {
      muted: includeMuted ? 0 : items.filter((item) => isFollowed(item, true) && item.muted).length,
      not_in_catalog: followed.length - withCatalogId.length,
      over_limit: Math.max(0, withCatalogId.length - MAX_SERIES_CHECKED),
    },
  };
}

const skippedSchema = z
  .object({
    muted: z.number().describe("Series with new-episode notifications turned off in Stremio."),
    not_in_catalog: z.number().describe("Series whose id is not an IMDb id."),
    over_limit: z
      .number()
      .describe(`Series beyond the ${MAX_SERIES_CHECKED} most recently used ones.`),
  })
  .describe("Library series this read left out, by reason.");

export function registerLibraryTools(server: McpServer, deps: ToolDeps): void {
  const { config, fetchImpl } = deps;
  const now = deps.now ?? Date.now;
  const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

  server.registerTool(
    "stremio_library",
    {
      title: "Library and watch history",
      description:
        "List the titles of the Stremio account with their watch state: status, how far playback got, the current episode, times watched, total time watched, when last watched and when added. scope library (the default) is what the account keeps; scope history is every title with playback recorded, including ones played without being added and ones removed since. Use it for 'what did I watch', 'what have I not started', 'what did I add lately' (sort added; a title played before it was added counts from its first play). Stremio keeps one state per title, not a log of plays: last_watched is the latest time only, and it also moves when a title is marked watched by hand. Needs STREMIO_AUTH_KEY.",
      inputSchema: z.object({
        scope: z
          .enum(["library", "history", "all"])
          .default("library")
          .describe(
            "library: titles kept in the library. history: titles with playback recorded, in the library or not. all: every row the account holds.",
          ),
        status: statusSchema.optional(),
        type: z
          .string()
          .min(1)
          .optional()
          .describe("Keep one content type, such as movie or series."),
        query: z.string().min(1).optional().describe("Keep titles whose name contains this text."),
        watched_after: dateInput("Keep titles last watched at or after this time."),
        watched_before: dateInput("Keep titles last watched before this time."),
        added_after: dateInput("Keep titles added at or after this time."),
        sort: z
          .enum(["last_watched", "added", "time_watched", "name"])
          .default("last_watched")
          .describe("Newest or largest first; name is A to Z."),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0).describe("Titles to skip, for the next page."),
      }),
      outputSchema: z.object({
        total: z.number().describe("Titles that match, before limit and offset."),
        offset: z.number(),
        titles: z.array(titleSchema),
        account: z.object({
          in_library: z.number(),
          watched_outside_library: z
            .number()
            .describe("Titles with playback recorded that the library does not keep."),
        }),
      }),
      annotations: readOnly,
    },
    async (args) => {
      try {
        const watchedAfter = instant("watched_after", args.watched_after);
        const watchedBefore = instant("watched_before", args.watched_before);
        const addedAfter = instant("added_after", args.added_after);
        const wanted = args.query === undefined ? undefined : normalizeName(args.query);
        const items = await fetchLibrary(config, fetchImpl);
        const matching = items
          .filter((item) => {
            const status = watchStatus(item);
            if (args.scope === "library" && !inLibrary(item)) return false;
            if (args.scope === "history" && status === "not_started") return false;
            if (args.status !== undefined && status !== args.status) return false;
            if (args.type !== undefined && item.type !== args.type.toLowerCase()) return false;
            if (wanted !== undefined && !normalizeName(item.name).includes(wanted)) return false;
            if (watchedAfter !== undefined && !((lastPlayed(item) ?? -Infinity) >= watchedAfter)) {
              return false;
            }
            if (watchedBefore !== undefined && !((lastPlayed(item) ?? Infinity) < watchedBefore)) {
              return false;
            }
            if (addedAfter !== undefined && !((item.addedAt ?? -Infinity) >= addedAfter)) {
              return false;
            }
            return true;
          })
          .sort(SORTS[args.sort]);
        return ok({
          total: matching.length,
          offset: args.offset,
          titles: matching.slice(args.offset, args.offset + args.limit).map(viewTitle),
          account: {
            in_library: items.filter(inLibrary).length,
            watched_outside_library: items.filter(
              (item) => !inLibrary(item) && watchStatus(item) !== "not_started",
            ).length,
          },
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_continue_watching",
    {
      title: "Continue watching",
      description:
        "The titles Stremio offers to continue: every title with a point to resume from or a next episode queued, live channels left out, most recently used first, by the same rule as the app's Continue Watching row. Each comes with its position, length, percent and current episode. Series that only have new episodes are not here; stremio_new_episodes lists those. Needs STREMIO_AUTH_KEY.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(20) }),
      outputSchema: z.object({
        total: z.number().describe("Titles to continue, before limit."),
        titles: z.array(titleSchema),
      }),
      annotations: readOnly,
    },
    async ({ limit }) => {
      try {
        const items = (await fetchLibrary(config, fetchImpl))
          .filter(isInContinueWatching)
          .sort(byNewest((item) => item.modifiedAt));
        return ok({ total: items.length, titles: items.slice(0, limit).map(viewTitle) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_series_progress",
    {
      title: "Series progress",
      description:
        "Episode-level progress of one series the account has watched or keeps: episodes released, watched and left per season, the episode being resumed, the next unwatched episode, the next release date, and the episodes of one season with a watched flag each. Name the series by imdb_id or by query (its name in the library). It never guesses: when a name fits several titles the answer is needs_title_choice with the candidates. When the watched flags cannot be lined up with the catalog's episode list, the counts are null (unknown), never zero. Needs STREMIO_AUTH_KEY.",
      inputSchema: z.object({
        imdb_id: z.string().min(1).optional().describe("The series' id, as stremio_library gives."),
        query: z.string().min(1).optional().describe("The series' name, or part of it."),
        season: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "The season whose episodes to list (0 is specials). Default: the season being watched.",
          ),
      }),
      outputSchema: z.object({
        status: z
          .enum(["ok", "needs_title_choice", "not_in_library", "episode_list_unavailable"])
          .describe(
            "not_in_library: the account holds no such series. episode_list_unavailable: the series is there, but the Cinemeta catalog has no episode list for its id.",
          ),
        candidates: z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              in_library: z.boolean(),
              last_watched: z.string().nullable(),
            }),
          )
          .optional(),
        title: titleSchema.optional(),
        series_status: z
          .string()
          .nullable()
          .optional()
          .describe("The catalog's word for the series, such as Ended or Continuing."),
        watched_flags_known: z
          .boolean()
          .optional()
          .describe("False when the watched flags could not be lined up with the episode list."),
        totals: z
          .object({
            episodes: z.number().describe("Regular episodes, specials left out."),
            released: z.number(),
            upcoming: z.number(),
            watched: z.number().nullable(),
            unwatched_released: z.number().nullable(),
            specials: z.number(),
            specials_watched: z.number().nullable(),
          })
          .optional(),
        caught_up: z
          .boolean()
          .nullable()
          .optional()
          .describe("True when every released regular episode is watched."),
        seasons: z
          .array(
            z.object({
              season: z.number(),
              episodes: z.number(),
              released: z.number(),
              watched: z.number().nullable(),
            }),
          )
          .optional(),
        resume: episodeSchema
          .extend({
            queued_not_started: z.boolean(),
            position_seconds: z.number().nullable(),
            duration_seconds: z.number().nullable(),
            progress_percent: z.number().nullable(),
          })
          .nullable()
          .optional()
          .describe("The episode Stremio would continue with."),
        next_unwatched: episodeSchema
          .nullable()
          .optional()
          .describe("The first released, unwatched episode after the last watched one."),
        next_release: episodeSchema
          .nullable()
          .optional()
          .describe("The next episode with a release date in the future."),
        listed_season: z.number().nullable().optional(),
        episodes: z
          .array(
            episodeSchema.extend({ is_released: z.boolean(), watched: z.boolean().nullable() }),
          )
          .optional()
          .describe("The episodes of listed_season."),
        episodes_in_season: z.number().optional(),
      }),
      annotations: readOnly,
    },
    async (args) => {
      try {
        if (args.imdb_id === undefined && args.query === undefined) {
          throw new StremioMcpError("invalid_input", "give imdb_id or query");
        }
        const items = await fetchLibrary(config, fetchImpl);
        let item: LibraryItem | undefined;
        if (args.imdb_id !== undefined) {
          item = items.find((candidate) => candidate.id === args.imdb_id);
        } else {
          const wanted = normalizeName(args.query ?? "");
          const series = items.filter((candidate) => candidate.type === "series");
          const exact = series.filter((candidate) => normalizeName(candidate.name) === wanted);
          const pool =
            exact.length > 0
              ? exact
              : series.filter((candidate) => normalizeName(candidate.name).includes(wanted));
          if (pool.length > 1) {
            return ok({
              status: "needs_title_choice" as const,
              candidates: pool.slice(0, 10).map((candidate) => ({
                id: candidate.id,
                name: candidate.name,
                in_library: inLibrary(candidate),
                last_watched: iso(lastPlayed(candidate)),
              })),
            });
          }
          item = pool[0];
        }
        if (!item) return ok({ status: "not_in_library" as const });

        const series = isImdbId(item.id) ? await getSeries(config, item.id, fetchImpl) : null;
        if (!series || series.episodes.length === 0) {
          return ok({ status: "episode_list_unavailable" as const, title: viewTitle(item) });
        }

        const at = now();
        const numbering = watchedOrder(series.episodes);
        const flags = watchedFlags(
          item.watched,
          numbering.map((episode) => episode.id),
        );
        const watchedById = new Map(
          numbering.map((episode, index) => [episode.id, flags?.[index]]),
        );
        const isWatched = (episode: Episode) => watchedById.get(episode.id) === true;
        const count = (list: Episode[]) => (flags ? list.filter(isWatched).length : null);

        const regular = series.episodes.filter((episode) => (episode.season ?? 0) > 0);
        const specials = series.episodes.filter((episode) => episode.season === 0);
        const released = regular.filter((episode) => isReleased(episode, at));
        const watched = count(regular);
        const watchedReleased = count(released);

        const seasons = [...new Set(regular.map((episode) => episode.season as number))].map(
          (season) => {
            const inSeason = regular.filter((episode) => episode.season === season);
            return {
              season,
              episodes: inSeason.length,
              released: inSeason.filter((episode) => isReleased(episode, at)).length,
              watched: count(inSeason),
            };
          },
        );

        const current = item.videoId
          ? series.episodes.find((episode) => episode.id === item.videoId)
          : undefined;
        const resume =
          item.timeOffsetMs > 0 && current
            ? {
                ...viewEpisode(current),
                queued_not_started: isQueued(item),
                position_seconds: isQueued(item) ? null : seconds(item.timeOffsetMs),
                duration_seconds:
                  isQueued(item) || item.durationMs <= 0 ? null : seconds(item.durationMs),
                progress_percent: progressPercent(item),
              }
            : null;

        let nextUnwatched: Episode | undefined;
        if (flags) {
          const lastWatched = regular.findLastIndex(isWatched);
          nextUnwatched = regular
            .slice(lastWatched + 1)
            .find((episode) => isReleased(episode, at) && !isWatched(episode));
        }
        const nextRelease = regular
          .filter((episode) => episode.released !== null && episode.released > at)
          .sort((a, b) => (a.released ?? 0) - (b.released ?? 0))[0];

        const listedSeason =
          args.season ?? current?.season ?? nextUnwatched?.season ?? seasons.at(-1)?.season ?? null;
        const inListed = series.episodes.filter((episode) => episode.season === listedSeason);

        return ok({
          status: "ok" as const,
          title: viewTitle(item),
          series_status: series.status,
          watched_flags_known: flags !== null,
          totals: {
            episodes: regular.length,
            released: released.length,
            upcoming: regular.length - released.length,
            watched,
            unwatched_released: watchedReleased === null ? null : released.length - watchedReleased,
            specials: specials.length,
            specials_watched: count(specials),
          },
          caught_up:
            watchedReleased === null
              ? null
              : released.length > 0 && watchedReleased === released.length,
          seasons,
          resume,
          next_unwatched: nextUnwatched ? viewEpisode(nextUnwatched) : null,
          next_release: nextRelease ? viewEpisode(nextRelease) : null,
          listed_season: listedSeason,
          episodes: inListed.slice(0, MAX_SEASON_EPISODES).map((episode) => ({
            ...viewEpisode(episode),
            is_released: isReleased(episode, at),
            watched: flags ? isWatched(episode) : null,
          })),
          episodes_in_season: inListed.length,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_new_episodes",
    {
      title: "New episodes",
      description:
        "Episodes that came out since each library series was last watched, by the rule behind Stremio's own new-episode notifications: series kept in the library, not muted, episodes released after the series' last_watched time. Series with the newest release come first; each shows how many new episodes it has and its newest five. The catalog's feed holds the 20 newest episodes of a series, so a count stops at 20. It compares dates and does not read the per-episode watched flags; stremio_series_progress does. Needs STREMIO_AUTH_KEY.",
      inputSchema: z.object({
        days: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .optional()
          .describe("Keep episodes released in the last this many days. Default: no limit."),
        include_muted: z
          .boolean()
          .default(false)
          .describe("Also check series whose notifications are turned off in Stremio."),
        limit: z.number().int().min(1).max(100).default(25).describe("Series to return."),
      }),
      outputSchema: z.object({
        total: z.number().describe("Series with new episodes, before limit."),
        series: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            last_watched: z.string().nullable().describe("Null for a series never played."),
            counted_since: z
              .string()
              .nullable()
              .describe(
                "Episodes released after this time count as new: the last playback, or the time a never-played series was added. Null counts every episode in the feed.",
              ),
            new_episodes: z.number(),
            episodes: z.array(episodeSchema).describe("The newest five, newest first."),
          }),
        ),
        series_checked: z.number(),
        series_skipped: skippedSchema,
      }),
      annotations: readOnly,
    },
    async ({ days, include_muted, limit }) => {
      try {
        const at = now();
        const { checked, skipped } = seriesToFollow(
          await fetchLibrary(config, fetchImpl),
          include_muted,
        );
        const byId = new Map(checked.map((item) => [item.id, item]));
        const feed = await episodeFeed(config, "last-videos", [...byId.keys()], fetchImpl);
        const since = days === undefined ? -Infinity : at - days * DAY_MS;
        const found = [];
        for (const entry of feed) {
          const item = byId.get(entry.id);
          if (!item) continue;
          const fresh = entry.episodes
            .filter(
              (episode): episode is Episode & { released: number } =>
                episode.released !== null &&
                episode.released <= at &&
                episode.released >= since &&
                (item.lastWatched === null || episode.released > item.lastWatched),
            )
            .sort((a, b) => b.released - a.released);
          if (fresh.length === 0) continue;
          found.push({ item, fresh });
        }
        found.sort((a, b) => (b.fresh[0]?.released ?? 0) - (a.fresh[0]?.released ?? 0));
        return ok({
          total: found.length,
          series: found.slice(0, limit).map(({ item, fresh }) => ({
            id: item.id,
            name: item.name,
            last_watched: iso(lastPlayed(item)),
            counted_since: iso(item.lastWatched),
            new_episodes: fresh.length,
            episodes: fresh.slice(0, 5).map(viewEpisode),
          })),
          series_checked: checked.length,
          series_skipped: skipped,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_upcoming_episodes",
    {
      title: "Upcoming episodes",
      description:
        "The release calendar of the library's series: episodes with a release date in the next days, soonest first, each with its series, season, episode, name and release time. Release times come from the Cinemeta catalog and are the air time, not the time a stream appears. Needs STREMIO_AUTH_KEY.",
      inputSchema: z.object({
        days: z.number().int().min(1).max(365).default(30).describe("How far ahead to look."),
        limit: z.number().int().min(1).max(200).default(50).describe("Episodes to return."),
      }),
      outputSchema: z.object({
        total: z.number().describe("Episodes in the window, before limit."),
        episodes: z.array(episodeSchema.extend({ series_id: z.string(), series: z.string() })),
        series_checked: z.number(),
        series_skipped: skippedSchema,
      }),
      annotations: readOnly,
    },
    async ({ days, limit }) => {
      try {
        const at = now();
        const { checked, skipped } = seriesToFollow(await fetchLibrary(config, fetchImpl), true);
        const known = new Set(checked.map((item) => item.id));
        const feed = await episodeFeed(config, "calendar-videos", [...known], fetchImpl);
        const upcoming = feed
          .filter((entry) => known.has(entry.id))
          .flatMap((entry) =>
            entry.episodes
              .filter(
                (episode): episode is Episode & { released: number } =>
                  episode.released !== null &&
                  episode.released > at &&
                  episode.released <= at + days * DAY_MS,
              )
              .map((episode) => ({ entry, episode })),
          )
          .sort((a, b) => a.episode.released - b.episode.released);
        return ok({
          total: upcoming.length,
          episodes: upcoming.slice(0, limit).map(({ entry, episode }) => ({
            series_id: entry.id,
            series: entry.name,
            ...viewEpisode(episode),
          })),
          series_checked: checked.length,
          series_skipped: skipped,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_watch_stats",
    {
      title: "Watch statistics",
      description:
        "Totals for the Stremio account: titles kept and watched by type, titles per status, total time watched and its split by type, the titles with the most time, episodes and movies watched, and how many titles were last watched in each of the last twelve months. Time figures are lifetime totals per title: Stremio keeps no log of plays, so time watched within a period cannot be told. Needs STREMIO_AUTH_KEY.",
      inputSchema: z.object({
        top: z.number().int().min(1).max(50).default(10).describe("How many top titles to list."),
      }),
      outputSchema: z.object({
        titles: z.object({
          in_library: z.number(),
          watched_outside_library: z.number(),
          with_playback: z.number().describe("Titles with any playback recorded."),
        }),
        by_status: z.object({
          in_progress: z.number(),
          watched: z.number(),
          stopped: z.number(),
          not_started: z.number(),
        }),
        by_type: z.array(
          z.object({
            type: z.string(),
            in_library: z.number(),
            with_playback: z.number(),
            time_watched_seconds: z.number(),
          }),
        ),
        time_watched_seconds: z.number(),
        movies_watched: z.number().describe("Movies finished at least once."),
        episodes_watched: z.number().describe("Episodes marked watched, across all series."),
        top_by_time: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            type: z.string(),
            time_watched_seconds: z.number(),
            last_watched: z.string().nullable(),
          }),
        ),
        last_watched_by_month: z
          .array(z.object({ month: z.string(), titles: z.number() }))
          .describe("Titles whose latest playback fell in each month (UTC), newest month first."),
        latest: z
          .object({
            id: z.string(),
            name: z.string(),
            type: z.string(),
            last_watched: z.string(),
          })
          .nullable(),
      }),
      annotations: readOnly,
    },
    async ({ top }) => {
      try {
        const at = now();
        const items = await fetchLibrary(config, fetchImpl);
        // A row that is neither kept nor played says nothing about the account.
        const relevant = items.filter(
          (item) => inLibrary(item) || watchStatus(item) !== "not_started",
        );
        const played = relevant.filter((item) => watchStatus(item) !== "not_started");
        const byStatus: Record<WatchStatus, number> = {
          in_progress: 0,
          watched: 0,
          stopped: 0,
          not_started: 0,
        };
        const types = new Map<
          string,
          { type: string; in_library: number; with_playback: number; time_watched_seconds: number }
        >();
        let totalMs = 0;
        for (const item of relevant) {
          const status = watchStatus(item);
          byStatus[status] += 1;
          totalMs += item.overallTimeWatchedMs;
          const row = types.get(item.type) ?? {
            type: item.type,
            in_library: 0,
            with_playback: 0,
            time_watched_seconds: 0,
          };
          row.in_library += inLibrary(item) ? 1 : 0;
          row.with_playback += status === "not_started" ? 0 : 1;
          row.time_watched_seconds += item.overallTimeWatchedMs / 1000;
          types.set(item.type, row);
        }

        const months = new Map<string, number>();
        const first = new Date(at);
        for (let back = 0; back < 12; back += 1) {
          const month = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() - back, 1));
          months.set(month.toISOString().slice(0, 7), 0);
        }
        for (const item of played) {
          const month = iso(item.lastWatched)?.slice(0, 7);
          if (month !== undefined && months.has(month)) {
            months.set(month, (months.get(month) ?? 0) + 1);
          }
        }
        const latest = [...played].sort(byNewest((item) => item.lastWatched))[0];

        return ok({
          titles: {
            in_library: relevant.filter(inLibrary).length,
            watched_outside_library: played.filter((item) => !inLibrary(item)).length,
            with_playback: played.length,
          },
          by_status: byStatus,
          by_type: [...types.values()]
            .map((row) => ({ ...row, time_watched_seconds: Math.round(row.time_watched_seconds) }))
            .sort((a, b) => b.time_watched_seconds - a.time_watched_seconds),
          time_watched_seconds: seconds(totalMs),
          movies_watched: relevant.filter((item) => item.type === "movie" && item.timesWatched > 0)
            .length,
          episodes_watched: relevant.reduce((sum, item) => sum + item.episodesWatched, 0),
          top_by_time: [...played]
            .filter((item) => item.overallTimeWatchedMs > 0)
            .sort(SORTS.time_watched)
            .slice(0, top)
            .map((item) => ({
              id: item.id,
              name: item.name,
              type: item.type,
              time_watched_seconds: seconds(item.overallTimeWatchedMs),
              last_watched: iso(item.lastWatched),
            })),
          last_watched_by_month: [...months].map(([month, titles]) => ({ month, titles })),
          latest:
            latest && latest.lastWatched !== null
              ? {
                  id: latest.id,
                  name: latest.name,
                  type: latest.type,
                  last_watched: new Date(latest.lastWatched).toISOString(),
                }
              : null,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_discover",
    {
      title: "Discover titles",
      description:
        "Browse Stremio's Cinemeta catalog for something to watch: its Popular list, the titles of a year, or its Featured list, optionally of one genre. When STREMIO_AUTH_KEY is set, each title says whether the account already keeps it and its watch status, and exclude_known leaves those out; without the key, or with a key the account API refuses, the catalog is still listed, unmarked. The order is the catalog's own.",
      inputSchema: z.object({
        list: z
          .enum(["popular", "new", "featured"])
          .default("popular")
          .describe(
            "popular: the catalog's Popular list. new: titles of one year. featured: the catalog's Featured list.",
          ),
        type: z.enum(["movie", "series"]).default("movie"),
        genre: z
          .string()
          .min(1)
          .optional()
          .describe("A genre name such as Comedy or Sci-Fi, for popular and featured."),
        year: z
          .number()
          .int()
          .min(1900)
          .max(2100)
          .optional()
          .describe("The release year, for new. Default: the current year."),
        exclude_known: z
          .boolean()
          .default(false)
          .describe("Leave out titles the account keeps or has played. Needs the account key."),
        skip: z
          .number()
          .int()
          .min(0)
          .default(0)
          .describe("Catalog titles to skip. Pass the next_skip of the answer before."),
        limit: z.number().int().min(1).max(CATALOG_PAGE).default(20),
      }),
      outputSchema: z.object({
        list: z.string(),
        year: z.number().nullable(),
        library_checked: z
          .boolean()
          .describe(
            "False when the library was not read: no account key is set, or the read failed. in_library and status are then null.",
          ),
        library_error: z
          .string()
          .nullable()
          .describe("Why the library was not read, when a key is set and the read failed."),
        titles: z.array(
          z.object({
            imdb_id: z.string(),
            name: z.string(),
            type: z.enum(["movie", "series"]),
            year: z.number().nullable(),
            imdb_rating: z.number().nullable(),
            genres: z.array(z.string()),
            description: z.string().nullable(),
            in_library: z.boolean().nullable(),
            status: statusSchema.nullable(),
          }),
        ),
        next_skip: z
          .number()
          .nullable()
          .describe("The skip value that continues the list; null past the catalog's end."),
      }),
      annotations: readOnly,
    },
    async (args) => {
      try {
        if (args.list === "new" && args.genre !== undefined) {
          throw new StremioMcpError(
            "invalid_input",
            "the new list takes a year, not a genre",
            "Use list popular or featured with a genre.",
          );
        }
        if (args.exclude_known && !config.authKey) {
          throw new StremioMcpError(
            "config",
            "exclude_known needs STREMIO_AUTH_KEY",
            "Set the account key, or call again without exclude_known.",
          );
        }
        const year = args.list === "new" ? (args.year ?? new Date(now()).getUTCFullYear()) : null;
        // The catalog pages by whole pages: a skip inside a page shifts its answer by the
        // entries the page leaves out. The page is fetched whole and cut here.
        const pageStart = args.skip - (args.skip % CATALOG_PAGE);
        let libraryError: string | null = null;
        const [page, items] = await Promise.all([
          browseCatalog(
            config,
            {
              list: args.list,
              type: args.type,
              genre: args.genre,
              year: year ?? undefined,
              skip: pageStart,
            },
            fetchImpl,
          ),
          config.authKey
            ? fetchLibrary(config, fetchImpl).catch((error: unknown) => {
                // Unmarked titles answer the question; titles wrongly kept in would not.
                if (args.exclude_known) throw error;
                libraryError = describeError(error).message;
                return null;
              })
            : Promise.resolve(null),
        ]);
        const byId = new Map((items ?? []).map((item) => [item.id, item]));
        const titles = [];
        let nextSkip: number | null = page.entries === 0 ? null : pageStart + CATALOG_PAGE;
        for (const title of page.titles) {
          if (pageStart + title.position < args.skip) continue;
          if (titles.length === args.limit) {
            nextSkip = pageStart + title.position;
            break;
          }
          const item = byId.get(title.id);
          const known =
            item !== undefined && (inLibrary(item) || watchStatus(item) !== "not_started");
          if (args.exclude_known && known) continue;
          const description = withoutLinks(title.description);
          titles.push({
            imdb_id: title.id,
            name: title.name,
            type: title.type,
            year: title.year,
            imdb_rating: title.imdbRating,
            genres: title.genres,
            description:
              description !== null && description.length > 240
                ? `${description.slice(0, 239)}…`
                : description,
            in_library: items === null ? null : item !== undefined && inLibrary(item),
            status: items === null ? null : item ? watchStatus(item) : "not_started",
          });
        }
        return ok({
          list: args.list,
          year,
          library_checked: items !== null,
          library_error: libraryError,
          titles,
          next_skip: nextSkip,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );
}
