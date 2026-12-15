import { randomUUID } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { db, methodNotAllowed, requireMcp, resolveDeviceForUser } from "../../_lib/relay";
const TOOLS = new Set(["get_studio_state","get_explorer_tree","script_read","script_edit","script_create","output_get","play_test","get_selection","get_properties","set_properties","create_instance","delete_instance","search_instances","search_scripts","stop_test","capture_screenshot","get_performance_stats"]);
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  const userId = await requireMcp(req, res);
  if (!userId) return;
  const deviceId = await resolveDeviceForUser(userId);
  const tool = req.body?.tool;
  const args = req.body?.args;
  if (!deviceId) return res.status(409).json({ error: "No paired device is registered for this account." });
  if (typeof tool !== "string" || !TOOLS.has(tool) || !args || typeof args !== "object" || Array.isArray(args))
    return res.status(400).json({ error: "Invalid tool request." });
  const id = randomUUID();
  const now = new Date();
  const expires = new Date(now.getTime() + 45_000);
  const { error } = await db().from("bridge_requests").insert({
    request_id: id, user_id: userId, device_id: deviceId, tool_name: tool, args,
    status: "queued", created_at: now.toISOString(), expires_at: expires.toISOString()
  });
  if (error) {
    console.error("request insert failed", error.message);
    return res.status(503).json({ error: "Could not queue Studio request" });
  }
  return res.status(202).json({ id, status: "queued", expiresAt: expires.getTime() });
}
