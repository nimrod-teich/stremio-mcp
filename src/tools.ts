import fs from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { findStreams, resolveAddons, videoId } from "./addons.js";
import { getTitle, isImdbId, resolveTitle, searchTitles, type Title } from "./cinemeta.js";
import type { Config } from "./config.js";
import { cancelDownload, type SpawnWorker, startDownload, viewJob } from "./downloads/manager.js";
import { ACTIVE_STATES, effectiveState, isJobId, type JobStore } from "./downloads/store.js";
import { describeError, StremioMcpError } from "./errors.js";
import { type FetchLike, safeOrigin } from "./http.js";
import { detailLink, type OpenLink } from "./open.js";
import { StreamingServer } from "./streaming-server.js";
import { filterStreams, rankByPeers, type TorrentStream } from "./streams.js";

export interface ToolDeps {
  config: Config;
  store: JobStore;
  fetchImpl?: FetchLike;
  spawnWorker?: SpawnWorker;
  openLink: OpenLink;
}

const contentType = z
  .enum(["movie", "series"])
  .default("movie")
  .describe("Whether the title is a movie or a series.");
const imdbId = z
  .string()
  .regex(/^tt\d{5,}$/, "an IMDb id looks like tt0063350")
  .describe("IMDb id of the title, such as tt0063350. stremio_search returns it.");
const season = z.number().int().min(0).optional().describe("Season number, for a series.");
const episode = z.number().int().min(1).optional().describe("Episode number, for a series.");
const quality = z
  .enum(["2160p", "1080p", "720p", "480p"])
  .optional()
  .describe("Keep only streams of this quality.");
const maxSizeGb = z
  .number()
  .positive()
  .optional()
  .describe("Leave out streams larger than this many GiB. Streams of unknown size stay.");

const titleSchema = z.object({
  imdb_id: z.string(),
  name: z.string(),
  type: z.enum(["movie", "series"]),
  year: z.number().nullable(),
});

const streamSchema = z.object({
  rank: z.number().describe("1 is the stream with the most reported peers."),
  addon: z.string(),
  info_hash: z.string(),
  file_index: z.number().nullable(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  peers: z.number().nullable().describe("Peers the addon reports; null when it reports none."),
  size_bytes: z.number().nullable(),
  quality: z.string().nullable(),
});

const jobSchema = z.object({
  job_id: z.string(),
  state: z.enum([
    "queued",
    "connecting",
    "downloading",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
  ]),
  title: z.string().nullable(),
  info_hash: z.string(),
  file_name: z.string().nullable(),
  destination: z.string().nullable(),
  total_bytes: z.number().nullable(),
  downloaded_bytes: z.number(),
  percent: z.number().nullable(),
  speed_bytes_per_second: z.number(),
  eta_seconds: z.number().nullable(),
  connected_peers: z.number().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  completed_at: z.string().nullable(),
});

const failedAddonSchema = z.object({ addon: z.string(), reason: z.string() });

type Structured = Record<string, unknown>;

function ok<T extends Structured>(structured: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
  };
}

function fail(error: unknown) {
  const described = describeError(error);
  const text = described.hint ? `${described.message}. ${described.hint}` : described.message;
  return {
    content: [{ type: "text" as const, text: `Error (${described.code}): ${text}` }],
    isError: true as const,
  };
}

function viewTitle(title: Title) {
  return { imdb_id: title.id, name: title.name, type: title.type, year: title.year };
}

/** Addon text can quote links; a link can carry a token, so none is passed on. */
function withoutLinks(text: string | null): string | null {
  return text === null ? null : text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link]");
}

function viewStreams(streams: TorrentStream[]) {
  return streams.map((stream, index) => ({
    rank: index + 1,
    addon: stream.addon,
    info_hash: stream.infoHash,
    file_index: stream.fileIdx,
    name: withoutLinks(stream.name),
    description: withoutLinks(stream.description),
    peers: stream.peers,
    size_bytes: stream.sizeBytes,
    quality: stream.quality,
  }));
}

function sizeFilter(gib: number | undefined): number | undefined {
  return gib === undefined ? undefined : Math.round(gib * 1024 ** 3);
}

