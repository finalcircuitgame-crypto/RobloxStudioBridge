import type { VercelRequest, VercelResponse } from "@vercel/node";

export default function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "public, max-age=300");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const origin = (process.env.PUBLIC_GATEWAY_URL ?? "https://roblox-studio-bridge.vercel.app").replace(/\/$/, "");
  const authUrl = process.env.SUPABASE_URL;
  if (!authUrl) return res.status(503).json({ error: "Supabase URL is not configured." });
  return res.status(200).json({
    resource: origin + "/api/mcp",
    authorization_servers: [authUrl.replace(/\/$/, "") + "/auth/v1"],
    bearer_methods_supported: ["header"],
    scopes_supported: ["openid", "email", "profile"]
  });
}
