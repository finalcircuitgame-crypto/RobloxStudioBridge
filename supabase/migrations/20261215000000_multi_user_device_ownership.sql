-- Multi-account ownership for RobloxStudioBridge devices and queued requests.
-- Existing device rows remain unowned until the legacy account is matched by the gateway.
-- No existing request/result rows are deleted.

alter table public.bridge_devices
  add column if not exists user_id uuid references auth.users(id) on delete cascade;

alter table public.bridge_pairing_codes
  add column if not exists user_id uuid references auth.users(id) on delete cascade;

alter table public.bridge_requests
  add column if not exists user_id uuid references auth.users(id) on delete cascade;

create index if not exists bridge_devices_user_id_idx
  on public.bridge_devices(user_id, last_seen_at desc)
  where user_id is not null;

create index if not exists bridge_pairing_codes_user_id_created_idx
  on public.bridge_pairing_codes(user_id, created_at desc)
  where user_id is not null;

create index if not exists bridge_requests_user_id_created_idx
  on public.bridge_requests(user_id, created_at desc)
  where user_id is not null;

-- A device can only be paired by a code issued to the same account.
create or replace function public.create_bridge_pairing_code(
  p_user_id uuid,
  p_device_id text,
  p_code_hash text,
  p_expires_at timestamptz
) returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  active_codes integer;
begin
  if p_user_id is null
    or p_device_id is null
    or length(p_device_id) < 1
    or length(p_device_id) > 100
    or p_code_hash is null
    or length(p_code_hash) <> 64
    or p_expires_at <= now()
    or p_expires_at > now() + interval '15 minutes'
  then
    return false;
  end if;

  if not exists (select 1 from auth.users where id = p_user_id) then
    return false;
  end if;

  -- Do not issue a code that could ever be used to overwrite another
  -- account's already-registered device identifier.
  if exists (
    select 1 from public.bridge_devices
    where device_id = p_device_id
      and user_id is distinct from p_user_id
  ) then
    return false;
  end if;

  -- Serialize code issuance per account to enforce a small outstanding-code cap.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  select count(*) into active_codes
  from public.bridge_pairing_codes
  where user_id = p_user_id
    and consumed_at is null
    and expires_at > now();

  if active_codes >= 5 then
    return false;
  end if;

  insert into public.bridge_pairing_codes(user_id, device_id, code_hash, expires_at)
  values (p_user_id, p_device_id, p_code_hash, p_expires_at);

  return true;
end;
$function$;

-- Replacing the previous global pairing function with an owner-aware version.
create or replace function public.consume_bridge_pairing_code(
  p_code_hash text,
  p_device_id text,
  p_token_hash text
) returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  pairing_id uuid;
  pairing_owner uuid;
  current_owner uuid;
begin
  select id, user_id
    into pairing_id, pairing_owner
  from public.bridge_pairing_codes
  where code_hash = p_code_hash
    and device_id = p_device_id
    and consumed_at is null
    and expires_at > now()
  for update;

  if pairing_id is null or pairing_owner is null then
    return false;
  end if;

  select user_id into current_owner
  from public.bridge_devices
  where device_id = p_device_id
  for update;

  -- Never let a pairing code replace a different account's device credential.
  if found and current_owner is distinct from pairing_owner then
    return false;
  end if;

  update public.bridge_pairing_codes
  set consumed_at = now()
  where id = pairing_id and consumed_at is null;

  if not found then
    return false;
  end if;

  insert into public.bridge_devices(device_id, user_id, token_hash, disabled, last_seen_at)
  values (p_device_id, pairing_owner, p_token_hash, false, now())
  on conflict (device_id) do update
    set user_id = excluded.user_id,
        token_hash = excluded.token_hash,
        disabled = false,
        last_seen_at = now()
    where public.bridge_devices.user_id = excluded.user_id;

  return found;
end;
$function$;

revoke all on function public.create_bridge_pairing_code(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.create_bridge_pairing_code(uuid, text, text, timestamptz) to service_role;

revoke all on function public.consume_bridge_pairing_code(text, text, text) from public, anon, authenticated;
grant execute on function public.consume_bridge_pairing_code(text, text, text) to service_role;

-- Keep these service-role-only tables closed to direct client access.
alter table public.bridge_devices enable row level security;
alter table public.bridge_pairing_codes enable row level security;
alter table public.bridge_requests enable row level security;
revoke all on public.bridge_devices, public.bridge_pairing_codes, public.bridge_requests from anon, authenticated;
grant all on public.bridge_devices, public.bridge_pairing_codes, public.bridge_requests to service_role;
