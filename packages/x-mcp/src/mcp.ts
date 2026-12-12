#!/usr/bin/env node
// X MCP server over stdio. It publishes AS YOUR X ACCOUNT through X's official
// API v2 — never through a browser. Auth is your own X app with OAuth 2.0
// (config.ts); every post is two-phase and gated on a human confirmation
// (gate.ts). Nothing runs on its own: the connector acts only when asked.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer } from './server';

async function main(): Promise<void> {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
  process.stderr.write(`x-mcp: fatal: ${msg}\n`);
  process.exit(1);
});
