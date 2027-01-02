create or replace function public.complete_bridge_request(
  p_device_id text,
  p_request_id uuid,
  p_ok boolean,
  p_result jsonb default null,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  update public.bridge_requests
  set status = case when p_ok then 'completed' else 'failed' end,
      result = case when p_ok then p_result else null end,
      error = case when p_ok then null else left(coalesce(p_error, 'Studio operation failed'), 2000) end,
      completed_at = now(),
      lease_until = null
  where request_id = p_request_id
    and device_id = p_device_id
    and status = 'in_progress'
    and (expires_at > now() or p_ok = false);

  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;
