-- Keep the durable request queue in sync with the Studio plugin's supported tools.
-- This expands the original seven-command allowlist without deleting queued requests.

alter table public.bridge_requests
  drop constraint if exists bridge_requests_tool_name_check;

alter table public.bridge_requests
  add constraint bridge_requests_tool_name_check
  check (tool_name = any (array[
    'get_diagnostics',
    'list_studio_sessions',
    'select_studio_session',
    'get_studio_state',
    'get_explorer_tree',
    'get_runtime_snapshot',
    'get_runtime_tree',
    'get_test_status',
    'script_read',
    'script_edit',
    'script_create',
    'execute_luau',
    'get_selection',
    'get_properties',
    'set_properties',
    'create_instance',
    'delete_instance',
    'search_instances',
    'search_scripts',
    'stop_test',
    'capture_screenshot',
    'get_performance_stats',
    'output_get',
    'play_test',
    'get_instance_path',
    'move_instance',
    'duplicate_instance',
    'create_part',
    'create_model',
    'get_errors',
    'get_client_output',
    'get_test_results',
    'get_script_references',
    'get_remote_events'
  ]::text[]));
