import type { VercelRequest, VercelResponse } from "@vercel/node";
import { db, methodNotAllowed, requireAgent } from "../../../_lib/relay";
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  const agent = await requireAgent(req, res);
  if (!agent) return;
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  const ok = req.body?.ok;
  if (!/^[0-9a-f-]{36}$/i.test(id) || typeof ok !== "boolean")
    return res.status(400).json({ error: "Invalid result payload" });
  const { data, error } = await db().rpc("complete_bridge_request", {
    p_device_id: agent.deviceId, p_request_id: id, p_ok: ok,
    p_result: ok ? (req.body.result ?? null) : null,
    p_error: ok ? null : String(req.body.error ?? "Studio operation failed").slice(0, 2000)
  });
  if (error) {
    console.error("complete RPC failed", error.message);
    return res.status(500).json({ error: "Could not store result" });
  }
  if (data !== true) return res.status(404).json({ error: "Request not found or no longer active" });
  return res.status(200).json({ ok: true });
}
