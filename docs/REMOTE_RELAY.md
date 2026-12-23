# Remote relay setup — Cloudflare Workers + Supabase

The production relay gateway runs on Cloudflare Workers. Supabase remains the durable queue, device registry, pairing-code store, and authentication service. The Windows agent continues to make outbound HTTPS requests; no inbound PC ports are exposed.

## Architecture

```text
Remote MCP client
  | HTTPS + Supabase OAuth access token
  v
Cloudflare Worker (/api/mcp)
  | server-only Supabase service-role key
  v
Supabase Postgres durable queue
  ^
  | outbound HTTPS polling + per-device agent token
Windows local agent -> loopback HTTP -> Roblox Studio plugin
```

## 1. Deploy the Worker

In Cloudflare Workers & Pages, use the existing `robloxstudiobridge` service connected to this repository:

- Production branch: `main`
- Root directory: `cloudflare`
- Build command: `npm install && npm run typecheck`
- Deploy command: `npm run deploy`
- Node version: `22`

The isolated Worker package avoids installing the root Electron/desktop workspace.

## 2. Configure Worker variables and secrets

Set these under Worker → Settings → Variables and Secrets:

- `SUPABASE_URL`: existing Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: existing service-role key (**Secret**; never expose it in client code).
- `SUPABASE_ANON_KEY` or `SUPABASE_PUBLISHABLE_KEY`: existing public key.
- `RSB_MCP_ALLOWED_HOSTS`: the Worker hostname only, without scheme or path.
- `RSB_PUBLIC_ORIGIN`: optional exact public Worker origin; if omitted, the Worker uses the incoming request origin.
- `RSB_ALLOWED_USER_ID` and `RSB_DEFAULT_DEVICE_ID`: only for the one-device legacy ownership fallback, if the device has not yet been paired to a Supabase user.

No new Supabase project or schema is needed. The request queue allowlist migration is tracked in `supabase/migrations`.

## 3. Point clients at the Worker

Use the deployed Worker origin for:

- Windows agent: `RSB_RELAY_URL=https://<worker-host>`
- Remote MCP endpoint: `https://<worker-host>/api/mcp`
- OAuth protected-resource metadata: `https://<worker-host>/api/mcp/oauth-protected-resource`

The desktop app's bundled relay URL must match the deployed Worker origin before distributing a new installer. The Windows agent uses the same origin and retains its existing per-device token; it does not need to be paired again when only the relay host changes.

## 4. Pairing and security

- Pairing codes are one-use and expire after 10 minutes.
- The Windows agent stores its device token locally under `.roblox-studio-bridge`.
- Raw device tokens are not stored in Supabase; only hashes are stored.
- MCP requests authenticate through Supabase Auth.
- The MCP client never receives the agent token or service-role key.
- Keep the local agent bound to loopback; never port-forward it.

## Worker routes

- `GET /health` and `GET /api/health`
- `GET /api/public-config`
- `GET /api/mcp/oauth-protected-resource`
- `POST|GET|DELETE /api/mcp` — stateless Streamable HTTP MCP endpoint
- `POST /api/v1/pair` and `POST /api/v1/pairing-codes`
- `POST /api/v1/agent/next` and `POST /api/v1/agent/result`
- `POST /api/v1/mcp/requests` and `GET /api/v1/mcp/results/:id`

## Cutover checklist

1. Deploy the Worker and verify `/health`.
2. Verify `/api/public-config` returns the expected public Supabase URL/key.
3. Complete the MCP OAuth handshake and list tools.
4. Confirm the Windows agent reports connected to the new Worker.
5. Run a read-only Studio tool end-to-end.
6. Only after those checks pass, update the desktop app's bundled relay URL and remove the old Vercel deployment/configuration.
