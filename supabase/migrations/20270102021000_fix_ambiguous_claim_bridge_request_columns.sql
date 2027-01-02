create or replace function public.claim_bridge_request(p_device_id text)
returns table(
  request_id uuid,
  tool_name text,
  args jsonb,
  created_at timestamptz,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- RETURNS TABLE creates PL/pgSQL output variables with the same names
  -- as bridge_requests columns. Qualify every reference to avoid ambiguity.
  update public.bridge_requests as br
  set status = 'failed',
      error = 'Studio command expired before completion.',
      completed_at = coalesce(br.completed_at, now()),
      lease_until = null
  where br.device_id = p_device_id
    and br.status = 'in_progress'
    and br.expires_at <= now();

  update public.bridge_devices as bd
  set last_seen_at = now()
  where bd.device_id = p_device_id
    and bd.disabled = false;

  if not found then
    return;
  end if;

  return query
  with candidate as (
    select br.request_id
    from public.bridge_requests as br
    where br.device_id = p_device_id
      and br.expires_at > now()
      and (
        br.status = 'queued'
        or (br.status = 'in_progress' and br.lease_until < now())
      )
    order by br.created_at
    for update skip locked
    limit 1
  )
  update public.bridge_requests as br
  set status = 'in_progress',
      claimed_at = now(),
      lease_until = least(br.expires_at, now() + interval '30 seconds')
  from candidate as c
  where br.request_id = c.request_id
  returning br.request_id, br.tool_name, br.args, br.created_at, br.expires_at;
end;
$function$;
