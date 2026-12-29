import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { registerTools, type ToolDeps } from "./tools.js";

export const SERVER_NAME = "stremio-mcp";

export function packageVersion(): string {
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version?: unknown };
  return typeof manifest.version === "string" ? manifest.version : "0.0.0";
}

const INSTRUCTIONS = [
  "Tools for the Stremio desktop app on this machine.",
  "To download a title by name, call stremio_download with query: it picks the stream with the most reported peers and returns a job_id at once; report progress with stremio_downloads.",
  "It never guesses. When it answers needs_title_choice, ask which title is meant (or use the year given) and call again with imdb_id. When it answers no_peer_counts, show the streams and call again with the chosen info_hash.",
  "A peer count is what an addon reports for a stream, not a measurement.",
  "When a tool fails, stremio_status says whether Stremio is running and whether stream addons are configured.",
].join(" ");

export function buildServer(deps: ToolDeps): McpServer {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      title: "Stremio",
      version: packageVersion(),
      websiteUrl: "https://github.com/nimrod-teich/stremio-mcp",
    },
    { instructions: INSTRUCTIONS, capabilities: { tools: {} } },
  );
  registerTools(server, deps);
  return server;
}
