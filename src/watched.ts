import { inflateSync } from "node:zlib";

/**
 * Stremio stores which episodes of a title were watched as one string,
 * `{anchor video id}:{anchor length}:{base64 of zlib-packed bits}`. Bit N is
 * episode N of the title's episode list, lowest bit of each byte first. The
 * anchor names one episode and its position, so the bits can be lined up
 * again after the catalog adds or drops episodes.
 */
export interface WatchedField {
  anchorVideo: string;
  anchorLength: number;
  bits: Uint8Array;
}

/** No episode list packs to more than a few hundred bytes. */
const MAX_PACKED_BYTES = 1024 * 1024;

/** Null for a string that is not a watched field. */
export function parseWatchedField(serialized: string): WatchedField | null {
  // A video id holds colons itself, so the two last parts are cut from the end.
  const parts = serialized.split(":");
  if (parts.length < 3) return null;
  const packed = parts.pop() ?? "";
  const anchorLength = Number(parts.pop());
  if (!Number.isInteger(anchorLength) || anchorLength < 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(packed)) return null;
  try {
    const bits = inflateSync(Buffer.from(packed, "base64"), { maxOutputLength: MAX_PACKED_BYTES });
    return { anchorVideo: parts.join(":"), anchorLength, bits: new Uint8Array(bits) };
  } catch {
    return null;
  }
}

function bit(bits: Uint8Array, index: number): boolean {
  const byte = bits[index >> 3];
  return byte !== undefined && (byte & (1 << (index & 7))) !== 0;
}

/** How many episodes the field marks as watched, whatever the episode list is. */
export function countWatched(field: WatchedField): number {
  let count = 0;
  for (const byte of field.bits) {
    for (let value = byte; value > 0; value >>= 1) count += value & 1;
  }
  return count;
}

/**
 * One flag per video id, in the order given. Null when the field marks
 * episodes as watched but its anchor is not in the list: the bits cannot be
 * lined up then, and "unknown" must not read as "nothing watched".
 */
export function watchedFlags(field: WatchedField | null, videoIds: string[]): boolean[] | null {
  if (field === null || countWatched(field) === 0) return videoIds.map(() => false);
  const anchorIndex = videoIds.indexOf(field.anchorVideo);
  if (anchorIndex === -1) return null;
  const offset = field.anchorLength - anchorIndex - 1;
  return videoIds.map((_, index) => {
    const previous = index + offset;
    return previous >= 0 && previous < videoIds.length && bit(field.bits, previous);
  });
}
