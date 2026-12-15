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

export type DiagnosticLevel = "DEBUG" | "INFO" | "WARN" | "ERROR";
export async function logDiagnostic(
  level: DiagnosticLevel,
  component: string,
  event: string,
  message: string,
  details: Record<string, unknown> = {},
  userId?: string
): Promise<void> {
  const safeDetails = { ...details };
  // Never persist credentials, bearer tokens, authorization headers, or OAuth codes.
  for (const key of Object.keys(safeDetails)) {
    if (/token|secret|password|authorization|cookie|code|credential/i.test(key)) {
      safeDetails[key] = "[REDACTED]";
    }
  }
  try {
    const { error } = await db().from("bridge_diagnostics").insert({
      level,
      component: component.slice(0, 64),
      event: event.slice(0, 100),
      message: message.slice(0, 1000),
      details: safeDetails,
      user_id: userId ?? null
    });
    if (error) {
      console.error("[RobloxStudioBridge] Could not persist diagnostic:", error.message);
      return;
    }
    const cutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const { error: cleanupError } = await db().from("bridge_diagnostics").delete().lt("created_at", cutoff);
    if (cleanupError) console.error("[RobloxStudioBridge] Diagnostic retention cleanup failed:", cleanupError.message);
  } catch (error) {
    console.error("[RobloxStudioBridge] Diagnostic logger failed:", error instanceof Error ? error.message : "unknown error");
  }
}

export async function readDiagnostics(limit = 50, userId?: string) {
  const boundedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  let query = db().from("bridge_diagnostics")
    .select("id,created_at,level,component,event,message,details")
    .order("created_at", { ascending: false });
  if (userId) query = query.eq("user_id", userId);
  const { data, error } = await query.limit(boundedLimit);
  if (error) throw new Error("Could not read bridge diagnostics.");
  return data ?? [];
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
export async function requireMcp(req: VercelRequest, res: VercelResponse): Promise<string | null> {
  const token = bearer(req);
  if (!token) {
    await logDiagnostic("WARN", "oauth", "oauth.missing_access_token", "MCP request arrived without an OAuth access token.", { method: req.method, path: req.url?.split("?")[0] });
    const origin = (process.env.PUBLIC_GATEWAY_URL ?? "https://roblox-studio-bridge.vercel.app").replace(new RegExp("/+$"), "");
    res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${origin}/api/mcp/oauth-protected-resource"`);
    res.status(401).json({ error: "OAuth access token required" });
    return null;
  }
  try {
    const authStartedAt = Date.now();
    const { data, error } = await db().auth.getUser(token);
    console.info("[RSB:OAuth]", JSON.stringify({
      event: "access_token_validation_completed",
      elapsedMs: Date.now() - authStartedAt,
      userPresent: Boolean(data.user),
      authError: Boolean(error)
    }));
    if (error || !data.user) {
      await logDiagnostic("WARN", "oauth", "oauth.access_token_rejected", "OAuth access token was invalid.", {
        authError: error?.message ?? null,
        userPresent: Boolean(data.user)
      });
      const origin = (process.env.PUBLIC_GATEWAY_URL ?? "https://roblox-studio-bridge.vercel.app").replace(new RegExp("/+$"), "");
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${origin}/api/mcp/oauth-protected-resource"`);
      res.status(401).json({ error: "Unauthorized" });
      return null;
    }
    return data.user.id;
  } catch (error) {
    await logDiagnostic("ERROR", "oauth", "oauth.auth_service_unavailable", "Supabase Auth could not validate the MCP access token.", {
      error: error instanceof Error ? error.message : "Unknown authentication error"
    });
    res.status(503).json({ error: "Authentication service unavailable." });
    return null;
  }
}

export async function resolveDeviceForUser(userId: string): Promise<string | null> {
  const { data, error } = await db().from("bridge_devices")
    .select("device_id")
    .eq("user_id", userId)
    .eq("disabled", false)
    .order("last_seen_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("Could not look up the account's paired devices.");
  if (data?.device_id) return data.device_id as string;

  // Temporary migration bridge: claim the existing unowned device only for the
  // one legacy account explicitly configured by the operator.
  const legacyUserId = process.env.RSB_ALLOWED_USER_ID;
  const legacyDeviceId = process.env.RSB_DEFAULT_DEVICE_ID;
  if (!legacyUserId || !legacyDeviceId || legacyUserId !== userId) return null;

  const { data: legacy, error: legacyError } = await db().from("bridge_devices")
    .select("device_id")
    .eq("device_id", legacyDeviceId)
    .is("user_id", null)
    .eq("disabled", false)
    .maybeSingle();
  if (legacyError) throw new Error("Could not look up the legacy paired device.");
  if (!legacy) return null;

  const { data: claimed, error: claimError } = await db().from("bridge_devices")
    .update({ user_id: userId })
    .eq("device_id", legacyDeviceId)
    .is("user_id", null)
    .select("device_id")
    .maybeSingle();
  if (claimError) throw new Error("Could not assign the existing device to its account.");
  return claimed?.device_id as string | undefined ?? null;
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
