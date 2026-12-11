# RobloxStudioBridge

An independent bridge between Roblox Studio and MCP clients. This project does **not** use, wrap, or depend on Roblox's official MCP server.

## Architecture

```text
MCP client
   │ stdio / MCP
   ▼
packages/mcp-server (TypeScript)
   │ authenticated HTTP, loopback only
   ▼
packages/local-agent (Node.js on Windows)
   │ authenticated request queue
   ▼
Roblox Studio plugin (Luau; next milestone)
   │
   ▼
Roblox Studio APIs
```

A separate remote gateway/relay is planned for cloud-hosted MCP clients. A local MCP server is not directly reachable by a cloud ChatGPT session; a remote relay is required for that scenario. The relay will use persistent queue storage and short-lived pairing credentials, not Vercel function memory or secrets embedded in the plugin.

## Current implementation status

- [x] Independent TypeScript MCP server with an initial tool surface
- [x] Local Node.js agent with bearer authentication, request expiry, bounded request bodies, and loopback-only binding
- [x] Shared protocol definitions and an allowlisted tool-name set
- [x] Explicit confirmation schemas for script writes, script creation, and play-test requests
- [ ] Executable Studio plugin and pairing/settings UI
- [ ] End-to-end Studio integration tests
- [ ] Remote relay / cloud MCP gateway
- [ ] Persistent queue storage and deployment configuration

**This is an initial scaffold, not yet an end-to-end working Studio connection.** The MCP server and agent can start after dependencies and environment variables are configured, but Studio tools will time out until the plugin is implemented and connected.

## Requirements

- Node.js 20.11+
- npm 10+
- Roblox Studio

## Setup

1. Clone this repository.
2. Run `npm install` from the repository root.
3. Create a local `.env` file (never commit it) and set `RSB_TOKEN` to a random secret of at least 32 characters.
4. Start the local agent with `npm run dev:agent`.
5. Configure your MCP client to launch `packages/mcp-server` with Node.js and pass the same `RSB_TOKEN` plus `RSB_AGENT_URL=http://127.0.0.1:32145`.

Build with:

```powershell
npm install
npm run build
```

The local agent binds to `127.0.0.1` by default. The local agent and MCP server currently read environment variables directly; load your local `.env` through your process manager or shell rather than committing it.

## Security

- Keep the agent bound to `127.0.0.1`. Do not expose its port to the internet.
- Use a unique random token. Never put it in source code, plugin source, screenshots, or commits.
- Mutating MCP tools require an explicit `confirm: true` argument.
- The tool surface is allowlisted. Arbitrary shell execution and unrestricted arbitrary Luau execution are intentionally excluded.
- Requests expire after 30 seconds and request bodies are size-limited.
- Treat Studio scripts and place content as untrusted input.
- The plugin must independently validate every request before executing it.

## Remote mode

Remote mode is a separate milestone. It will require an authenticated relay/gateway plus persistent queue storage. No cloud resources have been created or deployed, and this repository setup does not incur cloud charges.
