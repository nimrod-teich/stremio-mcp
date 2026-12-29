#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.js";
import { JobStore } from "./downloads/store.js";
import { runWorker } from "./downloads/worker.js";
import { describeError } from "./errors.js";
import { openWithSystem } from "./open.js";
import { buildServer, packageVersion, SERVER_NAME } from "./server.js";

const HELP = `${SERVER_NAME} ${packageVersion()}
An MCP server for the Stremio desktop app. It speaks MCP over stdio.

Usage:
  stremio-mcp              serve MCP on stdin and stdout
  stremio-mcp --version    print the version
  stremio-mcp --help       print this text

Configuration is read from the environment; see the README.`;

/*
 * | Argument        | What runs                                           |
 * |-----------------|-----------------------------------------------------|
 * | (none)          | the MCP server, on stdio                            |
 * | worker <job id> | one download, started by the server for itself      |
 * | --version, -v   | the version                                         |
 * | --help, -h      | the usage text                                      |
 */
async function main(argv: string[]): Promise<number> {
  const [command, argument] = argv;

  if (command === "--version" || command === "-v") {
    process.stdout.write(`${packageVersion()}\n`);
    return 0;
  }
  if (command === "--help" || command === "-h") {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }

  const config = loadConfig();
  const store = new JobStore(config.stateDir);

  if (command === "worker") {
    if (!argument) {
      process.stderr.write("worker needs a job id\n");
      return 2;
    }
    const job = await runWorker(config, store, argument);
    process.stderr.write(`${job.id} ${job.state}${job.error ? `: ${job.error}` : ""}\n`);
    return job.state === "completed" || job.state === "cancelled" ? 0 : 1;
  }
  if (command !== undefined) {
    process.stderr.write(`unknown argument ${command}\n\n${HELP}\n`);
    return 2;
  }

  await store.init();
  // stdout carries the protocol; everything for a person goes to stderr.
  serveStdio(() => buildServer({ config, store, openLink: openWithSystem }), {
    onerror: (error) => process.stderr.write(`${SERVER_NAME}: ${error.message}\n`),
  });
  return -1;
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (error: unknown) => {
    const described = describeError(error);
    process.stderr.write(
      `${SERVER_NAME}: ${described.message}${described.hint ? `. ${described.hint}` : ""}\n`,
    );
    process.exitCode = 1;
  },
);