export function registerTools(server: McpServer, deps: ToolDeps): void {
  const { config, store, fetchImpl } = deps;
  const streamingServer = new StreamingServer(config, fetchImpl);

  const rankedStreams = async (
    id: string,
    type: "movie" | "series",
    filter: { quality?: TorrentStream["quality"] | undefined; maxSizeGb?: number | undefined },
    seasonNumber?: number,
    episodeNumber?: number,
  ) => {
    const video = videoId(id, type, seasonNumber, episodeNumber);
    const addons = await resolveAddons(config, fetchImpl);
    const lookup = await findStreams(config, addons, type, video, fetchImpl);
    const ranked = rankByPeers(
      filterStreams(lookup.streams, {
        quality: filter.quality ?? undefined,
        maxSizeBytes: sizeFilter(filter.maxSizeGb),
      }),
    );
    return { video, lookup, ranked };
  };

  server.registerTool(
    "stremio_search",
    {
      title: "Search titles",
      description:
        "Find movies or series by name in Stremio's Cinemeta catalog. Returns each match with its IMDb id and year. Use it to turn a name into the imdb_id the other tools take, and to tell apart titles that share a name.",
      inputSchema: z.object({
        query: z.string().trim().min(1).describe("The name to look for."),
        type: contentType,
        limit: z.number().int().min(1).max(25).default(10).describe("Most results to return."),
      }),
      outputSchema: z.object({ titles: z.array(titleSchema) }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, type, limit }) => {
      try {
        const titles = await searchTitles(config, query, type, limit, fetchImpl);
        return ok({ titles: titles.map(viewTitle) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_streams",
    {
      title: "List streams by peers",
      description:
        "List the torrent streams the configured Stremio addons offer for one title, most peers first. The peer count is the one each addon reports in the stream's text; a stream with no reported count sorts last with peers set to null. Every addon is asked and no addon's list is cut. Pass an info_hash from this list to stremio_download to pick a stream yourself.",
      inputSchema: z.object({
        imdb_id: imdbId,
        type: contentType,
        season,
        episode,
        quality,
        max_size_gb: maxSizeGb,
        limit: z.number().int().min(1).max(100).default(20).describe("Most streams to return."),
      }),
      outputSchema: z.object({
        video_id: z.string(),
        total: z.number().describe("Streams that matched, before the limit."),
        with_peer_counts: z.number().describe("How many of them carry a reported peer count."),
        streams: z.array(streamSchema),
        addons_asked: z.array(z.string()),
        addons_failed: z.array(failedAddonSchema),
        skipped_non_torrent: z.number(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const { video, lookup, ranked } = await rankedStreams(
          args.imdb_id,
          args.type,
          { quality: args.quality, maxSizeGb: args.max_size_gb },
          args.season,
          args.episode,
        );
        return ok({
          video_id: video,
          total: ranked.length,
          with_peer_counts: ranked.filter((stream) => stream.peers !== null).length,
          streams: viewStreams(ranked.slice(0, args.limit)),
          addons_asked: lookup.asked,
          addons_failed: lookup.failed,
          skipped_non_torrent: lookup.skipped,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_download",
    {
      title: "Download a title",
      description:
        "Download a movie or an episode to disk through Stremio's streaming server. Give a name (query) or an imdb_id: the stream with the most reported peers is chosen, unless info_hash names one. The call returns as soon as the download has started, with a job_id; follow it with stremio_downloads. It never guesses: status needs_title_choice returns the titles that share the name (call again with imdb_id or year), and status no_peer_counts returns the streams when no addon reports a count (call again with info_hash). Calling it again for a file that is already downloading returns that job; a partial file from an earlier run is resumed.",
      inputSchema: z.object({
        query: z.string().trim().min(1).optional().describe("The title's name."),
        imdb_id: imdbId.optional(),
        year: z
          .number()
          .int()
          .min(1880)
          .max(2100)
          .optional()
          .describe("Release year, to tell apart titles that share a name."),
        type: contentType,
        season,
        episode,
        quality,
        max_size_gb: maxSizeGb,
        info_hash: z
          .string()
          .regex(/^[0-9a-fA-F]{40}$/, "an info hash is 40 hexadecimal characters")
          .optional()
          .describe(
            "Download this exact torrent instead of the one with the most peers. Given alone, with no query or imdb_id, it is downloaded as is.",
          ),
      }),
      outputSchema: z.object({
        status: z.enum([
          "started",
          "already_running",
          "completed",
          "failed",
          "needs_title_choice",
          "no_streams",
          "no_peer_counts",
        ]),
        message: z.string(),
        title: titleSchema.optional(),
        chosen: streamSchema.optional(),
        job: jobSchema.optional(),
        candidates: z.array(titleSchema).optional(),
        streams: z.array(streamSchema).optional(),
        addons_failed: z.array(failedAddonSchema).optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        if (!args.query && !args.imdb_id && !args.info_hash) {
          throw new StremioMcpError("invalid_input", "give a query, an imdb_id or an info_hash");
        }
        // Fail here, not in a background job, when Stremio is not running.
        await streamingServer.settings();

        const begin = async (
          spec: Parameters<typeof startDownload>[1],
          extra: { title?: Title; chosen?: ReturnType<typeof viewStreams>[number] },
        ) => {
          const { job, reused } = await startDownload(store, spec, deps.spawnWorker);
          const view = viewJob(job);
          const status =
            view.state === "failed"
              ? ("failed" as const)
              : view.state === "completed"
                ? ("completed" as const)
                : reused
                  ? ("already_running" as const)
                  : ("started" as const);
          const messages = {
            failed: `The download failed: ${view.error ?? "unknown reason"}`,
            completed: `The file is already in ${config.downloadDir}.`,
            already_running: "This file is already downloading; here is its job.",
            started: `Download started into ${config.downloadDir}. Follow it with stremio_downloads.`,
          };
          return ok({
            status,
            message: messages[status],
            ...(extra.title ? { title: viewTitle(extra.title) } : {}),
            ...(extra.chosen ? { chosen: extra.chosen } : {}),
            job: view,
          });
        };

        if (args.info_hash && !args.query && !args.imdb_id) {
          return await begin(
            { infoHash: args.info_hash.toLowerCase(), fileIdx: null, title: null, sources: [] },
            {},
          );
        }

        let title: Title | null = null;
        if (args.imdb_id) {
          title = (await getTitle(config, args.imdb_id, args.type, fetchImpl).catch(
            () => null,
          )) ?? {
            id: args.imdb_id,
            name: args.query ?? args.imdb_id,
            type: args.type,
            year: null,
          };
        } else if (args.query) {
          const results = await searchTitles(config, args.query, args.type, 25, fetchImpl);
          const resolution = resolveTitle(results, args.query, args.year);
          if (resolution.kind === "none") {
            throw new StremioMcpError(
              "not_found",
              `no ${args.type} named "${args.query}"${args.year ? ` from ${args.year}` : ""} in the catalog`,
              args.type === "movie" ? "If it is a series, pass type series." : undefined,
            );
          }
          if (resolution.kind === "ambiguous") {
            return ok({
              status: "needs_title_choice" as const,
              message:
                "Several titles match this name. Call again with the imdb_id of the one that is meant, or with its year.",
              candidates: resolution.candidates.map(viewTitle),
            });
          }
          title = resolution.title;
        }
        if (!title) throw new StremioMcpError("internal", "no title was resolved");

        const { lookup, ranked } = await rankedStreams(
          title.id,
          title.type,
          { quality: args.quality, maxSizeGb: args.max_size_gb },
          args.season,
          args.episode,
        );
        if (ranked.length === 0) {
          return ok({
            status: "no_streams" as const,
            message:
              lookup.streams.length > 0
                ? "The addons have torrent streams for this title, but none passes the quality or size filter."
                : "No configured addon returned a torrent stream for this title.",
            title: viewTitle(title),
            addons_failed: lookup.failed,
          });
        }

        const views = viewStreams(ranked);
        let index = 0;
        if (args.info_hash) {
          index = ranked.findIndex((stream) => stream.infoHash === args.info_hash?.toLowerCase());
          if (index === -1) {
            throw new StremioMcpError(
              "not_found",
              "that info_hash is not among this title's streams",
              "Read the current list with stremio_streams.",
            );
          }
        } else if (ranked[0]?.peers === null) {
          return ok({
            status: "no_peer_counts" as const,
            message:
              "None of the addons reports a peer count for this title, so no stream is the one with the most peers. Choose one and call again with its info_hash.",
            title: viewTitle(title),
            streams: views.slice(0, 15),
          });
        }
        const chosen = ranked[index];
        const chosenView = views[index];
        if (!chosen || !chosenView) throw new StremioMcpError("internal", "no stream was chosen");

        const label =
          title.type === "series" && args.season !== undefined && args.episode !== undefined
            ? `${title.name} S${String(args.season).padStart(2, "0")}E${String(args.episode).padStart(2, "0")}`
            : title.year
              ? `${title.name} (${title.year})`
              : title.name;
        return await begin(
          {
            infoHash: chosen.infoHash,
            fileIdx: chosen.fileIdx,
            title: label,
            sources: chosen.sources,
          },
          { title, chosen: chosenView },
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_downloads",
    {
      title: "Download progress",
      description:
        "Report downloads started by stremio_download: state, percent, speed, time left, connected peers and where the file is written. Give a job_id for one download, or none for the most recent ones. State interrupted means the download's process stopped before the end; calling stremio_download for the same title resumes the partial file.",
      inputSchema: z.object({
        job_id: z.string().optional().describe("One download's job id. Omit to list recent ones."),
        limit: z.number().int().min(1).max(50).default(10).describe("Most downloads to list."),
      }),
      outputSchema: z.object({
        download_dir: z.string(),
        active: z.number(),
        downloads: z.array(jobSchema),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ job_id, limit }) => {
      try {
        let jobs = await store.list();
        if (job_id !== undefined) {
          if (!isJobId(job_id)) throw new StremioMcpError("invalid_input", "that is not a job id");
          jobs = jobs.filter((job) => job.id === job_id);
          if (jobs.length === 0)
            throw new StremioMcpError("not_found", `no download job ${job_id}`);
        }
        const views = jobs.map(viewJob);
        return ok({
          download_dir: config.downloadDir,
          active: views.filter((view) => ACTIVE_STATES.includes(view.state)).length,
          downloads: views.slice(0, limit),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_cancel_download",
    {
      title: "Cancel a download",
      description:
        "Stop a download that stremio_download started. The partial file is kept, so the download can be resumed later, unless delete_partial is true. A download that already finished is returned unchanged and its file is never removed.",
      inputSchema: z.object({
        job_id: z.string().describe("The download's job id."),
        delete_partial: z
          .boolean()
          .default(false)
          .describe("Also delete the partial file. It cannot be resumed afterwards."),
      }),
      outputSchema: z.object({ download: jobSchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ job_id, delete_partial }) => {
      try {
        if (!isJobId(job_id)) throw new StremioMcpError("invalid_input", "that is not a job id");
        return ok({ download: viewJob(await cancelDownload(store, job_id, delete_partial)) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "stremio_status",
    {
      title: "Stremio status",
      description:
        "Check the setup: whether Stremio's streaming server answers and its version, how many torrents it runs, which stream addons are configured (names only), the download directory and its free space, and how many downloads are active. Call it first when another tool fails.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        streaming_server: z.object({
          address: z.string(),
          reachable: z.boolean(),
          version: z.string().nullable(),
          active_torrents: z.number().nullable(),
          cache_size_bytes: z.number().nullable(),
          error: z.string().nullable(),
        }),
        addons: z.object({
          configured: z.boolean(),
          names: z.array(z.string()),
          error: z.string().nullable(),
        }),
        downloads: z.object({
          directory: z.string(),
          free_bytes: z.number().nullable(),
          active: z.number(),
        }),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      const streaming = {
        address: safeOrigin(config.serverUrl),
        reachable: false,
        version: null as string | null,
        active_torrents: null as number | null,
        cache_size_bytes: null as number | null,
        error: null as string | null,
      };
      try {
        const [settings, engines] = await Promise.all([
          streamingServer.settings(),
          streamingServer.engines(),
        ]);
        streaming.reachable = true;
        streaming.version =
          typeof settings.serverVersion === "string" ? settings.serverVersion : null;
        streaming.cache_size_bytes =
          typeof settings.cacheSize === "number" ? settings.cacheSize : null;
        streaming.active_torrents = engines.length;
      } catch (error) {
        const described = describeError(error);
        streaming.error = described.hint
          ? `${described.message}. ${described.hint}`
          : described.message;
      }

      const addons = { configured: false, names: [] as string[], error: null as string | null };
      try {
        const resolved = await resolveAddons(config, fetchImpl);
        addons.configured = resolved.length > 0;
        addons.names = resolved.map((addon) => addon.name);
      } catch (error) {
        const described = describeError(error);
        addons.error = described.hint
          ? `${described.message}. ${described.hint}`
          : described.message;
      }

      let freeBytes: number | null = null;
      try {
        // The folder is made by the first download; until then its nearest parent is measured.
        let existing = config.downloadDir;
        while (
          !(await fs.stat(existing).catch(() => null)) &&
          path.dirname(existing) !== existing
        ) {
          existing = path.dirname(existing);
        }
        const stats = await fs.statfs(existing);
        freeBytes = Number(stats.bavail) * Number(stats.bsize);
      } catch {
        // an unreadable disk shows as unknown free space
      }
      const jobs = await store.list();
      return ok({
        streaming_server: streaming,
        addons,
        downloads: {
          directory: config.downloadDir,
          free_bytes: freeBytes,
          active: jobs.filter((job) => ACTIVE_STATES.includes(effectiveState(job))).length,
        },
      });
    },
  );

  server.registerTool(
    "stremio_open",
    {
      title: "Open in Stremio",
      description:
        "Open a title's page in the Stremio desktop app on this machine, where its streams can be picked and played. It brings the app to the front and changes the page it shows. It does not start playback.",
      inputSchema: z.object({ imdb_id: imdbId, type: contentType, season, episode }),
      outputSchema: z.object({ opened: z.boolean(), link: z.string() }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        if (!isImdbId(args.imdb_id)) throw new StremioMcpError("invalid_input", "not an IMDb id");
        const link = detailLink(args.imdb_id, args.type, args.season, args.episode);
        await deps.openLink(link);
        return ok({ opened: true, link });
      } catch (error) {
        return fail(error);
      }
    },
  );
}
