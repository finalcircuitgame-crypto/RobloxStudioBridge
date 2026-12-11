import type { VercelRequest, VercelResponse } from "@vercel/node";
import { db, methodNotAllowed, newAgentToken, sha256 } from "../../_lib/relay";
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  const code = typeof req.body?.code === "string" ? req.body.code : "";
  const deviceId = typeof req.body?.deviceId === "string" ? req.body.deviceId : "";
  if (!/^[a-zA-Z0-9._:-]{1,100}$/.test(deviceId) || code.length < 32 || code.length > 256)
    return res.status(400).json({ error: "Invalid pairing request" });
  const token = newAgentToken();
  const { data, error } = await db().rpc("consume_bridge_pairing_code", {
    p_code_hash: sha256(code), p_device_id: deviceId, p_token_hash: sha256(token)
  });
  if (error) {
    console.error("pair RPC failed", error.message);
    return res.status(500).json({ error: "Pairing service unavailable" });
  }
  if (data !== true) return res.status(403).json({ error: "Pairing code is invalid, expired, or already used" });
  return res.status(200).json({ paired: true, deviceId, agentToken: token });
}
