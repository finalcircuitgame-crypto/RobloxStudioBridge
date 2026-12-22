export const PROTOCOL_VERSION = 1;

export const TOOL_NAMES = [
  "list_studio_sessions",
  "publish_place",
  "select_studio_session",
  "get_studio_state",
  "get_explorer_tree",
  "script_read",
  "script_edit",
  "script_create",
  "execute_luau",
  "output_get",
  "play_test",
  "get_selection",
  "get_properties",
  "set_properties",
  "create_instance",
  "delete_instance",
  "search_instances",
  "search_scripts",
  "stop_test",
  "capture_screenshot",
  "get_performance_stats",
  "get_test_status",
  "start_video_recording",
  "stop_video_recording",
  "move_instance",
  "duplicate_instance",
  "get_errors",
  "get_script_references",
  "get_instance_path",
  "create_part",
  "create_model",
  "get_test_results",
  "get_runtime_snapshot",
  "get_runtime_tree",
  "get_client_output",
  "get_remote_events"
] as const;

export type ToolName = typeof TOOL_NAMES[number];

export interface BridgeRequest {
  id: string;
  protocolVersion: number;
  tool: ToolName;
  args: Record<string, unknown>;
  createdAt: number;
  expiresAt: number;
  targetStudioId?: string;
}

export interface BridgeResult {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface PluginIdentity {
  studioId: string;
  placeId?: number;
  placeName?: string;
  jobId?: string;
  connectedAt: number;
  lastSeenAt: number;
}

export function isToolName(value: unknown): value is ToolName {
  return typeof value === "string" && (TOOL_NAMES as readonly string[]).includes(value);
}

export function isSafeScriptPath(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 512
    && !value.includes("\\")
    && !value.split(".").some((part) => part === "" || part === "..")
    && /^[A-Za-z0-9_ .%-]+(?:\.[A-Za-z0-9_ .%-]+)*$/.test(value);
}
