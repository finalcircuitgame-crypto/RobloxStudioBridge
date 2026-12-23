# Roblox Studio Bridge — Cloudflare Worker

The Cloudflare Worker is the relay gateway. It uses the existing Supabase-backed queue and keeps the Windows agent and Studio plugin protocol unchanged. The Worker package is isolated from the root npm workspaces and Electron desktop dependencies.

## Cloudflare Git deployment

In the Cloudflare dashboard, open the existing `robloxstudiobridge` Worker and its Git build settings:

- Production branch: `main`
- Root directory: `cloudflare`
- Build command: `npm install && npm run typecheck`
- Deploy command: `npm run deploy`
- Node.js compatibility: `22` (if the build settings expose a Node version selector)

The repository's `cloudflare/wrangler.toml` names the existing Worker `robloxstudiobridge`. Do not create a second Worker service.

## Worker variables and secrets

Set these in **Worker → Settings → Variables and Secrets**:

| Name | Type | Value |
|---|---|---|
| `SUPABASE_URL` | Variable | Existing Supabase project URL |
| `SUPABASE_ANON_KEY` or `SUPABASE_PUBLISHABLE_KEY` | Variable | Existing public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret | Existing service-role key |
| `RSB_PUBLIC_ORIGIN` | Variable | Exact Worker URL, e.g. `https://robloxstudiobridge.<account-subdomain>.workers.dev` |
| `RSB_MCP_ALLOWED_HOSTS` | Variable | Worker hostname only, e.g. `robloxstudiobridge.<account-subdomain>.workers.dev` |

Only if the old unowned-device migration fallback is still needed, also set `RSB_ALLOWED_USER_ID` and `RSB_DEFAULT_DEVICE_ID`. Do not expose the service-role key in source control or chat.

## Routes included

- `/health` and `/api/health`
- `/api/public-config`
- `/api/mcp/oauth-protected-resource`
- `/api/mcp` — authenticated stateless MCP Streamable HTTP endpoint
- `/api/v1/pair` and `/api/v1/pairing-codes`
- `/api/v1/agent/next` and `/api/v1/agent/result`
- `/api/v1/mcp/requests` and `/api/v1/mcp/results/:id`

No Supabase schema migration is required. The current Vercel files remain in the repository during cutover; remove the old deployment only after the Worker health check, MCP handshake, pairing, and a real Studio tool round-trip all pass.
