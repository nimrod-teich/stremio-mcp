import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveTitle, type Title } from "../src/cinemeta.js";
import { addonBaseUrl, loadConfig } from "../src/config.js";
import { detailLink, openerCommand } from "../src/open.js";
import { pickFile } from "../src/streaming-server.js";

function title(id: string, name: string, year: number | null): Title {
  return { id, name, type: "movie", year };
}

describe("resolveTitle", () => {
  const results = [
    title("tt0000001", "The Lost World", 1925),
    title("tt0000002", "The Lost World", 1960),
    title("tt0000003", "The Lost World: Returns", 1999),
    title("tt0000004", "Sintel", 2010),
  ];

  it("matches the one title with exactly this name", () => {
    expect(resolveTitle(results, "sintel")).toEqual({ kind: "match", title: results[3] });
  });

  it("ignores case, accents and punctuation", () => {
    const accented = [title("tt0000009", "Amélie & Co.", 2001)];
    expect(resolveTitle(accented, "amelie and co").kind).toBe("match");
  });

  it("never guesses between titles that share a name", () => {
    const resolution = resolveTitle(results, "The Lost World");
    expect(resolution.kind).toBe("ambiguous");
    expect(resolution.kind === "ambiguous" && resolution.candidates.map((c) => c.year)).toEqual([
      1925, 1960,
    ]);
  });

  it("uses the year to choose", () => {
    expect(resolveTitle(results, "The Lost World", 1960)).toEqual({
      kind: "match",
      title: results[1],
    });
  });

  it("returns every candidate when no name is an exact match", () => {
    const resolution = resolveTitle(results, "lost");
    expect(resolution.kind === "ambiguous" && resolution.candidates).toHaveLength(4);
  });

  it("takes a single result even when its name differs", () => {
    expect(resolveTitle([results[3] as Title], "sintle").kind).toBe("match");
  });

  it("says none when nothing fits", () => {
    expect(resolveTitle([], "anything").kind).toBe("none");
    expect(resolveTitle(results, "Sintel", 1950).kind).toBe("none");
  });
});

describe("loadConfig", () => {
  it("has working defaults", () => {
    const config = loadConfig({});
    expect(config.serverUrl).toBe("http://127.0.0.1:11470");
    expect(config.addonUrls).toEqual([]);
    expect(config.authKey).toBeUndefined();
    expect(config.downloadDir).toBe(path.join(os.homedir(), "Downloads", "Stremio"));
  });

  it("reads addon URLs separated by commas or new lines, as base URLs, once each", () => {
    const config = loadConfig({
      STREMIO_ADDONS:
        "https://a.example/cfg/manifest.json, stremio://b.example/manifest.json\nhttps://a.example/cfg/",
    });
    expect(config.addonUrls).toEqual(["https://a.example/cfg", "https://b.example"]);
  });

  it("expands a home-relative directory and trims the server URL", () => {
    const config = loadConfig({
      STREMIO_MCP_DOWNLOAD_DIR: "~/Films",
      STREMIO_SERVER_URL: "http://localhost:11470/",
      STREMIO_AUTH_KEY: "  key  ",
    });
    expect(config.downloadDir).toBe(path.join(os.homedir(), "Films"));
    expect(config.serverUrl).toBe("http://localhost:11470");
    expect(config.authKey).toBe("key");
  });

  it("refuses values that cannot work", () => {
    expect(() => loadConfig({ STREMIO_SERVER_URL: "ftp://host" })).toThrow(/http or https/);
    expect(() => loadConfig({ STREMIO_ADDONS: "not a url" })).toThrow(/not a valid URL/);
    expect(() => loadConfig({ STREMIO_MCP_STALL_TIMEOUT_MS: "-1" })).toThrow(/positive/);
    expect(() => addonBaseUrl("javascript:alert(1)")).toThrow();
  });
});

describe("pickFile", () => {
  const files = [
    { name: "sample.mkv", path: "sample.mkv", length: 10 },
    { name: "extras.zip", path: "extras.zip", length: 900 },
    { name: "movie.mkv", path: "movie.mkv", length: 500 },
  ];

  it("takes the addon's index when there is one", () => {
    expect(pickFile(files, 0)).toBe(0);
    expect(() => pickFile(files, 9)).toThrow(/no file at index 9/);
  });

  it("takes the largest video file otherwise, and the largest file when none is a video", () => {
    expect(pickFile(files, null)).toBe(2);
    expect(pickFile([files[1] as (typeof files)[number]], null)).toBe(0);
    expect(() => pickFile([], null)).toThrow(/no files/);
  });
});

describe("links into the app", () => {
  it("builds the detail links Stremio's core defines", () => {
    expect(detailLink("tt0063350", "movie")).toBe("stremio:///detail/movie/tt0063350");
    expect(detailLink("tt0944947", "series", 1, 2)).toBe(
      "stremio:///detail/series/tt0944947/tt0944947%3A1%3A2",
    );
  });

  it("uses each platform's own opener", () => {
    expect(openerCommand("darwin", "stremio:///x")).toEqual(["open", ["stremio:///x"]]);
    expect(openerCommand("linux", "stremio:///x")).toEqual(["xdg-open", ["stremio:///x"]]);
    expect(openerCommand("win32", "stremio:///x")[0]).toBe("rundll32");
  });
});
