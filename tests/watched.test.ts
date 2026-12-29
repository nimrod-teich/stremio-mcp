import { describe, expect, it } from "vitest";
import { countWatched, parseWatchedField, watchedFlags } from "../src/watched.js";

const ids = (count: number, season = 1, from = 1, title = "tt9000001") =>
  Array.from({ length: count }, (_, index) => `${title}:${season}:${index + from}`);

const flags = (serialized: string, videoIds: string[]) => {
  const read = watchedFlags(parseWatchedField(serialized), videoIds);
  return read === null ? null : read.map((flag) => (flag ? "1" : "0")).join("");
};

/**
 * Every expected value below was printed by Stremio's own code, the
 * `stremio-watched-bitfield` crate of stremio-core, for the same string and
 * episode list. Strings whose anchor is the last episode were written by the
 * older JavaScript package; the others by the crate, which anchors on the
 * last watched episode.
 */
const A = "tt9000001:1:7:7:eJzzZwAAAKAAUA==";
const A_OLD = "tt9000001:1:10:10:eJzzZwAAAKAAUA==";
const E = "tt9000002:2:3:11:eJz7yw4AAgMBBQ==";
const E_IDS = [
  "tt9000002:0:1",
  "tt9000002:0:2",
  ...ids(6, 1, 1, "tt9000002"),
  ...ids(4, 2, 1, "tt9000002"),
];

describe("watched flags", () => {
  it("reads the flags of an unchanged episode list", () => {
    expect(flags(A, ids(10))).toBe("1111001000");
    expect(flags(A_OLD, ids(10))).toBe("1111001000");
    expect(flags("tt9000001:2:19:22:eJzznKQGAAIoAQI=", [...ids(3), ...ids(20, 2)])).toBe(
      "10010010010010010110010",
    );
    expect(flags("tt9000001:2:20:23:eJzznKQGAAIoAQI=", [...ids(3), ...ids(20, 2)])).toBe(
      "10010010010010010110010",
    );
    expect(flags("tt9000001:1:12:12:eJz7zw8AAg8BDw==", ids(12))).toBe("111111111111");
    expect(flags("tt2934286:1:5:5:eJyTZwAAAEAAIA==", ids(9, 1, 1, "tt2934286"))).toBe("111110000");
    expect(flags(E, E_IDS)).toBe("101111111110");
  });

  it("lines the flags up again when episodes were added in front", () => {
    const withSpecials = ["tt9000001:0:1", "tt9000001:0:2", ...ids(10)];
    expect(flags(A, withSpecials)).toBe("001111001000");
    expect(flags(A_OLD, withSpecials)).toBe("001111001000");
    const oneMoreSpecial = [...E_IDS.slice(0, 2), "tt9000002:0:3", ...E_IDS.slice(2)];
    expect(flags(E, oneMoreSpecial)).toBe("0101111111110");
  });

  it("lines the flags up again when episodes were added at the end or dropped in front", () => {
    expect(flags(A, [...ids(10), ...ids(4, 1, 11)])).toBe("11110010000000");
    expect(flags(A, ids(10).slice(2))).toBe("11001000");
    expect(flags(A_OLD, ids(10).slice(2))).toBe("11001000");
  });

  it("reads a shortened list as Stremio does, flags past its end dropped", () => {
    const lastTwoWatched = "tt9000001:1:10:10:eJzzZwYAAKMAUw==";
    expect(flags(lastTwoWatched, ids(10))).toBe("1111001011");
    expect(flags(lastTwoWatched, ids(10).slice(2))).toBe("11001000");
  });

  it("depends on the order of the list it is read against", () => {
    const viewingOrder = [...E_IDS.slice(2), ...E_IDS.slice(0, 2)];
    expect(flags(E, viewingOrder)).toBe("111111111000");
  });

  it("answers unknown, not unwatched, when watched episodes cannot be placed", () => {
    expect(flags(A, ids(10, 3))).toBeNull();
  });

  it("answers nothing watched for an empty field, whatever its anchor", () => {
    expect(flags("tt9000001:1:5:5:eJxjAAAAAQAB", ids(5))).toBe("00000");
    expect(flags("undefined:1:eJwDAAAAAAE=", ids(5))).toBe("00000");
    expect(watchedFlags(null, ids(3))).toEqual([false, false, false]);
  });

  it("counts watched episodes without an episode list", () => {
    const parsed = (serialized: string) => {
      const field = parseWatchedField(serialized);
      if (!field) throw new Error("not a watched field");
      return field;
    };
    expect(countWatched(parsed(A))).toBe(5);
    expect(countWatched(parsed(E))).toBe(10);
    expect(countWatched(parsed("tt9000001:1:5:5:eJxjAAAAAQAB"))).toBe(0);
  });

  it("keeps the colons of the anchor's video id", () => {
    expect(parseWatchedField("tt7767422:3:8:24:eJz7//8/AAX9Av4=")).toMatchObject({
      anchorVideo: "tt7767422:3:8",
      anchorLength: 24,
    });
  });

  it("refuses a string that is not a watched field", () => {
    expect(parseWatchedField("eJxjAAAAAQAB")).toBeNull();
    expect(parseWatchedField("tt9000001:1:3:3:not-base64!!")).toBeNull();
    expect(parseWatchedField("tt9000001:1:3:x:eJxjAAAAAQAB")).toBeNull();
    expect(parseWatchedField("tt9000001:1:3:3:AAAA")).toBeNull();
    expect(parseWatchedField("")).toBeNull();
  });
});
