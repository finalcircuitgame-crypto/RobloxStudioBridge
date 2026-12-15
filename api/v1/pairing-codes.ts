import { randomBytes } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { bearer, db, methodNotAllowed, sha256 } from "../_lib/relay";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);

  const accessToken = bearer(req);
  if (!accessToken) return res.status(401).json({ error: "Supabase access token required." });

  let userId: string;
  try {
    const { data, error } = await db().auth.getUser(accessToken);
    if (error || !data.user) return res.status(401).json({ error: "Unauthorized." });
    userId = data.user.id;
  } catch {
    return res.status(503).json({ error: "Authentication service unavailable." });
  }

  const deviceId = typeof req.body?.deviceId === "string" ? req.body.deviceId.trim() : "";
  if (!/^[a-zA-Z0-9._:-]{1,100}$/.test(deviceId)) {
    return res.status(400).json({ error: "deviceId must be 1–100 safe characters." });
  }

  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 10 * 60_000);
  const { data, error } = await db().rpc("create_bridge_pairing_code", {
    p_user_id: userId,
    p_device_id: deviceId,
    p_code_hash: sha256(code),
    p_expires_at: expiresAt.toISOString()
  });

  if (error) {
    console.error("pairing-code creation failed", error.message);
    return res.status(503).json({ error: "Pairing service unavailable." });
  }
  if (data !== true) {
    return res.status(429).json({ error: "Too many active pairing codes, or the pairing request was invalid. Wait for an existing code to expire." });
  }

  return res.status(201).json({
    deviceId,
    pairingCode: code,
    expiresAt: expiresAt.toISOString(),
    expiresInSeconds: 600
  });
}
