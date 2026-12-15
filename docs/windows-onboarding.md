# Windows onboarding app

## Goal

Ship a signed Windows installer that lets a new RobloxStudioBridge user create their own account and connect their own Roblox Studio installation without installing Git, Node.js, npm, Rojo, or manually editing environment files.

## Important current architecture constraints

The current gateway is single-user:

- `api/_lib/relay.ts` rejects every Supabase user except `RSB_ALLOWED_USER_ID`.
- `api/mcp.ts` and `api/v1/mcp/requests.ts` route every authenticated request to the one global `RSB_DEFAULT_DEVICE_ID`.
- `api/v1/pair.ts` consumes a pairing code and returns a per-device agent token, but the endpoint itself does not authenticate an account.
- The local agent requires `RSB_TOKEN` and listens on loopback; the Studio plugin stores the matching token in its local plugin settings.

An installer that only adds a sign-up screen would be misleading: newly created accounts would still be rejected by the gateway, and multiple users would share one configured device route. Multi-user authorization and per-user device routing must land before the installer is advertised as usable by friends.

## Target architecture

1. Supabase Auth owns account creation and sign-in. The desktop app uses only the public/publishable Supabase key. No service-role key, database password, or developer credential is shipped in the installer.
2. Every paired device is owned by exactly one authenticated Supabase user. Pairing-code creation requires a valid user session. Pairing-code consumption remains single-use and short-lived.
3. The gateway validates the OAuth access token, obtains the authenticated user ID, and selects only a device owned by that user. No global default device ID is used for normal user traffic.
4. Agent authentication resolves a device record and its owner. Agent queue polling, heartbeats, and result writes are scoped to that device ID.
5. Row-level security and server-side ownership checks prevent one account from listing, selecting, or sending commands to another account's devices or queue.
6. The Windows app installs a bundled runtime and the local agent, generates a unique device identity, stores local secrets using Windows DPAPI/Credential Manager, and starts the agent at login only with explicit user consent.
7. The app installs the Studio plugin into the current user's Roblox Studio Plugins directory, checks that HTTP Requests are enabled, and explains when a Studio restart is required.
8. The app opens the browser for ChatGPT's OAuth connection and consent. The user must approve this step; the app must not attempt to bypass or silently approve OAuth consent.

## First-run experience

- Welcome: explain that the agent runs locally and only binds to `127.0.0.1`.
- Create account / sign in: email and password through Supabase Auth; display verification status and useful errors.
- Install: install the packaged agent and Studio plugin, generate device identity, and store credentials securely.
- Connect Studio: detect the local agent and plugin heartbeat; give a clear action if HTTP Requests or a Studio restart is needed.
- Connect ChatGPT: open the MCP OAuth flow and show the gateway URL to add in ChatGPT.
- Verify: run read-only checks and show agent, plugin, account, and OAuth connection status.

## Packaging

Use an Electron Windows desktop shell for the first release so the Node.js agent can be bundled as an application sidecar without requiring a separate Node installation. Produce an x64 NSIS installer. Keep the installer per-user by default (no administrator prompt), and provide an explicit option for startup-at-login.

The packaged agent must run as a child process with a controlled environment. Never pass secrets in command-line arguments. Avoid logging tokens, passwords, authorization headers, or pairing codes.

## Release gates

- Multi-account integration tests prove that User A cannot access User B's devices, pending jobs, results, diagnostics, or pairing codes.
- Pairing codes are generated only for the authenticated account and are single-use, short-lived, and rate-limited.
- The agent and plugin tokens are distinct where the relay protocol requires distinct credentials.
- The agent binds only to loopback and rejects unexpected Host/Origin values where applicable.
- Installer upgrade and uninstall preserve or remove user configuration only with clear user consent.
- A clean Windows VM with no Git, Node.js, npm, or Rojo installed can install, sign up, pair, and pass the read-only connection test.
- ChatGPT OAuth consent remains an explicit browser action.

## Implementation order

1. Multi-tenant Supabase schema and ownership model.
2. OAuth gateway authorization and per-user device routing.
3. Authenticated pairing-code issuance and secure device provisioning.
4. Desktop onboarding shell, installer, bundled agent, and plugin installation.
5. End-to-end tests and signed release artifacts.
