import type { VercelRequest, VercelResponse } from "@vercel/node";
import { db, methodNotAllowed, requireMcp } from "../../../_lib/relay";
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
  const userId = await requireMcp(req, res);
  if (!userId) return;
  const id = typeof req.query.id === "string" ? req.query.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: "Invalid request ID" });
  const { data, error } = await db().from("bridge_requests")
    .select("status,result,error,expires_at,result_read_at").eq("request_id", id).eq("user_id", userId).maybeSingle();
  if (error) {
    console.error("result lookup failed", error.message);
    return res.status(503).json({ error: "Result service unavailable" });
  }
  if (!data) return res.status(404).json({ status: "expired" });
  if (data.status !== "completed" && data.status !== "failed") {
    if (new Date(data.expires_at).getTime() <= Date.now()) return res.status(404).json({ status: "expired" });
    return res.status(202).json({ status: data.status });
  }
  if (data.result_read_at) return res.status(410).json({ error: "Result already collected" });
  const { error: markError } = await db().from("bridge_requests")
    .update({ result_read_at: new Date().toISOString() }).eq("request_id", id).eq("user_id", userId).is("result_read_at", null);
  if (markError) {
    console.error("result acknowledgement failed", markError.message);
    return res.status(503).json({ error: "Could not acknowledge result" });
  }
  if (data.status === "failed") return res.status(200).json({ id, ok: false, error: data.error });
  return res.status(200).json({ id, ok: true, result: data.result });
}
