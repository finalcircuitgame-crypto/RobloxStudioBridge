# RobloxStudioBridge

An independent bridge between Roblox Studio and MCP clients. This project does **not** use, wrap, or depend on Roblox's official MCP server.

## Architecture

```text
ChatGPT MCP client
   | OAuth 2.1 access token (Supabase Auth)
   v
Vercel MCP gateway + OAuth protected-resource metadata
   | server-only Supabase service-role key
   v
Supabase Postgres durable queue + diagnostic history
   ^
   | authenticated queue write + wake notification
   v
Supabase Postgres durable queue  <----  Cloudflare Durable Object (per-device wake hub)
   ^                                             ^
   | claim/result HTTPS                          | persistent authenticated WebSocket
Windows local agent  ----------------------------+
   | authenticated loopback HTTP
   v
Roblox Studio plugin
```

The Windows agent makes outbound requests to the relay. The local PC does not need an inbound public port. The Studio plugin only talks to the loopback agent.\n\nThe Windows agent maintains an outbound WebSocket to a per-device Cloudflare Durable Object. When an MCP command is queued, the Worker sends a small wake signal over that socket; the agent then claims the durable Postgres job. A five-minute polling fallback covers disconnected sockets and missed wake signals. The wake socket authenticates with the per-device token as a WebSocket subprotocol, never in the URL. The Durable Object uses WebSocket hibernation, so idle agents do not require a constant stream of HTTP Worker requests.

## OAuth setup

The remote MCP endpoint is `https://roblox-studio-bridge.vercel.app/api/mcp`. ChatGPT discovers Supabase Auth from the endpoint's OAuth Protected Resource Metadata at `/api/mcp/oauth-protected-resource`.

The web sign-in and consent pages are:
- `/login` — Supabase email/password sign-in and account creation.
- `/oauth/consent` — displays the OAuth client and requested scopes, then lets the user approve or deny.

### Required Vercel environment variables

Keep all secrets in Vercel environment variables; never commit them or paste them into ChatGPT.

- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: service-role secret; server-side only.
- `SUPABASE_ANON_KEY` or `SUPABASE_PUBLISHABLE_KEY`: public client key used by the browser sign-in/consent pages.
- `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY`: public key used by the sign-in and desktop onboarding clients.
- `RSB_MCP_ALLOWED_HOSTS`: public gateway hostname, e.g. `roblox-studio-bridge.vercel.app`.
- `PUBLIC_GATEWAY_URL`: optional public origin; defaults to `https://roblox-studio-bridge.vercel.app`.

The publishable/anon key is designed to be public. The service-role key is not. The MCP gateway verifies every Supabase access token with Supabase Auth and routes requests only to devices owned by that authenticated user. Device ownership is enforced server-side; clients cannot choose another account's device.

### Supabase Auth dashboard

1. Enable the email provider under Authentication > Sign In / Providers.
2. Keep the OAuth Server enabled.
3. Set the Site URL to `https://roblox-studio-bridge.vercel.app`.
4. Set Authorization Path to `/oauth/consent`.
5. Enable Dynamic OAuth Apps so ChatGPT can register its OAuth client.
6. Ensure the project uses an asymmetric JWT signing key (ES256 or RS256) for OAuth/OIDC compatibility.
7. Add the Vercel deployment URL to the allowed redirect URLs if your Auth settings require it.

Create an account at `/login` or through the Windows onboarding app. No user UUID needs to be copied into Vercel. Do not send your password, access token, or service-role key to anyone.

Email confirmation may be required depending on your Supabase Auth settings. If so, confirm the email, then sign in.

## Windows onboarding app

The Windows desktop app is in `packages/desktop`. It provides email/password sign-up and sign-in, securely stores the Supabase session and local device secrets with Windows-backed encryption, requests an account-owned pairing code, installs the Studio plugin into the current Windows user's Roblox Plugins folder, and starts the bundled local agent without requiring a separate Node.js installation.

Developer build requirements:
- Node.js 22 and npm.
- Windows x64 for producing the NSIS installer.
- The desktop app uses only the public Supabase publishable key from `packages/desktop/src/config.cjs`. Never add the service-role key to the desktop app.

