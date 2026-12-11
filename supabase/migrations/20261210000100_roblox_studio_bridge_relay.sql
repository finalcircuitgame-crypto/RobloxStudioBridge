-- Durable relay queue. Run manually; this repository does not provision Supabase.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.bridge_devices (
  device_id text primary key check (length(device_id) between 1 and 100),
  token_hash text not null unique,
  disabled boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);
create table if not exists public.bridge_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  device_id text not null check (length(device_id) between 1 and 100),
  code_hash text not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.bridge_requests (
  request_id uuid primary key,
  device_id text not null references public.bridge_devices(device_id) on delete cascade,
  tool_name text not null check (tool_name in ('get_studio_state','get_explorer_tree','script_read','script_edit','script_create','output_get','play_test')),
  args jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','in_progress','completed','failed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  claimed_at timestamptz,
  lease_until timestamptz,
  completed_at timestamptz,
  result jsonb,
  error text,
  result_read_at timestamptz
);
create index if not exists bridge_requests_queue_idx on public.bridge_requests(device_id,status,created_at);
create index if not exists bridge_requests_expiry_idx on public.bridge_requests(expires_at);

alter table public.bridge_devices enable row level security;
alter table public.bridge_pairing_codes enable row level security;
alter table public.bridge_requests enable row level security;
revoke all on public.bridge_devices from anon, authenticated;
revoke all on public.bridge_pairing_codes from anon, authenticated;
revoke all on public.bridge_requests from anon, authenticated;
grant all on public.bridge_devices to service_role;
grant all on public.bridge_pairing_codes to service_role;
grant all on public.bridge_requests to service_role;

create or replace function public.create_bridge_pairing_code(p_device_id text,p_ttl_minutes integer default 10)
returns text language plpgsql security definer set search_path = '' as $$
declare raw_code text;
begin
  if p_device_id is null or length(p_device_id)<1 or length(p_device_id)>100 then raise exception 'Invalid device id'; end if;
  if p_ttl_minutes<1 or p_ttl_minutes>30 then raise exception 'Pairing code TTL must be 1-30 minutes'; end if;
  raw_code := encode(extensions.gen_random_bytes(32),'hex');
  insert into public.bridge_pairing_codes(device_id,code_hash,expires_at)
  values(p_device_id,encode(extensions.digest(raw_code,'sha256'),'hex'),now()+make_interval(mins=>p_ttl_minutes));
  return raw_code;
end; $$;

create or replace function public.consume_bridge_pairing_code(p_code_hash text,p_device_id text,p_token_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare pairing_id uuid;
begin
  update public.bridge_pairing_codes set consumed_at=now()
   where code_hash=p_code_hash and device_id=p_device_id and consumed_at is null and expires_at>now()
   returning id into pairing_id;
  if pairing_id is null then return false; end if;
  insert into public.bridge_devices(device_id,token_hash,disabled,last_seen_at)
  values(p_device_id,p_token_hash,false,now())
  on conflict(device_id) do update set token_hash=excluded.token_hash,disabled=false,last_seen_at=now();
  return true;
end; $$;

create or replace function public.claim_bridge_request(p_device_id text)
returns table(request_id uuid,tool_name text,args jsonb,created_at timestamptz,expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  update public.bridge_devices set last_seen_at=now() where device_id=p_device_id and disabled=false;
  if not found then return; end if;
  return query
  with candidate as (
    select r.request_id from public.bridge_requests r
    where r.device_id=p_device_id and r.expires_at>now()
      and (r.status='queued' or (r.status='in_progress' and r.lease_until<now()))
    order by r.created_at for update skip locked limit 1
  )
  update public.bridge_requests r set status='in_progress',claimed_at=now(),
    lease_until=least(r.expires_at,now()+interval '30 seconds')
  from candidate c where r.request_id=c.request_id
  returning r.request_id,r.tool_name,r.args,r.created_at,r.expires_at;
end; $$;

create or replace function public.complete_bridge_request(p_device_id text,p_request_id uuid,p_ok boolean,p_result jsonb default null,p_error text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  update public.bridge_requests set status=case when p_ok then 'completed' else 'failed' end,
    result=case when p_ok then p_result else null end,
    error=case when p_ok then null else left(coalesce(p_error,'Studio operation failed'),2000) end,
    completed_at=now(),lease_until=null
  where request_id=p_request_id and device_id=p_device_id and status='in_progress' and expires_at>now();
  get diagnostics changed=row_count;
  return changed=1;
end; $$;

revoke all on function public.create_bridge_pairing_code(text,integer) from public,anon,authenticated;
revoke all on function public.consume_bridge_pairing_code(text,text,text) from public,anon,authenticated;
revoke all on function public.claim_bridge_request(text) from public,anon,authenticated;
revoke all on function public.complete_bridge_request(text,uuid,boolean,jsonb,text) from public,anon,authenticated;
grant execute on function public.consume_bridge_pairing_code(text,text,text) to service_role;
grant execute on function public.claim_bridge_request(text) to service_role;
grant execute on function public.complete_bridge_request(text,uuid,boolean,jsonb,text) to service_role;
-- Mint one-time code manually in SQL editor:
-- select public.create_bridge_pairing_code('your-device-id',10);
