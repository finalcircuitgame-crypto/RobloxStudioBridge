import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const RELAY_URL = process.env.RSB_RELAY_URL?.replace(/\\/+$/, "");
const AGENT_URL = RELAY_URL ?? (process.env.RSB_AGENT_URL ?? "http://127.0.0.1:32145");
const REMOTE = Boolean(RELAY_URL);
const TOKEN = REMOTE ? process.env.RSB_MCP_TOKEN : process.env.RSB_TOKEN;
const REQUEST_PATH = REMOTE ? "/api/v1/mcp/requests" : "/v1/mcp/requests";
const RESULT_PATH = REMOTE ? "/api/v1/mcp/results/" : "/v1/mcp/results/";
if (!TOKEN || TOKEN.length < 32) {
  throw new Error(REMOTE
    ? "Set RSB_MCP_TOKEN to the gateway token."
    : "Set RSB_TOKEN to the same secret used by the local agent.");
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(new URL(path, AGENT_URL), {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      ...init.headers
    },
    signal: AbortSignal.timeout(8_000)
  });
}

async function callStudio(tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const created = await request(REQUEST_PATH, {
    method: "POST",
    body: JSON.stringify({ tool, args })
  });
  if (!created.ok) throw new Error(`Agent rejected request: HTTP ${created.status}`);
  const job = await created.json() as { id: string };

  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    await delay(500);
    const response = await request(`${RESULT_PATH}${encodeURIComponent(job.id)}`);
    if (response.status === 200) {
      const result = await response.json() as { ok: boolean; result?: unknown; error?: string };
      if (!result.ok) throw new Error(result.error ?? "Studio operation failed");
      return result.result;
    }
    if (response.status === 404) throw new Error("Request expired or Studio plugin did not return a result.");
  }
  throw new Error(REMOTE
    ? "Timed out waiting for Roblox Studio. Check the Windows agent and Studio plugin."
    : "Timed out waiting for Roblox Studio. Check that the plugin is running.");
}

const server = new McpServer({ name: "roblox-studio-bridge", version: "0.1.0" });

server.tool("get_studio_state", "Get the connected Roblox Studio session and current place information.", {}, async () => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_studio_state"), null, 2) }]
}));

server.tool("get_explorer_tree", "Read a bounded Explorer hierarchy snapshot. Does not modify the place.", {
  path: z.string().default("game"),
  maxDepth: z.number().int().min(1).max(8).default(4)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_explorer_tree", args), null, 2) }]
}));

server.tool("script_read", "Read the source of a Script, LocalScript, or ModuleScript by Explorer path.", {
  path: z.string().min(1).max(512)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("script_read", args), null, 2) }]
}));

server.tool("script_edit", "Replace a script's complete source. Requires confirm=true because this changes the place.", {
  path: z.string().min(1).max(512),
  source: z.string().max(200_000),
  confirm: z.literal(true)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("script_edit", args), null, 2) }]
}));

server.tool("script_create", "Create a new script under an existing parent. Requires confirm=true.", {
  parentPath: z.string().min(1).max(512),
  name: z.string().min(1).max(100),
  className: z.enum(["Script", "LocalScript", "ModuleScript"]),
  source: z.string().max(200_000),
  confirm: z.literal(true)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("script_create", args), null, 2) }]
}));

server.tool("output_get", "Retrieve recent Roblox Studio Output messages.", {
  limit: z.number().int().min(1).max(200).default(50)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("output_get", args), null, 2) }]
}));

server.tool("play_test", "Start a Studio play test. Requires confirm=true.", {
  confirm: z.literal(true),
  testMode: z.enum(["Play", "Run"]).default("Play")
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("play_test", args), null, 2) }]
}));

await server.connect(new StdioServerTransport());
