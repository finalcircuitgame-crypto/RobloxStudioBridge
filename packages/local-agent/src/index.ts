import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { isToolName, type BridgeRequest, type BridgeResult, type PluginIdentity } from "../../../shared/protocol/src/index.js";

const HOST = process.env.RSB_HOST ?? "127.0.0.1";
const PORT = Number(process.env.RSB_PORT ?? 32145);
const TOKEN = process.env.RSB_TOKEN;
const REQUEST_TTL_MS = 30_000;
const MAX_BODY_BYTES = 256 * 1024;

if (!TOKEN || TOKEN.length < 32) {
  throw new Error("Set RSB_TOKEN to a random secret of at least 32 characters. See .env.example.");
}

const pending = new Map<string, BridgeRequest>();
const completed = new Map<string, BridgeResult>();
let studio: PluginIdentity | null = null;

function authorized(req: IncomingMessage): boolean {
  const supplied = req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const part = Buffer.from(chunk);
    size += part.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request body too large");
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const server = createServer(async (req, res) => {
  if (!authorized(req)) return send(res, 401, { error: "Unauthorized" });

  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  try {
    if (req.method === "GET" && url.pathname === "/health") {
      return send(res, 200, { ok: true, protocolVersion: 1, studioConnected: studio !== null });
    }

    if (req.method === "POST" && url.pathname === "/v1/mcp/requests") {
      const body = await readJson(req);
      if (!isToolName(body?.tool) || typeof body.args !== "object" || body.args === null) {
        return send(res, 400, { error: "Invalid tool request" });
      }
      const now = Date.now();
      const item: BridgeRequest = {
        id: randomUUID(),
        protocolVersion: 1,
        tool: body.tool,
        args: body.args,
        createdAt: now,
        expiresAt: now + REQUEST_TTL_MS
      };
      pending.set(item.id, item);
      return send(res, 202, item);
    }

    if (req.method === "GET" && url.pathname.startsWith("/v1/mcp/results/")) {
      const id = url.pathname.split("/").at(-1) ?? "";
      const result = completed.get(id);
      if (result) {
        completed.delete(id);
        return send(res, 200, result);
      }
      const queued = pending.has(id);
      return send(res, queued ? 202 : 404, { status: queued ? "pending" : "expired" });
    }

    if (req.method === "GET" && url.pathname === "/v1/plugin/next") {
      const now = Date.now();
      for (const [id, item] of pending) {
        if (item.expiresAt <= now) pending.delete(id);
      }
      const item = pending.values().next().value as BridgeRequest | undefined;
      if (!item) return send(res, 204, {});
      pending.delete(item.id);
      return send(res, 200, item);
    }

    if (req.method === "POST" && url.pathname === "/v1/plugin/hello") {
      const body = await readJson(req);
      if (typeof body?.studioId !== "string" || body.studioId.length > 128) {
        return send(res, 400, { error: "Invalid Studio identity" });
      }
      studio = { ...body, connectedAt: Date.now() } as PluginIdentity;
      return send(res, 200, { ok: true });
    }

    if (req.method === "POST" && url.pathname === "/v1/plugin/result") {
      const body = await readJson(req) as BridgeResult;
      if (typeof body?.id !== "string" || body.id.length > 64 || typeof body.ok !== "boolean") {
        return send(res, 400, { error: "Invalid result" });
      }
      completed.set(body.id, body);
      return send(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/v1/studio") {
      return send(res, 200, { connected: studio !== null, studio });
    }

    return send(res, 404, { error: "Not found" });
  } catch (error) {
    return send(res, 400, { error: error instanceof Error ? error.message : "Bad request" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`RobloxStudioBridge agent listening on http://${HOST}:${PORT}`);
  console.log("Loopback-only listener enabled. Never expose this port to the public internet.");
});