Build locally on Windows:

```powershell
npm install
npm run build
npm --workspace @rsb/desktop run dist
```

The installer is generated in `packages/desktop/release`. GitHub Actions also builds the installer on pushes to the onboarding branch and uploads it as a 14-day workflow artifact.

The plugin token is bootstrapped over loopback using a random secret injected into the local plugin copy. The local agent remains bound to `127.0.0.1`; the bootstrap endpoint requires that secret and a loopback peer. The plugin then stores its token in its own local plugin settings. The user still needs to open/restart Studio and approve its local HTTP request prompt if Studio displays one.

The ChatGPT connection remains an explicit OAuth step. The desktop app opens ChatGPT and copies the MCP URL, but the user must add the server and approve the OAuth consent screen themselves.

## Multi-account device onboarding

The multi-account backend uses account-owned device records and short-lived, single-use pairing codes.

- `POST /api/v1/pairing-codes` requires a Supabase access token and a unique `deviceId`; it returns a pairing code valid for 10 minutes.
- `POST /api/v1/pair` consumes that code and returns a new per-device agent token. Only the SHA-256 hash of the pairing code and agent token is stored server-side.
- Each MCP request is associated with the authenticated account and routed to that account's paired device. Request results and diagnostics are filtered by account.
- The gateway temporarily supports adopting the existing unowned device for the legacy account when both `RSB_ALLOWED_USER_ID` and `RSB_DEFAULT_DEVICE_ID` remain configured. Remove those variables only after the old installation has been adopted and tested.
- The bridge database remains service-role-only; desktop clients never receive the service-role key.

Apply `supabase/migrations/20261215000000_multi_user_device_ownership.sql` before deploying the matching gateway changes. See [multi-user backend deployment notes](docs/multi-user-backend.md).

## Relay setup

- `RSB_MCP_TOKEN` is no longer the ChatGPT authentication method; use Supabase OAuth.
- The Windows agent's per-device token and the Studio plugin's `RSB_TOKEN` remain separate and unchanged.
- Keep the local agent bound to `127.0.0.1`; never port-forward it or expose it publicly.
- Pairing codes are single-use and expire. Device tokens are random, device-specific, and stored hashed in Supabase.
- The Supabase service-role secret stays server-side.

## Diagnostics

The remote MCP gateway stores a credential-redacted diagnostic history in `public.bridge_diagnostics` and automatically expires entries older than 14 days. Apply the migration `supabase/migrations/20261211000100_bridge_diagnostics.sql` before deploying this version.

The `get_diagnostics` MCP tool returns the most recent 1–100 events, including:
- OAuth access-token missing/validation failures and allowlist mismatches observed by the gateway.
- MCP HTTP handler errors and gateway configuration problems.
- Relay queue failures, Studio request failures, and timeouts.

Each event includes a timestamp, severity, component, event name, message, and safe structured details. Access is restricted to the server-side service role; the table has RLS enabled and no anon/authenticated grants. Bearer tokens, authorization headers, passwords, secrets, cookies, and OAuth codes must never be logged.

**OAuth visibility boundary:** Supabase hosts the OAuth authorization and token endpoints. Failures entirely inside Supabase's authorization-code/consent flow are not visible to this application unless Supabase exposes them through a configured Auth log/monitoring integration. The gateway can record missing, invalid, or rejected access tokens once a request reaches `/api/mcp`. If OAuth is completely broken, ChatGPT cannot call an authenticated MCP diagnostics tool until authentication works again; the recorded gateway events can then be inspected with `get_diagnostics`.

## Multi-window Studio sessions

Each running Studio plugin instance registers a unique runtime session ID and refreshes its heartbeat every four seconds. The local agent tracks sessions independently, expires sessions after 15 seconds without a heartbeat, and only hands a queued request to the Studio window it targets. This prevents two open Studio windows from claiming each other's requests.

