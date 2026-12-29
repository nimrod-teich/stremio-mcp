/** A stream object as an addon returns it (Stremio addon protocol). */
export interface RawStream {
  name?: unknown;
  title?: unknown;
  description?: unknown;
  infoHash?: unknown;
  fileIdx?: unknown;
  sources?: unknown;
  announce?: unknown;
  url?: unknown;
  behaviorHints?: unknown;
}

export type Quality = "2160p" | "1080p" | "720p" | "480p";

export interface TorrentStream {
  addon: string;
  infoHash: string;
  fileIdx: number | null;
  /** The addon's short label, usually the quality. */
  name: string | null;
  /** The addon's free-text description of the stream. */
  description: string | null;
  /** Peers (seeders) as the addon reports them, or null when it reports none. */
  peers: number | null;
  sizeBytes: number | null;
  quality: Quality | null;
  /** Tracker and DHT sources, in the streaming server's `tracker:` / `dht:` form. */
  sources: string[];
}

const INFO_HASH = /^[0-9a-f]{40}$/;

export function isInfoHash(value: string): boolean {
  return INFO_HASH.test(value.toLowerCase());
}

/*
 * How addons write a peer count into a stream's text. Each pattern captures the
 * number; the first that matches wins. A bare word before a number is not a
 * form: a file name such as `The.Bad.Seed.1956` is not a count.
 *
 * | Form in the text                    | Example            |
 * |-------------------------------------|--------------------|
 * | person / group / sprout, a number   | `👤 214`, `👥 12`  |
 * | Seeders / Seeds / Peers, `:` or `=` | `Seeders: 214`     |
 * | a number, seeders / seeds / peers   | `214 seeders`      |
 * | S: with an optional L:              | `S: 214 L: 9`      |
 */
const PEER_PATTERNS: RegExp[] = [
  /(?:👤|👥|🌱)\s*(\d[\d.,]*)/u,
  /\b(?:seeders?|seeds?|peers?)\s*[:=]\s*(\d[\d.,]*)/i,
  /(?<![\w.,])(\d[\d.,]*)\s+(?:seeders|seeds|peers)\b/i,
  /(?:^|[\s|/[(])S\s*[:=]\s*(\d[\d.,]*)/,
];

function wholeNumber(text: string): number | null {
  const digits = text.replace(/[.,](?=\d{3}(?:\D|$))/g, "").replace(/[.,]\d*$/, "");
  const value = Number(digits);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** The peer count an addon wrote into a stream's text, or null when there is none. */
export function parsePeers(text: string): number | null {
  for (const pattern of PEER_PATTERNS) {
    const match = pattern.exec(text);
    if (match?.[1] !== undefined) {
      const value = wholeNumber(match[1]);
      if (value !== null) return value;
    }
  }
  return null;
}

const SIZE_UNITS: Record<string, number> = {
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
};

/** A size such as `2.15 GB` in a stream's text, in bytes. */
export function parseSize(text: string): number | null {
  const match = /(\d+(?:[.,]\d+)?)\s*([KMGT]i?B)\b/i.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const unit = SIZE_UNITS[match[2].toLowerCase()];
  const value = Number(match[1].replace(",", "."));
  if (unit === undefined || !Number.isFinite(value)) return null;
  return Math.round(value * unit);
}

export function parseQuality(text: string): Quality | null {
  if (/\b(?:2160p|4k|uhd)\b/i.test(text)) return "2160p";
  if (/\b1080p\b/i.test(text)) return "1080p";
  if (/\b720p\b/i.test(text)) return "720p";
  if (/\b480p\b/i.test(text)) return "480p";
  return null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Sources in the form the streaming server takes: `tracker:<url>` or `dht:<hash>`. */
export function normalizeSources(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const sources = values
    .filter((value): value is string => typeof value === "string" && value.trim() !== "")
    .map((value) => {
      let decoded = value.trim();
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // keep the raw form when it is not percent-encoded
      }
      return decoded.startsWith("dht:") || decoded.startsWith("tracker:")
        ? decoded
        : `tracker:${decoded}`;
    });
  return [...new Set(sources)];
}

/** A torrent stream from an addon's stream object; null for a stream that is not a torrent. */
export function toTorrentStream(addon: string, raw: RawStream): TorrentStream | null {
  if (typeof raw.infoHash !== "string" || !isInfoHash(raw.infoHash)) return null;
  const name = text(raw.name);
  const description = text(raw.description) ?? text(raw.title);
  const combined = [name, description].filter(Boolean).join("\n");
  const hints = (raw.behaviorHints ?? {}) as { videoSize?: unknown };
  const videoSize =
    typeof hints.videoSize === "number" && hints.videoSize > 0 ? hints.videoSize : null;
  return {
    addon,
    infoHash: raw.infoHash.toLowerCase(),
    fileIdx: typeof raw.fileIdx === "number" && raw.fileIdx >= 0 ? raw.fileIdx : null,
    name,
    description,
    peers: parsePeers(combined),
    sizeBytes: videoSize ?? parseSize(combined),
    quality: parseQuality(combined),
    sources: normalizeSources(raw.sources ?? raw.announce),
  };
}

/**
 * One entry per torrent file, most peers first. A torrent several addons list
 * keeps its highest reported count; a stream with no count sorts last, in the
 * order the addons returned it.
 */
export function rankByPeers(streams: TorrentStream[]): TorrentStream[] {
  const byKey = new Map<string, TorrentStream>();
  for (const stream of streams) {
    const key = `${stream.infoHash}/${stream.fileIdx ?? "-"}`;
    const kept = byKey.get(key);
    if (!kept) {
      byKey.set(key, { ...stream });
      continue;
    }
    if ((stream.peers ?? -1) > (kept.peers ?? -1)) kept.peers = stream.peers;
    kept.sizeBytes ??= stream.sizeBytes;
    kept.quality ??= stream.quality;
    kept.sources = [...new Set([...kept.sources, ...stream.sources])];
  }
  return [...byKey.values()]
    .map((stream, order) => ({ stream, order }))
    .sort((a, b) => (b.stream.peers ?? -1) - (a.stream.peers ?? -1) || a.order - b.order)
    .map(({ stream }) => stream);
}

export interface StreamFilter {
  quality?: Quality | undefined;
  maxSizeBytes?: number | undefined;
}

export function filterStreams(streams: TorrentStream[], filter: StreamFilter): TorrentStream[] {
  return streams.filter((stream) => {
    if (filter.quality !== undefined && stream.quality !== filter.quality) return false;
    if (
      filter.maxSizeBytes !== undefined &&
      stream.sizeBytes !== null &&
      stream.sizeBytes > filter.maxSizeBytes
    ) {
      return false;
    }
    return true;
  });
}
