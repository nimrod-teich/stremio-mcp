import { describeError } from "./errors.js";

type Structured = Record<string, unknown>;

/** A tool answer: the same object as text and as structured content. */
export function ok<T extends Structured>(structured: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
  };
}

export function fail(error: unknown) {
  const described = describeError(error);
  const text = described.hint ? `${described.message}. ${described.hint}` : described.message;
  return {
    content: [{ type: "text" as const, text: `Error (${described.code}): ${text}` }],
    isError: true as const,
  };
}

/** Addon and catalog text can quote links; a link can carry a token, so none is passed on. */
export function withoutLinks(text: string | null): string | null {
  return text === null ? null : text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link]");
}
