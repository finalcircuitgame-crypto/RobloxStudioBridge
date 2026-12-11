# Remote relay setup (not deployed)

This guide prepares the independent bridge for a Vercel + Supabase deployment. Nothing in this repository creates cloud resources automatically.

## Architecture

```text
Remote MCP client
  | HTTPS + RSB_MCP_TOKEN
  v
Vercel API routes
  | server-only Supabase service-role key
  v
Supabase Postgres durable queue
  ^
  | outbound HTTPS polling + per-device agent token
Windows local agent -> loopback HTTP -> Roblox Studio plugin
```

The Studio plugin continues to communicate only with the local agent. The Windows agent polls the relay outbound; no inbound port forwarding or public exposure of the PC is needed.

## 1. Create projects manually

1. Create a Supabase project and a Vercel project connected to this private GitHub repository.
2. Set the Vercel project root to the repository root.
3. Apply `supabase/migrations/20261210000100_roblox_studio_bridge_relay.sql` in Supabase SQL editor.
4. Add the Vercel environment variables below. Never put server secrets in source or client code.

This repository does not create cloud resources or deployments.

## 2. Vercel environment variables

- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: Supabase service-role secret; server-side only.
- `RSB_MCP_TOKEN`: random secret of at least 32 characters for the MCP client.
- `RSB_DEFAULT_DEVICE_ID`: paired device ID, e.g. `dev-pc`.
- `RSB_MCP_ALLOWED_HOSTS`: comma-separated public hostnames accepted by MCP DNS-rebinding protection, e.g. `your-project.vercel.app`.

Redeploy after changing environment variables.

## 3. Mint a one-time pairing code

Run this in Supabase SQL editor:

```sql
select public.create_bridge_pairing_code('dev-pc', 10);
```

The returned code expires in 10 minutes and can be used once. Only its SHA-256 hash is stored.

## 4. Pair the Windows agent

The local agent will use these environment variables:

- `RSB_RELAY_URL`: deployed Vercel origin.
- `RSB_DEVICE_ID`: same device ID used above.
- `RSB_PAIRING_CODE`: one-time code (first pairing only).
- `RSB_AGENT_TOKEN`: optional if the local agent has already saved a paired token.

On first start, the agent sends the code to `POST /api/v1/pair`, receives a per-device token, and saves it locally under the current user's home directory at `.roblox-studio-bridge/agent-token`. Remove `RSB_PAIRING_CODE` after pairing. The raw token is stored hashed in Supabase and is never printed to the console.

## 5. Remote MCP clients

The gateway exposes a real Streamable HTTP MCP endpoint at `https://your-project.vercel.app/api/mcp`. Configure an MCP client that supports remote Streamable HTTP with that URL and a bearer token using `RSB_MCP_TOKEN`. The MCP client never receives the agent token or Supabase service-role key.

The repository also keeps a stdio MCP server. For that process, set `RSB_RELAY_URL` and `RSB_MCP_TOKEN`; it uses the REST queue endpoints internally. `RSB_DEVICE_ID` is needed by the Windows agent, not by the MCP client.

## API routes

- `POST /api/mcp` — remote Streamable HTTP MCP endpoint (stateless; bearer-token authenticated)
- `GET /api/health`
- `POST /api/v1/pair`
- `POST /api/v1/agent/next`
- `POST /api/v1/agent/result`
- `POST /api/v1/mcp/requests`
- `GET /api/v1/mcp/results/:id`

Responses use `Cache-Control: no-store`. Relay tables have RLS enabled, and anon/authenticated access is revoked. Only server-side service-role calls can access them.

## Queue and security behavior

- Requests expire after 45 seconds.
- Agent claims use a 30-second lease. An abandoned claim can be retried before request expiry.
- Pairing codes are one-use and expire.
- Agent tokens are random, device-specific, and stored hashed.
- Keep the local agent bound to `127.0.0.1`; never port-forward it or embed secrets in the Studio plugin.
- Rotate a device token by minting a new pairing code and pairing again.

## Remaining integration work

The Windows agent outbound relay worker and MCP server remote transport are implemented. They still need a dependency install/build, SQL migration validation, and end-to-end test against a real Vercel/Supabase deployment before production use.
