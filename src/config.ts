import os from "node:os";
import path from "node:path";
import { StremioMcpError } from "./errors.js";

export interface Config {
  /** Base URL of Stremio's streaming server, without a trailing slash. */
  serverUrl: string;
  /** Addon base URLs (the manifest URL without `/manifest.json`). */
  addonUrls: string[];
  /** Stremio account key; when set, the account's installed addons are used too. */
  authKey: string | undefined;
  apiUrl: string;
  cinemetaUrl: string;
  downloadDir: string;
  stateDir: string;
  /** Timeout for catalog, addon and streaming-server control requests. */
  requestTimeoutMs: number;
  /** A download with no new bytes for this long fails; its partial file is kept. */
  stallTimeoutMs: number;
}

type Env = Record<string, string | undefined>;

function httpUrl(name: string, value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new StremioMcpError("config", `${name} is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new StremioMcpError("config", `${name} must be an http or https URL`);
  }
  return value.replace(/\/+$/, "");
}

/** Strips `/manifest.json` and trailing slashes so every addon has one base form. */
export function addonBaseUrl(value: string): string {
  const base = httpUrl("An addon URL", value.trim().replace(/^stremio:\/\//, "https://"));
  return base.replace(/\/manifest\.json$/, "");
}

function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function defaultStateDir(env: Env): string {
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "stremio-mcp");
  }
  if (process.platform === "win32") {
    const base = env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "stremio-mcp");
  }
  const base = env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state");
  return path.join(base, "stremio-mcp");
}

function positiveInt(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new StremioMcpError("config", `${name} must be a positive whole number`);
  }
  return parsed;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function loadConfig(env: Env = process.env): Config {
  const addonUrls = (env.STREMIO_ADDONS ?? "")
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map(addonBaseUrl);

  return {
    serverUrl: httpUrl(
      "STREMIO_SERVER_URL",
      nonEmpty(env.STREMIO_SERVER_URL) ?? "http://127.0.0.1:11470",
    ),
    addonUrls: [...new Set(addonUrls)],
    authKey: nonEmpty(env.STREMIO_AUTH_KEY),
    apiUrl: httpUrl("STREMIO_API_URL", nonEmpty(env.STREMIO_API_URL) ?? "https://api.strem.io"),
    cinemetaUrl: httpUrl(
      "STREMIO_CINEMETA_URL",
      nonEmpty(env.STREMIO_CINEMETA_URL) ?? "https://v3-cinemeta.strem.io",
    ),
    downloadDir: path.resolve(
      expandHome(
        nonEmpty(env.STREMIO_MCP_DOWNLOAD_DIR) ?? path.join(os.homedir(), "Downloads", "Stremio"),
      ),
    ),
    stateDir: path.resolve(expandHome(nonEmpty(env.STREMIO_MCP_STATE_DIR) ?? defaultStateDir(env))),
    requestTimeoutMs: positiveInt(
      "STREMIO_MCP_REQUEST_TIMEOUT_MS",
      env.STREMIO_MCP_REQUEST_TIMEOUT_MS,
      15_000,
    ),
    stallTimeoutMs: positiveInt(
      "STREMIO_MCP_STALL_TIMEOUT_MS",
      env.STREMIO_MCP_STALL_TIMEOUT_MS,
      10 * 60_000,
    ),
  };
}
