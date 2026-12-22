import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const RELAY_URL = process.env.RSB_RELAY_URL?.replace(/\/+$/, "");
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

  const deadline = Date.now() + (tool === "publish_place" ? 55_000 : 35_000);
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

server.tool("publish_place", "Publish the selected Roblox place using Roblox Studio's native MCP publishing capability. This updates the live experience. Requires confirm=true; Roblox Studio must have its native MCP server enabled and publishing permission granted.", {
  confirm: z.literal(true),
  studioId: z.string().min(1).max(128).optional()
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("publish_place", args), null, 2) }]
}));

server.tool("get_studio_state", "Get the connected Roblox Studio session and current place information.", {}, async () => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_studio_state"), null, 2) }]
}));

server.tool("get_explorer_tree", "Read a bounded Explorer hierarchy snapshot. Does not modify the place.", {
  path: z.string().default("game"),
  maxDepth: z.number().int().min(1).max(8).default(4)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_explorer_tree", args), null, 2) }]
}));
server.tool("get_runtime_snapshot", "Inspect the DataModel visible during Play/Run, including test status, players, character positions, camera, Workspace contents, scripts, and recent logs.", {}, async () => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_runtime_snapshot"), null, 2) }]
}));
server.tool("get_runtime_tree", "Read a bounded runtime Explorer tree with useful instance properties and attributes. Use during Play/Run to inspect live objects.", {
  path: z.string().min(1).max(512).default("game.Workspace"),
  maxDepth: z.number().int().min(1).max(8).default(4),
  maxNodes: z.number().int().min(1).max(1000).default(250)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_runtime_tree", args), null, 2) }]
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


server.tool("get_selection", "Read the objects currently selected in Roblox Studio.", {}, async () => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_selection"), null, 2) }]
}));
server.tool("get_properties", "Read a list of properties from an Instance by Explorer path.", {
  path: z.string().min(1).max(512),
  properties: z.array(z.string().min(1).max(100)).min(1).max(50)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_properties", args), null, 2) }]
}));
server.tool("set_properties", "Set Instance properties. This modifies the place and requires confirm=true. Typed values can use {type:'Vector3',x,y,z}, {type:'Color3',r,g,b}, {type:'Vector2',x,y}, {type:'UDim2',xScale,xOffset,yScale,yOffset}, {type:'CFrame',components:[12 numbers]}, or {type:'EnumItem',enumType:'Enum.Material',name:'Plastic'}.", {
  path: z.string().min(1).max(512),
  properties: z.record(z.unknown()),
  confirm: z.literal(true)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("set_properties", args), null, 2) }]
}));
server.tool("create_instance", "Create an Instance under an existing parent. This modifies the place and requires confirm=true.", {
  parentPath: z.string().min(1).max(512),
  name: z.string().min(1).max(100),
  className: z.string().min(1).max(100),
  properties: z.record(z.unknown()).optional(),
  confirm: z.literal(true)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("create_instance", args), null, 2) }]
}));
server.tool("delete_instance", "Destroy an Instance by path. The DataModel root is protected; requires confirm=true.", {
  path: z.string().min(1).max(512),
  confirm: z.literal(true)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("delete_instance", args), null, 2) }]
}));
server.tool("search_instances", "Search descendants by partial name and/or exact class name.", {
  query: z.string().max(200).default(""),
  className: z.string().max(100).optional(),
  rootPath: z.string().min(1).max(512).default("game"),
  limit: z.number().int().min(1).max(100).default(50)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("search_instances", args), null, 2) }]
}));
server.tool("search_scripts", "Search Script, LocalScript, and ModuleScript source for a literal text query.", {
  query: z.string().min(1).max(500),
  rootPath: z.string().min(1).max(512).default("game"),
  limit: z.number().int().min(1).max(50).default(25)
}, async (args) => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("search_scripts", args), null, 2) }]
}));
server.tool("stop_test", "Stop the active Roblox Studio Play/Run test using Studio's Shift+F5 shortcut on the Windows host.", {}, async () => {
  if (REMOTE) {
    const value = await callStudio("stop_test");
    return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
  }
  const response = await request("/v1/mcp/control", { method: "POST", body: JSON.stringify({ tool: "stop_test", args: {} }) });
  if (!response.ok) throw new Error(`Stop test failed: HTTP ${response.status}`);
  const value = await response.json() as { result: unknown };
  return { content: [{ type: "text", text: JSON.stringify(value.result, null, 2) }] };
});
server.tool("capture_screenshot", "Capture a PNG from a specific connected Roblox Studio window. Pass studioId from list_studio_sessions; defaults to the selected Studio session.", {
  studioId: z.string().min(1).max(128).optional()
}, async (args) => {
  const value = await callStudio("capture_screenshot", args) as { data?: string; mimeType?: string; width?: number; height?: number };
  if (!value?.data || value.mimeType !== "image/png") throw new Error("Studio did not return a PNG screenshot.");
  return {
    content: [
      { type: "image", data: value.data, mimeType: "image/png" },
      { type: "text", text: JSON.stringify({ width: value.width, height: value.height, format: "PNG" }) }
    ]
  };
});
server.tool("get_performance_stats", "Read Roblox Studio runtime, memory, physics FPS, and Instance-count metrics.", {}, async () => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_performance_stats"), null, 2) }]
}));


