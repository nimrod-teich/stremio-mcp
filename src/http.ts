import { StremioMcpError } from "./errors.js";

export type FetchLike = typeof fetch;

/**
 * The scheme and host of a URL, for messages. Addon URLs carry configuration
 * tokens in their path, so a path never reaches a message or a tool result.
 */
export function safeOrigin(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "an invalid URL";
  }
}

export interface JsonRequest {
  method?: "GET" | "POST";
  body?: unknown;
  timeoutMs: number;
  fetchImpl?: FetchLike;
  /** What the request reaches, for the error message: "the streaming server". */
  what?: string;
}

/** As fetchJson, but an HTTP 404 is an answer: null. */
export async function fetchJsonOrMissing<T = unknown>(
  url: string,
  request: JsonRequest,
): Promise<T | null> {
  try {
    return await fetchJson<T>(url, request);
  } catch (error) {
    if (error instanceof StremioMcpError && error.httpStatus === 404) return null;
    throw error;
  }
}

export async function fetchJson<T = unknown>(url: string, request: JsonRequest): Promise<T> {
  const fetchImpl = request.fetchImpl ?? fetch;
  const what = request.what ?? safeOrigin(url);
  const init: RequestInit = {
    method: request.method ?? "GET",
    signal: AbortSignal.timeout(request.timeoutMs),
    headers: { accept: "application/json" },
  };
  if (request.body !== undefined) {
    init.body = JSON.stringify(request.body);
    init.headers = { ...init.headers, "content-type": "application/json" };
  }

  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new StremioMcpError(
      "upstream",
      timedOut
        ? `${what} did not answer within ${Math.round(request.timeoutMs / 1000)} s`
        : `${what} could not be reached`,
    );
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const refused = new StremioMcpError("upstream", `${what} answered HTTP ${response.status}`);
    refused.httpStatus = response.status;
    throw refused;
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new StremioMcpError("upstream", `${what} did not answer with JSON`);
  }
}
