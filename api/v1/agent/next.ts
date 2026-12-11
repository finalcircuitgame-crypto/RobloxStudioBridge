import type { VercelRequest, VercelResponse } from "@vercel/node";
import { db, methodNotAllowed, requireAgent } from "../../../_lib/relay";
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  const agent = await requireAgent(req, res);
  if (!agent) return;
  const { data, error } = await db().rpc("claim_bridge_request", { p_device_id: agent.deviceId });
  if (error) {
    console.error("claim RPC failed", error.message);
    return res.status(500).json({ error: "Queue unavailable" });
  }
  const job = Array.isArray(data) ? data[0] : data;
  if (!job) return res.status(204).end();
  return res.status(200).json({
    id: job.request_id, protocolVersion: 1, tool: job.tool_name, args: job.args,
    createdAt: new Date(job.created_at).getTime(), expiresAt: new Date(job.expires_at).getTime()
  });
}