server.tool("get_instance_path", "Resolve an Instance path and return its class, parent, and ancestor chain.", {
  path: z.string().min(1).max(512)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("get_instance_path", args), null, 2) }] }));
server.tool("move_instance", "Move a BasePart or Model to a world position while preserving its current rotation. Requires confirm=true.", {
  path: z.string().min(1).max(512), position: z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }), confirm: z.literal(true)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("move_instance", args), null, 2) }] }));
server.tool("duplicate_instance", "Clone an Instance and its descendants under the same parent. Requires confirm=true.", {
  path: z.string().min(1).max(512), newName: z.string().min(1).max(100).optional(), confirm: z.literal(true)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("duplicate_instance", args), null, 2) }] }));
server.tool("create_part", "Create an anchored Part under an existing parent, with optional typed properties. Requires confirm=true.", {
  parentPath: z.string().min(1).max(512), name: z.string().min(1).max(100), properties: z.record(z.unknown()).optional(), confirm: z.literal(true)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("create_part", args), null, 2) }] }));
server.tool("create_model", "Create an empty Model under an existing parent, with optional properties. Requires confirm=true.", {
  parentPath: z.string().min(1).max(512), name: z.string().min(1).max(100), properties: z.record(z.unknown()).optional(), confirm: z.literal(true)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("create_model", args), null, 2) }] }));
server.tool("get_errors", "Read recent ERROR and WARN entries captured by the Studio plugin.", {
  limit: z.number().int().min(1).max(200).default(100)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("get_errors", args), null, 2) }] }));
server.tool("get_client_output", "Read recent OUTPUT-level Studio messages. Roblox LogService does not reliably identify client/server origin in this plugin context.", {
  limit: z.number().int().min(1).max(200).default(100)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("get_client_output", args), null, 2) }] }));
server.tool("get_test_results", "Read Studio test state and recent captured logs; this is a status snapshot, not an internal TestService result object.", {
  limit: z.number().int().min(1).max(200).default(100)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("get_test_results", args), null, 2) }] }));
server.tool("get_script_references", "Find scripts whose source contains a literal reference string for a target Instance. Does not resolve dynamic/runtime references.", {
  targetPath: z.string().min(1).max(512), searchText: z.string().min(1).max(200).optional(), rootPath: z.string().min(1).max(512).default("game"), limit: z.number().int().min(1).max(100).default(50)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("get_script_references", args), null, 2) }] }));
server.tool("get_remote_events", "List RemoteEvent, UnreliableRemoteEvent, and RemoteFunction instances under an Explorer path.", {
  rootPath: z.string().min(1).max(512).default("game"), limit: z.number().int().min(1).max(250).default(100)
}, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio("get_remote_events", args), null, 2) }] }));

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

server.tool("get_test_status", "Read whether Studio is in Edit mode or has an active Play/Run test.", {}, async () => ({
  content: [{ type: "text", text: JSON.stringify(await callStudio("get_test_status"), null, 2) }]
}));
server.tool("start_video_recording", "Record the Roblox Studio window to MP4 on the Windows host. Requires FFmpeg on PATH or ROBLOX_STUDIO_FFMPEG.", {}, async () => {
  if (REMOTE) { const value = await callStudio("start_video_recording"); return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] }; }
  const response = await request("/v1/mcp/control", { method: "POST", body: JSON.stringify({ tool: "start_video_recording", args: {} }) });
  if (!response.ok) throw new Error(`Recording start failed: HTTP ${response.status}`);
  const value = await response.json() as { result: unknown };
  return { content: [{ type: "text", text: JSON.stringify(value.result, null, 2) }] };
});
server.tool("stop_video_recording", "Stop the active MP4 recording and finalize the file on the Windows host.", {}, async () => {
  if (REMOTE) { const value = await callStudio("stop_video_recording"); return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] }; }
  const response = await request("/v1/mcp/control", { method: "POST", body: JSON.stringify({ tool: "stop_video_recording", args: {} }) });
  if (!response.ok) throw new Error(`Recording stop failed: HTTP ${response.status}`);
  const value = await response.json() as { result: unknown };
  return { content: [{ type: "text", text: JSON.stringify(value.result, null, 2) }] };
});
await server.connect(new StdioServerTransport());
