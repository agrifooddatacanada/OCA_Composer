#!/usr/bin/env node
import { isMainThread } from "node:worker_threads";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, readConfig } from "./lib/config.js";
import { createServer, SERVER_VERSION } from "./server.js";

// stdout is the MCP JSON-RPC channel; any stray console output there corrupts the session.
console.log = console.error;
console.info = console.error;
console.debug = console.error;

// Validation workers load this file too (see validateDatasetWithTimeout); only the main
// thread runs the server.
if (isMainThread) {
  let config;
  try {
    config = readConfig();
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    process.stderr.write(`[oca-composer-mcp] ${err.message}\n`);
    process.exit(1);
  }

  const server = createServer({ config });
  await server.connect(new StdioServerTransport());
  const files = config.allowedDirs
    ? `files limited to ${config.allowedDirs.join(", ")}`
    : "files not restricted";
  process.stderr.write(
    `[oca-composer-mcp] v${SERVER_VERSION} ready on stdio (bundle service ${config.bundleServiceUrl}; ${files})\n`
  );
}
