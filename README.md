# RobloxStudioBridge

An independent bridge between Roblox Studio and MCP clients. This project does **not** use, wrap, or depend on Roblox's official MCP server.

## Architecture

```text
Remote MCP client
   | HTTPS + MCP gateway token
   v
Vercel API routes
   | Supabase service-role key (server only)
   v
Supabase Postgres durable queue
   ^
   | outbound HTTPS + per-device agent token
Windows local agent
   | authenticated loopback HTTP
   v
Roblox Studio plugin (Luau)
   |
   v
Roblox Studio APIs
```

The Windows agent makes outbound requests to the relay. The local PC does not need an inbound public port. The Studio plugin only talks to the loopback agent.

## Current implementation status

- [x] Independent TypeScript MCP server with seven allowlisted tools
- [x] Local Node.js agent with bearer authentication, request expiry, bounded bodies, and loopback-only binding
- [x] Shared protocol definitions
- [x] Studio plugin with dockable panel and validated Studio operations
- [x] Vercel API route foundation for pairing, agent queue polling, result submission, and MCP request/result polling
- [x] Supabase migration for durable queue, one-time pairing codes, device token hashes, and atomic request claims
- [x] Windows agent outbound relay worker and one-time pairing/token persistence
- [x] MCP server remote relay transport
- [ ] End-to-end build and live Studio integration tests
- [ ] Live Vercel/Supabase deployment and production hardening

**Status: implementation committed, not yet verified end-to-end.** No Vercel or Supabase project has been created or deployed by this repository work.

## Requirements

- Node.js 20.11+
- npm 10+
- Roblox Studio
- A Vercel project and Supabase project only if you choose to enable remote mode

## Local-only setup

1. Clone this repository and run `npm install`.
2. Set `RSB_TOKEN` to a random secret of at least 32 characters for the plugin-to-agent connection.
3. Start the local agent with `npm run dev:agent`.
4. Install `packages/studio-plugin/Main.plugin.lua` as a local Studio plugin.
5. Open the RobloxStudioBridge toolbar panel, paste the same `RSB_TOKEN`, and click **Save token and connect**.
6. Configure the MCP server with the same `RSB_TOKEN` and `RSB_AGENT_URL=http://127.0.0.1:32145`.

## Remote relay setup

See [docs/REMOTE_RELAY.md](docs/REMOTE_RELAY.md). Remote mode uses Vercel as the HTTPS gateway and Supabase Postgres as durable storage. The remote MCP endpoint is `/api/mcp` (Streamable HTTP). You must create and configure those cloud projects yourself; no cloud resources are created automatically.

At a high level:

1. Apply the SQL migration in `supabase/migrations`.
2. Configure the Vercel environment variables from the remote setup guide.
3. Mint a one-time pairing code in Supabase SQL editor.
4. Start the Windows agent with `RSB_RELAY_URL`, `RSB_DEVICE_ID`, and `RSB_PAIRING_CODE`. It pairs once and saves the returned device token under the current user's home directory in `.roblox-studio-bridge/agent-token`.
5. Configure the MCP server with `RSB_RELAY_URL` and `RSB_MCP_TOKEN`.

The raw agent token is never embedded in the Studio plugin or committed to Git. The Supabase service-role key stays in Vercel environment variables.

## Implemented MCP tools

| Tool | Behavior |
|---|---|
| `get_studio_state` | Reports place and Studio session information |
| `get_explorer_tree` | Reads a bounded Explorer hierarchy (depth 1–8) |
| `script_read` | Reads Script, LocalScript, or ModuleScript source |
| `script_edit` | Replaces script source; requires `confirm: true` |
| `script_create` | Creates a Script, LocalScript, or ModuleScript; requires `confirm: true` |
| `output_get` | Reads up to 200 Output messages captured since the plugin loaded |
| `play_test` | Starts Play or Run mode; requires `confirm: true` |

## Security

- Keep the local agent bound to `127.0.0.1`. Never port-forward it or expose it publicly.
- Use separate random secrets for local plugin access and the remote MCP gateway.
- Pairing codes are single-use and expire.
- Device tokens are random and stored hashed in Supabase; the local agent stores its token in the user's home directory.
- The Supabase service-role secret is server-only and must never be exposed to the Studio plugin or MCP client.
- Relay tables have RLS enabled and direct anon/authenticated access revoked.
- Mutating Studio tools require `confirm: true` and are independently validated by the plugin.
- Arbitrary shell execution and unrestricted arbitrary Luau execution are not part of the tool surface.

## Verification status

The repository changes have been committed, but no local npm build, SQL migration, Vercel deployment, or live Roblox Studio test has been run in this session. Treat this as an implementation candidate until those checks pass.