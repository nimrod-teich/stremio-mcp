/**
 * A live check of the built server, over stdio, the way an MCP client runs it.
 *
 *   npm run build && npm run smoke
 *   npm run smoke -- --download <info hash>   also download one torrent and wait for it
 *
 * It lists the tools, reads stremio_status and searches the catalog. The
 * download step needs the Stremio desktop app running.
 */
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const entry = fileURLToPath(new URL("../dist/main.js", import.meta.url));
const downloadAt = process.argv.indexOf("--download");
const infoHash = downloadAt === -1 ? undefined : process.argv[downloadAt + 1];

const passed = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[0].startsWith("STREMIO_") && entry[1] !== undefined,
  ),
);
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [entry],
  env: { ...getDefaultEnvironment(), ...passed },
});
const client = new Client({ name: "stremio-mcp-smoke", version: "1.0.0" });

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const first = result.content[0];
  if (result.isError) throw new Error(first?.type === "text" ? first.text : `${name} failed`);
  return (result.structuredContent ?? {}) as Record<string, unknown>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log(`tools: ${tools.map((tool) => tool.name).join(", ")}`);

  const status = await call("stremio_status");
  console.log("status:", JSON.stringify(status));

  const search = await call("stremio_search", { query: "sintel", limit: 3 });
  console.log("search:", JSON.stringify(search.titles));

  if (infoHash) {
    const started = await call("stremio_download", { info_hash: infoHash });
    const job = started.job as { job_id: string };
    console.log(`download: ${started.status} ${job.job_id}`);
    for (;;) {
      const { downloads } = await call("stremio_downloads", { job_id: job.job_id });
      const [download] = downloads as Record<string, unknown>[];
      console.log(
        `  ${download?.state} ${download?.percent ?? 0}% ` +
          `${Math.round(Number(download?.speed_bytes_per_second ?? 0) / 1024)} KiB/s ` +
          `peers ${download?.connected_peers ?? "-"}`,
      );
      if (
        download?.state !== "downloading" &&
        download?.state !== "connecting" &&
        download?.state !== "queued"
      ) {
        if (download?.state !== "completed") throw new Error(String(download?.error));
        console.log(`  saved: ${download.file_name} (${download.total_bytes} bytes)`);
        break;
      }
      await sleep(5000);
    }
  }
  console.log("smoke: ok");
} finally {
  await client.close();
}
