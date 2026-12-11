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
Roblox Studio plugin (Luau)
   │
   ▼
Roblox Studio APIs
```

A separate remote gateway/relay is planned for cloud-hosted MCP clients. A local MCP server is not directly reachable by a cloud ChatGPT session; a remote relay is required for that scenario. The relay will use persistent queue storage and short-lived pairing credentials, not Vercel function memory or secrets embedded in the plugin.

## Current implementation status

- [x] Independent TypeScript MCP server with seven tools
- [x] Local Node.js agent with bearer authentication, request expiry, bounded request bodies, and loopback-only binding
- [x] Shared protocol definitions and an allowlisted tool-name set
- [x] Explicit confirmation schemas for script writes, script creation, and play-test requests
- [x] Executable Studio plugin with a dockable settings panel and local-agent polling
- [x] Studio handlers for state, bounded Explorer snapshots, script read/edit/create, recent Output capture, and Play/Run test launch
- [ ] End-to-end Studio integration tests
- [ ] Remote relay / cloud MCP gateway
- [ ] Persistent queue storage and deployment configuration

**Current stage: local prototype implementation.** The components have been committed, but they have not yet been built or tested together in a live Studio session. Do not treat the bridge as verified until the setup and smoke test below succeed.

## Requirements

- Node.js 20.11+
- npm 10+
- Roblox Studio

## Local setup

1. Clone this repository and run `npm install` from the repository root.
2. Generate a random secret of at least 32 characters and set it as `RSB_TOKEN` in the environment used by both the local agent and MCP server. Keep it private; do not commit it.
3. Start the agent with `npm run dev:agent`.
4. In Roblox Studio, install `packages/studio-plugin/Main.plugin.lua` as a local plugin (for development, use Studio's Plugins folder or package it as a `.rbxm`).
5. Open the RobloxStudioBridge toolbar button, paste the same token into the panel, and select **Save token and connect**.
6. Configure your MCP client to launch `packages/mcp-server` with Node.js and pass the same `RSB_TOKEN` plus `RSB_AGENT_URL=http://127.0.0.1:32145`.

Build with:

```powershell
npm install
npm run build
```

The local agent binds to `127.0.0.1` by default. The plugin communicates with that loopback address using Studio's plugin HTTP support. Roblox Studio may prompt you to allow the plugin to contact the local address. Keep the agent running while using the bridge.

## Implemented tools

| Tool | Behavior |
|---|---|
| `get_studio_state` | Reports place and Studio session information |
| `get_explorer_tree` | Reads a bounded Explorer hierarchy (depth 1–8) |
| `script_read` | Reads Script, LocalScript, or ModuleScript source |
| `script_edit` | Replaces script source; requires `confirm: true` |
| `script_create` | Creates a Script, LocalScript, or ModuleScript; requires `confirm: true` |
| `output_get` | Reads up to 200 Output messages captured since the plugin loaded |
| `play_test` | Starts Play or Run mode; requires `confirm: true` |

The plugin enforces path and source-size bounds independently of MCP schema validation. Output capture is not retroactive: it only records messages emitted after the plugin loads.

## Security

- Keep the agent bound to `127.0.0.1`. Do not expose its port to the internet.
- Use a unique random token. Never put it in source code, screenshots, or commits.
- The plugin stores the token in its local plugin settings. Treat that local Studio profile as sensitive and do not share it.
- Mutating MCP tools require an explicit `confirm: true` argument.
- The tool surface is allowlisted. Arbitrary shell execution and unrestricted arbitrary Luau execution are intentionally excluded.
- Requests expire after 30 seconds and request bodies are size-limited.
- Treat Studio scripts and place content as untrusted input.

## Known limitations

- This is a local prototype, not the cloud relay. It does not make a local Studio instance reachable by a cloud-hosted ChatGPT session.
- The plugin polls while its dock widget is open. Keep the panel open while issuing MCP requests.
- The bridge has not yet been compiled or exercised in a live Studio session. API/runtime compatibility still needs an end-to-end smoke test.
- The relay will require a durable queue and authenticated pairing. No cloud resources have been created or deployed, and no cloud charges have been incurred.
