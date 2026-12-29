import { describe, expect, it } from "vitest";
import {
  filterStreams,
  normalizeSources,
  parsePeers,
  parseQuality,
  parseSize,
  rankByPeers,
  type TorrentStream,
  toTorrentStream,
} from "../src/streams.js";
import { hash } from "./helpers/fakes.js";

describe("parsePeers", () => {
  it.each([
    ["Night.of.the.Living.Dead.1968.1080p\n👤 214 💾 2.15 GB ⚙️ Tracker", 214],
    ["👥 12 | 1.4 GB", 12],
    ["🌱 3", 3],
    ["Seeders: 1,234 / Leechers: 20", 1234],
    ["45 seeds", 45],
    ["Seeds=45", 45],
    ["Peers: 9", 9],
    ["1,204 seeders", 1204],
    ["1080p | S: 88 L: 4", 88],
    ["[S:7/L:1]", 7],
    ["👤 0", 0],
  ])("reads the count in %j", (text, expected) => {
    expect(parsePeers(text)).toBe(expected);
  });

  it.each([
    ["Sintel.2010.1080p.x264"],
    ["DTS: 5.1 audio"],
    ["Season 2 Episode 4"],
    ["The.Bad.Seed.1956.1080p.mkv"],
    ["Seed 2007 1080p"],
    ["Peers 2019 WEB-DL"],
    ["1080p seeds of change"],
    [""],
  ])("finds no count in %j", (text) => {
    expect(parsePeers(text)).toBeNull();
  });
});

describe("parseSize and parseQuality", () => {
  it("reads sizes in binary units", () => {
    expect(parseSize("💾 2.15 GB")).toBe(Math.round(2.15 * 1024 ** 3));
    expect(parseSize("700 MB")).toBe(700 * 1024 ** 2);
    expect(parseSize("1,5 GiB")).toBe(Math.round(1.5 * 1024 ** 3));
    expect(parseSize("no size here")).toBeNull();
  });

  it("reads the quality", () => {
    expect(parseQuality("Movie 2160p HDR")).toBe("2160p");
    expect(parseQuality("Movie 4K")).toBe("2160p");
    expect(parseQuality("Movie.1080p.BluRay")).toBe("1080p");
    expect(parseQuality("Movie")).toBeNull();
  });
});

describe("toTorrentStream", () => {
  it("builds a stream from an addon's object", () => {
    const stream = toTorrentStream("Fixture", {
      name: "Fixture\n1080p",
      title: "Sintel.2010.1080p.mkv\n👤 31 💾 1.1 GB",
      infoHash: hash("A"),
      fileIdx: 2,
      sources: ["tracker:udp://tracker.example:1337/announce", "udp://other.example:80"],
    });
    expect(stream).toMatchObject({
      addon: "Fixture",
      infoHash: hash("a"),
      fileIdx: 2,
      peers: 31,
      quality: "1080p",
      sources: ["tracker:udp://tracker.example:1337/announce", "tracker:udp://other.example:80"],
    });
  });

  it("prefers description to the older title field and videoSize to parsed text", () => {
    const stream = toTorrentStream("Fixture", {
      description: "Seeders: 5",
      title: "Seeders: 99",
      infoHash: hash("b"),
      behaviorHints: { videoSize: 12345 },
    });
    expect(stream?.peers).toBe(5);
    expect(stream?.sizeBytes).toBe(12345);
    expect(stream?.fileIdx).toBeNull();
  });

  it("returns null for a stream that is not a torrent", () => {
    expect(toTorrentStream("Fixture", { url: "https://cdn.example/video.mp4" })).toBeNull();
    expect(toTorrentStream("Fixture", { infoHash: "not-a-hash" })).toBeNull();
  });
});

describe("normalizeSources", () => {
  it("keeps dht and tracker sources and prefixes bare trackers", () => {
    expect(normalizeSources(["dht:abc", "tracker:udp://a", "udp%3A%2F%2Fb", "udp://a"])).toEqual([
      "dht:abc",
      "tracker:udp://a",
      "tracker:udp://b",
    ]);
    expect(normalizeSources(undefined)).toEqual([]);
  });
});

function stream(overrides: Partial<TorrentStream>): TorrentStream {
  return {
    addon: "A",
    infoHash: hash("a"),
    fileIdx: null,
    name: null,
    description: null,
    peers: null,
    sizeBytes: null,
    quality: null,
    sources: [],
    ...overrides,
  };
}

describe("rankByPeers", () => {
  it("puts the most peers first and streams with no count last, in addon order", () => {
    const ranked = rankByPeers([
      stream({ infoHash: hash("1"), peers: null }),
      stream({ infoHash: hash("2"), peers: 5 }),
      stream({ infoHash: hash("3"), peers: 90 }),
      stream({ infoHash: hash("4"), peers: null }),
      stream({ infoHash: hash("5"), peers: 0 }),
    ]);
    expect(ranked.map((entry) => entry.infoHash[0])).toEqual(["3", "2", "5", "1", "4"]);
  });

  it("keeps one entry per torrent file with its highest count and all its sources", () => {
    const ranked = rankByPeers([
      stream({ addon: "A", peers: 4, sources: ["tracker:a"] }),
      stream({ addon: "B", peers: 40, sources: ["tracker:b"], quality: "720p" }),
      stream({ addon: "C", fileIdx: 1, peers: 1 }),
    ]);
    expect(ranked).toHaveLength(2);
    expect(ranked[0]).toMatchObject({
      addon: "A",
      peers: 40,
      quality: "720p",
      sources: ["tracker:a", "tracker:b"],
    });
  });
});

describe("filterStreams", () => {
  it("filters by quality and by size, keeping streams of unknown size", () => {
    const streams = [
      stream({ infoHash: hash("1"), quality: "1080p", sizeBytes: 5 * 1024 ** 3 }),
      stream({ infoHash: hash("2"), quality: "1080p", sizeBytes: 1024 ** 3 }),
      stream({ infoHash: hash("3"), quality: "720p", sizeBytes: null }),
    ];
    expect(filterStreams(streams, { quality: "1080p" })).toHaveLength(2);
    expect(
      filterStreams(streams, { maxSizeBytes: 2 * 1024 ** 3 }).map((entry) => entry.infoHash[0]),
    ).toEqual(["2", "3"]);
  });
});
