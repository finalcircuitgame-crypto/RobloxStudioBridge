# Multi-account backend migration

This change makes Bridge accounts own their devices and pairing codes. It is additive: existing devices and queued history are retained. Existing unowned device rows are claimed lazily by the configured legacy account when it first authenticates, so the current owner's installation can continue working after deployment.

## Deployment order

1. Apply `supabase/migrations/20261215000000_multi_user_device_ownership.sql`.
2. Deploy the matching Vercel branch.
3. Keep `RSB_ALLOWED_USER_ID` and `RSB_DEFAULT_DEVICE_ID` configured during the migration window. They are used only to adopt the existing unowned device for the current owner.
4. Verify the existing account can still connect and a second account can create and pair a different device.
5. Only then remove the two legacy environment variables.

The migration intentionally does not backfill historical request rows: those requests have no account owner in the old schema. New requests are tagged with the authenticated account and device. Old diagnostics remain unassigned and are not exposed to newly created accounts.

## New pairing endpoint

`POST /api/v1/pairing-codes` requires a Supabase access token in the Authorization bearer header and accepts a unique `deviceId`. The response returns a short-lived pairing code once. The database stores only its SHA-256 hash. The existing `POST /api/v1/pair` consumes the code and returns a new per-device agent token.

Outstanding pairing codes are capped per account. Pairing cannot replace a device owned by another account.
