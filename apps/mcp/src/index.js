#!/usr/bin/env node

/**
 * Root MCP Server — stdio entrypoint (published as @useroothq/mcp).
 *
 * Runs locally and is launched by the client via `npx -y @useroothq/mcp`. The
 * workspace API key comes from the env. For the hosted, multi-tenant HTTP
 * variant see http.js; the tools themselves live in server.js.
 *
 * Required env:
 *   ROOT_API_KEY   — workspace API key (Settings -> API Keys)
 * Optional:
 *   ROOT_API_URL   — API base URL (default: https://api.useroothq.com)
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { validateConfig } from "./client.js";
import { createServer } from "./server.js";
import { get } from "./client.js";
import { allowedTools } from "./toolHints.js";

// Advisory only — don't hard-exit if there's no key yet. The user may register
// the MCP first and sign in after (`npx @useroothq/cli login`); the server must
// already be running so the key (resolved per-call from env or ~/.root/config.json)
// is picked up without a restart.
try {
  validateConfig();
} catch (err) {
  console.error(`[root] ${err.message}`);
}

// ROOT_TOOLSET=all serves every tool and ROOT_TOOLSET=read the read-only set; unset, the everyday
// core. The hosted variant reads the same from ?toolset=. See server.js createServer({toolset}).
const skills = (await get("/v2/desk", { peek: 1 }).catch(() => null))?.skills ?? [];
const server = createServer({
  tools: await allowedTools(() => get("/v2/workspace/whoami", { capability_check: 1 })),
  skills,
  toolset: ["all", "read"].includes(process.env.ROOT_TOOLSET) ? process.env.ROOT_TOOLSET : "core",
});
const transport = new StdioServerTransport();
await server.connect(transport);
