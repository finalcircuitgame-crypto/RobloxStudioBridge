create or replace function public.claim_bridge_request(p_device_id text)
returns table(request_id uuid, tool_name text, args jsonb, created_at timestamptz, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.bridge_requests
  set status = 'failed',
      error = 'Studio command expired before completion.',
      completed_at = coalesce(completed_at, now()),
      lease_until = null
  where device_id = p_device_id
    and status = 'in_progress'
    and expires_at <= now();

  update public.bridge_devices
  set last_seen_at = now()
  where device_id = p_device_id and disabled = false;
  if not found then return; end if;

  return query
  with candidate as (
    select r.request_id
    from public.bridge_requests r
    where r.device_id = p_device_id
      and r.expires_at > now()
      and (r.status = 'queued' or (r.status = 'in_progress' and r.lease_until < now()))
    order by r.created_at
    for update skip locked
    limit 1
  )
  update public.bridge_requests r
  set status = 'in_progress',
      claimed_at = now(),
      lease_until = least(r.expires_at, now() + interval '30 seconds')
  from candidate c
  where r.request_id = c.request_id
  returning r.request_id, r.tool_name, r.args, r.created_at, r.expires_at;
end;
$$;
