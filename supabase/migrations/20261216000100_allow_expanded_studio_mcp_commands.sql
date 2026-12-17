-- Allow the expanded Studio MCP command set in the durable relay queue.
-- Keep this list aligned with shared/protocol/src/index.ts TOOL_NAMES.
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