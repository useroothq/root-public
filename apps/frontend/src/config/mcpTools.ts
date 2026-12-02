// The tools the hosted MCP server lists (GET-626), in the order tools/list returns them.
//
// Mirrors PLUGIN_TOOLS in apps/mcp/src/server.js — the registry createServer() registers from.
// tests/mcpTools.test.ts reads that file and fails when the two drift, so the Connect over MCP
// dialog never quotes a tool the server doesn't have, or a count it doesn't list.
export const MCP_TOOLS: readonly string[] = [
  // The everyday set (GET-1712).
  "whoami", "brain", "context", "search", "find", "conversations", "score", "record", "sql", "my_desk",
  // Listed and callable with toolset=all.
  "activity", "inbox", "tasks", "assign", "records", "webhooks", "plays",
];
