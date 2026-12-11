-- Persistent, sanitized diagnostics for the MCP gateway.
-- OAuth access tokens, refresh tokens, passwords, authorization codes, and headers
-- must never be written to this table.
create table if not exists public.bridge_diagnostics (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  level text not null check (level in ('DEBUG','INFO','WARN','ERROR')),
  component text not null check (length(component) between 1 and 64),
  event text not null check (length(event) between 1 and 100),
  message text not null check (length(message) between 1 and 1000),
  details jsonb not null default '{}'::jsonb,
  user_id uuid
);

create index if not exists bridge_diagnostics_created_at_idx
  on public.bridge_diagnostics(created_at desc);
create index if not exists bridge_diagnostics_level_created_at_idx
  on public.bridge_diagnostics(level, created_at desc);

alter table public.bridge_diagnostics enable row level security;
revoke all on public.bridge_diagnostics from anon, authenticated;
grant all on public.bridge_diagnostics to service_role;

comment on table public.bridge_diagnostics is
  'Sanitized operational diagnostics for RobloxStudioBridge. Service-role access only; never store credentials.';