Use `list_studio_sessions` to see connected windows, place names, PlaceIds, session IDs, and the current selection. Use `select_studio_session` with one of those session IDs to choose the destination for subsequent Studio commands. The agent waits briefly for windows to register before auto-selecting a sole connected session. With multiple windows, an explicit selection is required. The selected place identity is saved under `%USERPROFILE%\\.roblox-studio-bridge\\selected-studio.json` and restored only when it uniquely matches one connected window. If two windows have the same place identity, restoration is considered ambiguous and commands are blocked until you select one. A disconnected selection is never silently replaced; select another online session explicitly.

## Implemented MCP tools

| Tool | Behavior |
|---|---|
| `get_diagnostics` | Reads recent sanitized gateway diagnostics |
| `list_studio_sessions` | Lists connected Studio windows and the active selection |
| `select_studio_session` | Selects the Studio window that receives subsequent commands |
| `get_studio_state` | Reports place and Studio session information |
| `get_explorer_tree` | Reads a bounded Explorer hierarchy (depth 1–8) |
| `script_read` | Reads Script, LocalScript, or ModuleScript source |
| `script_edit` | Replaces script source; requires `confirm: true` |
| `script_create` | Creates a Script, LocalScript, or ModuleScript; requires `confirm: true` |
| `execute_luau` | Executes supplied Luau in the selected Studio plugin context; requires `confirm: true` and a 50 KB code limit |
| `output_get` | Reads up to 200 Output messages captured since the plugin loaded |
| `play_test` | Starts Play or Run mode; requires `confirm: true` |
| `get_selection` | Reads the current Studio selection |
| `get_properties` | Reads explicitly requested properties from an Instance |
| `set_properties` | Sets Instance properties; requires `confirm: true` |
| `create_instance` | Creates an Instance under an existing parent; requires `confirm: true` |
| `delete_instance` | Destroys an Instance; requires `confirm: true` and protects the DataModel root |
| `search_instances` | Searches descendants by name and/or class |
| `search_scripts` | Searches script source and returns matching excerpts |
| `stop_test` | Attempts to end the active test through `StudioTestService`; requires `confirm: true`. Roblox only permits `EndTest` from the running server DataModel, so the plugin context may reject the request. |
| `capture_screenshot` | Requests screenshot permission and returns a PNG of the Studio viewport |
| `get_performance_stats` | Reads memory, physics FPS, runtime, gravity, and Instance-count metrics |
| `get_instance_path` | Resolves an Instance and returns its parent and ancestor chain |
| `move_instance` | Moves a BasePart or Model while preserving rotation; requires confirmation |
| `duplicate_instance` | Clones an Instance and descendants; requires confirmation |
| `create_part` | Creates an anchored Part with optional properties; requires confirmation |
| `create_model` | Creates an empty Model with optional properties; requires confirmation |
| `get_errors` | Filters captured Output entries to errors and warnings |
| `get_client_output` | Returns OUTPUT-level Studio messages; source attribution is not guaranteed by LogService |
| `get_test_results` | Returns test status and captured logs, not an internal TestService result object |
| `get_test_status` | Reports Edit vs. Play/Run test-session state |
| `get_runtime_snapshot` | Reads visible runtime state, players, character positions, camera, Workspace contents, script states, and recent logs |
| `get_runtime_tree` | Reads a bounded runtime Explorer tree with selected properties and attributes |
| `start_video_recording` | Records the selected Studio window to MP4 on the paired Windows host |
| `stop_video_recording` | Finalizes the active Studio recording and returns its saved path and duration |
| `get_script_references` | Finds literal source-text references to an Instance; dynamic references are not resolved |
| `get_remote_events` | Lists RemoteEvents, UnreliableRemoteEvents, and RemoteFunctions |

## Security notes

- OAuth authentication is not a replacement for the device token or plugin token; each hop keeps its own authentication.
- The allowlisted Supabase user UUID is checked on every MCP request.
- OAuth consent is explicit. Review the client name and requested scopes before approving.
- Mutating Studio tools require `confirm: true` and are independently validated by the plugin.
- `execute_luau` runs code with the selected Studio plugin context and can change the open place. Only run code you have reviewed; execution is rejected when the plugin runtime does not expose `loadstring`. The tool does not provide shell access to the Windows PC.
