# Cloudflare relay

This isolated Worker package avoids installing the root npm workspaces, Electron, and desktop dependencies.

## Deploy

1. In Cloudflare Workers & Pages, connect this repository.
2. Set the Worker root directory to `cloudflare`.
3. Build/install: `npm install`.
4. Deploy: `npx wrangler deploy`.
5. Add Worker secrets: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_ANON_KEY`.
6. Add `RSB_ALLOWED_USER_ID` and `RSB_DEFAULT_DEVICE_ID` only if the legacy-device migration fallback is still needed.
7. Set `RSB_PUBLIC_ORIGIN` to the deployed Worker URL.

## Status

Implemented: health, public config, OAuth protected-resource metadata, pairing, pairing-code creation, Windows agent queue polling/result submission, MCP request enqueue/result retrieval.

Not yet implemented: `/api/mcp` Streamable HTTP MCP server. It intentionally returns HTTP 501, so do not switch MCP clients to this Worker yet. Vercel files are untouched. No Supabase schema migration is needed for the implemented routes.
