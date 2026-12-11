import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";

let client: SupabaseClient | undefined;
export function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Relay database environment is not configured");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}
export function bearer(req: VercelRequest): string {
  const value = req.headers.authorization ?? "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}
export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
export function secureEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(new Uint8Array(left), new Uint8Array(right));
}
export async function requireMcp(req: VercelRequest, res: VercelResponse): Promise<boolean> {
  const token = bearer(req);
  const allowedUserId = process.env.RSB_ALLOWED_USER_ID;
  if (!token) {
    const origin = (process.env.PUBLIC_GATEWAY_URL ?? "https://roblox-studio-bridge.vercel.app").replace(new RegExp("/+$"), "");
    res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${origin}/api/mcp/oauth-protected-resource"`);
    res.status(401).json({ error: "OAuth access token required" });
    return false;
  }
  if (!allowedUserId) {
    res.status(503).json({ error: "RSB_ALLOWED_USER_ID is not configured." });
    return false;
  }
  try {
    const { data, error } = await db().auth.getUser(token);
    if (error || !data.user || data.user.id !== allowedUserId) {
      const origin = (process.env.PUBLIC_GATEWAY_URL ?? "https://roblox-studio-bridge.vercel.app").replace(new RegExp("/+$"), "");
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${origin}/api/mcp/oauth-protected-resource"`);
      res.status(401).json({ error: "Unauthorized" });
      return false;
    }
    return true;
  } catch {
    res.status(503).json({ error: "Authentication service unavailable." });
    return false;
  }
}
export async function requireAgent(req: VercelRequest, res: VercelResponse): Promise<{ deviceId: string } | null> {
  const token = bearer(req);
  if (!token || token.length < 32) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  const { data, error } = await db().from("bridge_devices").select("device_id")
    .eq("token_hash", sha256(token)).eq("disabled", false).maybeSingle();
  if (error || !data) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  return { deviceId: data.device_id as string };
}
export function methodNotAllowed(res: VercelResponse, allowed: string[]): void {
  res.setHeader("Allow", allowed.join(", "));
  res.status(405).json({ error: "Method not allowed" });
}
export function newAgentToken(): string {
  return randomBytes(32).toString("base64url");
}
