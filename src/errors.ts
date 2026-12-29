/** Machine-readable reasons a tool call can fail. */
export type ErrorCode =
  | "config"
  | "not_found"
  | "invalid_input"
  | "server_unreachable"
  | "upstream"
  | "disk"
  | "stalled"
  | "internal";

/**
 * An error whose message is safe to show to a model and a person: it never
 * carries a full URL, an account key or an addon configuration token.
 */
export class StremioMcpError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  /** The HTTP status another server refused with, when that is the reason. */
  httpStatus: number | undefined;

  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "StremioMcpError";
    this.code = code;
    this.hint = hint;
  }
}

export function describeError(error: unknown): { code: ErrorCode; message: string; hint?: string } {
  if (error instanceof StremioMcpError) {
    return error.hint === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, hint: error.hint };
  }
  if (error instanceof Error) return { code: "internal", message: error.message };
  return { code: "internal", message: String(error) };
}
