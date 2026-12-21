// The shared server factory. Every transport builds its server through here, so
// tool registration never touches transport concerns. The protocol-visible
// name is the bare 'siigo'.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools } from './tools';
import { VERSION } from './version';

export function buildServer(): McpServer {
  const server = new McpServer({ name: 'siigo', version: VERSION });
  registerTools(server);
  return server;
}
