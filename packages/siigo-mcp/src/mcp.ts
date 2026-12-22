#!/usr/bin/env node
// Siigo MCP server over stdio. It talks to Siigo's official API with your own
// API credential (config.ts), only to https://api.siigo.com (api.ts). Every
// write is two-phase and gated on a human confirmation (gate.ts), and refused
// when the declared environment does not match the credential. Nothing runs
// on its own: the connector acts only when asked.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer } from './server';

async function main(): Promise<void> {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
  process.stderr.write(`siigo-mcp: fatal: ${msg}\n`);
  process.exit(1);
});
