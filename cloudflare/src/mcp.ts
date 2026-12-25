import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
interface WakeNamespace { idFromName(name:string):unknown; get(id:unknown):{fetch(request:Request):Promise<Response>}; }
interface Env { BRIDGE_WAKE_HUB:WakeNamespace; SUPABASE_URL:string; SUPABASE_SERVICE_ROLE_KEY:string; SUPABASE_ANON_KEY?:string; RSB_MCP_ALLOWED_HOSTS?:string; RSB_PUBLIC_ORIGIN?:string; RSB_ALLOWED_USER_ID?:string; RSB_DEFAULT_DEVICE_ID?:string; }
type RequestContext={userId:string;requestId:string;userAgent:string|null;origin:string|null;host:string|null;mcpMethod:string|null;clientName:string|null;clientVersion:string|null};
type Json=Record<string,any>;
const base=(env:Env)=>env.SUPABASE_URL.replace(/\/$/,"");
async function rest(env:Env,path:string,init:RequestInit={}){
 const r=await fetch(base(env)+"/rest/v1/"+path,{...init,headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,"content-type":"application/json",prefer:"return=representation",...(init.headers??{})}});
 const t=await r.text();let data:any=null;try{data=t?JSON.parse(t):null;}catch{}
 if(!r.ok)throw new Error("Supabase request failed ("+r.status+"): "+(data?.message??t.slice(0,200)));return data;
}
async function logDiagnostic(env:Env,level:string,component:string,event:string,message:string,details:Record<string,unknown>={},userId?:string){
 const safe={...details};for(const k of Object.keys(safe))if(/token|secret|password|authorization|cookie|code|credential/i.test(k))safe[k]="[REDACTED]";
 try{await rest(env,"bridge_diagnostics",{method:"POST",body:JSON.stringify({level,component:component.slice(0,64),event:event.slice(0,100),message:message.slice(0,1000),details:safe,user_id:userId??null})});}catch(e){console.error("[RSB:diagnostics]",e);}
}
async function readDiagnostics(env:Env,userId:string,limit=50){
 const n=Math.max(1,Math.min(100,Math.floor(limit)));
 return await rest(env,"bridge_diagnostics?select=id,created_at,level,component,event,message,details&user_id=eq."+encodeURIComponent(userId)+"&order=created_at.desc&limit="+n)??[];
}
async function requireMcp(env:Env,req:Request):Promise<string|null>{
 const token=(req.headers.get("authorization")??"").replace(/^Bearer /,"");if(!token)return null;
 const r=await fetch(base(env)+"/auth/v1/user",{headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+token}});
 if(!r.ok)return null;const user:any=await r.json();return typeof user.id==="string"?user.id:null;
}
// Cache paired-device resolution in warm isolates for short periods.
const deviceCache = new Map<string,{deviceId:string;expiresAt:number}>();
async function resolveDeviceForUser(env:Env,userId:string):Promise<string|null>{
 const cached=deviceCache.get(userId);
 if(cached && cached.expiresAt>Date.now())return cached.deviceId;
 if(cached)deviceCache.delete(userId);
 const rows=await rest(env,"bridge_devices?select=device_id&user_id=eq."+encodeURIComponent(userId)+"&disabled=eq.false&order=last_seen_at.desc.nullslast&limit=1");
 if(rows?.[0]?.device_id){
  const deviceId=String(rows[0].device_id);
  if(deviceCache.size>=100)deviceCache.delete(deviceCache.keys().next().value!);
  deviceCache.set(userId,{deviceId,expiresAt:Date.now()+30_000});
  return deviceId;
 }
 if(env.RSB_ALLOWED_USER_ID!==userId||!env.RSB_DEFAULT_DEVICE_ID)return null;
 const legacy=await rest(env,"bridge_devices?select=device_id&device_id=eq."+encodeURIComponent(env.RSB_DEFAULT_DEVICE_ID)+"&user_id=is.null&disabled=eq.false&limit=1");
 if(!legacy?.length)return null;
 const claimed=await rest(env,"bridge_devices?device_id=eq."+encodeURIComponent(env.RSB_DEFAULT_DEVICE_ID)+"&user_id=is.null",{method:"PATCH",body:JSON.stringify({user_id:userId})});
 const deviceId=claimed?.[0]?.device_id?String(claimed[0].device_id):null;
 if(deviceId){
  if(deviceCache.size>=100)deviceCache.delete(deviceCache.keys().next().value!);
  deviceCache.set(userId,{deviceId,expiresAt:Date.now()+30_000});
 }
 return deviceId;
}
async function notifyAgent(env:Env,deviceId:string):Promise<void>{
 try{
  const id=env.BRIDGE_WAKE_HUB.idFromName(deviceId);
  await env.BRIDGE_WAKE_HUB.get(id).fetch(new Request("https://bridge-wake.internal/wake",{method:"POST"}));
 }catch(error){
  // The request is already durable in Postgres; slow agent polling is the fallback.
  console.error("[RSB:wake] Could not notify the connected agent:",error);
 }
}
async function queueStudioRequest(env:Env,tool:string,args:Record<string,unknown>,context:RequestContext):Promise<unknown>{
 const deviceId=await resolveDeviceForUser(env,context.userId);
 if(!deviceId)throw new Error("No paired Roblox Studio device is registered for this account. Open the Windows Bridge app and pair a device.");
 const id=crypto.randomUUID(),createdAt=new Date(),timeoutMs=tool==="publish_place"?55000:45000,expiresAt=new Date(createdAt.getTime()+timeoutMs);
 await rest(env,"bridge_requests",{method:"POST",body:JSON.stringify({request_id:id,user_id:context.userId,device_id:deviceId,tool_name:tool,args,status:"queued",created_at:createdAt.toISOString(),expires_at:expiresAt.toISOString()})});
 await notifyAgent(env,deviceId);
 const traceDetails={tool,requestId:id,gatewayRequestId:context.requestId,clientName:context.clientName,clientVersion:context.clientVersion,userAgent:context.userAgent,origin:context.origin,host:context.host,mcpMethod:context.mcpMethod,model:"not exposed by MCP client",args:summarizeArgs(args)};
 console.info("[RSB:TRACE]",JSON.stringify({event:"studio_tool_queued",...traceDetails}));
 // Successful tool activity is already represented by the request row and trace log.
 // Keep persistent diagnostics for failures; avoid extra writes for routine success.
 // Return immediately. The caller checks the result in a separate MCP invocation,
 // so every Worker invocation uses only a handful of Supabase subrequests.
 return {status:"queued",requestId:id,tool,expiresAt:expiresAt.toISOString(),nextStep:"Call wait_for_studio_request with this requestId. If it is still pending, call again after a short delay."};
}
async function waitForStudioRequest(env:Env,requestId:string,context:RequestContext):Promise<unknown>{
 const rows=await rest(env,"bridge_requests?select=status,result,error,expires_at,result_read_at,tool_name&request_id=eq."+encodeURIComponent(requestId)+"&user_id=eq."+encodeURIComponent(context.userId)+"&limit=1");
 const data=rows?.[0];
 if(!data)throw new Error("Studio request was not found for this account.");
 if(data.result_read_at)throw new Error("Studio result was already collected.");
 if(data.status!=="completed"&&data.status!=="failed"){
  if(new Date(data.expires_at).getTime()<=Date.now())return {status:"expired",requestId};
  return {status:"pending",requestId,tool:data.tool_name,expiresAt:data.expires_at,retryAfterMs:1000};
 }
 const claimed=await rest(env,"bridge_requests?request_id=eq."+encodeURIComponent(requestId)+"&user_id=eq."+encodeURIComponent(context.userId)+"&result_read_at=is.null",{method:"PATCH",body:JSON.stringify({result_read_at:new Date().toISOString()})});
 if(!claimed?.length)throw new Error("Studio result was already collected.");
 if(data.status==="failed")return {status:"failed",requestId,error:data.error??"Studio operation failed."};
 return {status:"completed",requestId,result:data.result};
}
async function callStudio(env:Env,tool:string,args:Record<string,unknown>,context:RequestContext):Promise<unknown>{
 try{
  const queued=await queueStudioRequest(env,tool,args,context) as {status?:string;requestId?:string;expiresAt?:string};
  if(queued.status!=="queued"||typeof queued.requestId!=="string")return queued;

  // Only two short result checks here. Repeated 500 ms REST polling kept
  // Workers open and generated many redundant database reads.
  const requestId=queued.requestId;
  for(let attempt=0;attempt<2;attempt++){
   await new Promise(resolve=>setTimeout(resolve,750));
   const result=await waitForStudioRequest(env,requestId,context) as {status?:string};
   if(result.status!=="pending")return result;
  }
  return {status:"pending",requestId,tool,expiresAt:queued.expiresAt,retryAfterMs:1500,
   message:"Studio is still processing this request. It remains active; call wait_for_studio_request after retryAfterMs to collect the result."};
 }catch(error){
  await logDiagnostic(env,"ERROR","mcp","mcp.studio_request_failed",error instanceof Error?error.message:"Unknown Studio request failure.",{tool,gatewayRequestId:context.requestId,clientName:context.clientName,clientVersion:context.clientVersion,userAgent:context.userAgent,args:summarizeArgs(args),outcome:"failure"},context.userId);throw error;
 }
}
function summarizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (/token|secret|password|authorization|cookie|credential|code/i.test(key)) {
      safe[key] = "[REDACTED]";
    } else if (key === "source" && typeof value === "string") {
      safe.source = { redacted: true, bytes: new TextEncoder().encode(value).length };
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      safe[key] = summarizeArgs(value as Record<string, unknown>);
    } else if (Array.isArray(value)) {
      safe[key] = value.slice(0, 30).map((item) => typeof item === "string" && item.length > 500 ? item.slice(0, 500) + "…[truncated]" : item);
    } else if (typeof value === "string" && value.length > 1000) {
      safe[key] = value.slice(0, 1000) + "…[truncated]";
    } else {
      safe[key] = value;
    }
  }
  return safe;
}

function registerTools(server: McpServer, context: RequestContext, env: Env): void {
  server.tool("get_diagnostics", "Read recent RobloxStudioBridge service diagnostics, including OAuth validation, relay, MCP, and connection failures. Secrets and credentials are redacted. This tool can only show events recorded by the gateway; Supabase-managed OAuth authorization-code exchange internals may not be available here.", {
    limit: z.number().int().min(1).max(100).default(50)
  }, async (args) => {
    try {
      const logs = await readDiagnostics(env, context.userId, args.limit);
      return { content: [{ type: "text", text: JSON.stringify({ count: logs.length, logs }, null, 2) }] };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: error instanceof Error ? error.message : "Could not retrieve diagnostics." }]
      };
    }
  });

  server.tool("wait_for_studio_request", "Check the status of a queued Roblox Studio command. If status is pending, call this tool again after retryAfterMs. When completed, read the result field. A request can only be collected once.", {
    requestId: z.string().uuid()
  }, async (args) => {
    try {
      return { content: [{ type: "text", text: JSON.stringify(await waitForStudioRequest(env, args.requestId, context), null, 2) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : "Could not read Studio request result." }] };
    }
  });
  server.tool("list_studio_sessions", "List connected Roblox Studio windows, their open places, and the currently selected session.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "list_studio_sessions", {}, context), null, 2) }]
  }));
  server.tool("select_studio_session", "Choose which connected Roblox Studio window receives subsequent Studio commands. Use a studioId returned by list_studio_sessions.", {
    studioId: z.string().min(1).max(128)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "select_studio_session", args, context), null, 2) }] }));
  server.tool("publish_place", "Publish the selected Roblox place using Roblox Studio's native MCP publishing capability. This updates the live experience. Requires confirm=true; Roblox Studio must have its native MCP server enabled and publishing permission granted.", {
    confirm: z.literal(true),
    studioId: z.string().min(1).max(128).optional()
  }, async (args) => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "publish_place", args, context), null, 2) }]
  }));
  server.tool("get_studio_state", "Get the connected Roblox Studio session and current place information.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_studio_state", {}, context), null, 2) }]
  }));
  server.tool("get_explorer_tree", "Read a bounded Explorer hierarchy snapshot. Does not modify the place.", {
    path: z.string().default("game"), maxDepth: z.number().int().min(1).max(8).default(4)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_explorer_tree", args, context), null, 2) }] }));
  server.tool("get_runtime_snapshot", "Inspect the DataModel visible during Play/Run, including test status, players, character positions, camera, Workspace contents, scripts, and recent logs.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_runtime_snapshot", {}, context), null, 2) }]
  }));
  server.tool("get_runtime_tree", "Read a bounded runtime Explorer tree with useful instance properties and attributes. Use during Play/Run to inspect live objects.", {
    path: z.string().min(1).max(512).default("game.Workspace"),
    maxDepth: z.number().int().min(1).max(8).default(4),
    maxNodes: z.number().int().min(1).max(1000).default(250)
  }, async (args) => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_runtime_tree", args, context), null, 2) }]
  }));
  server.tool("get_test_status", "Read whether Studio is in Edit mode or has an active Play/Run test.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_test_status", {}, context), null, 2) }]
  }));
  server.tool("start_video_recording", "Start recording the selected Roblox Studio window to MP4 on the paired Windows host.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "start_video_recording", {}, context), null, 2) }]
  }));
  server.tool("stop_video_recording", "Stop the active Studio MP4 recording and return its saved path and duration.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "stop_video_recording", {}, context), null, 2) }]
  }));
  server.tool("script_read", "Read the source of a Script, LocalScript, or ModuleScript by Explorer path.", {
    path: z.string().min(1).max(512)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "script_read", args, context), null, 2) }] }));
  server.tool("script_edit", "Replace a script's complete source. Requires confirm=true because this changes the place.", {
    path: z.string().min(1).max(512), source: z.string().max(200_000), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "script_edit", args, context), null, 2) }] }));
  server.tool("script_create", "Create a new script under an existing parent. Requires confirm=true.", {
    parentPath: z.string().min(1).max(512), name: z.string().min(1).max(100),
    className: z.enum(["Script", "LocalScript", "ModuleScript"]), source: z.string().max(200_000), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "script_create", args, context), null, 2) }] }));
  server.tool("execute_luau", "Execute Luau code in the selected Roblox Studio plugin context. This can modify the open place; inspect the code and require confirm=true. Returns the code result or an execution error.", {
    code: z.string().min(1).max(50_000), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "execute_luau", args, context), null, 2) }] }));

  server.tool("get_selection", "Read the objects currently selected in Roblox Studio.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_selection", {}, context), null, 2) }]
  }));
  server.tool("get_properties", "Read a list of properties from an Instance by Explorer path.", {
    path: z.string().min(1).max(512), properties: z.array(z.string().min(1).max(100)).min(1).max(50)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_properties", args, context), null, 2) }] }));
  server.tool("set_properties", "Set Instance properties. This modifies the place and requires confirm=true. Typed values support Vector2, Vector3, Color3, UDim, UDim2, CFrame, BrickColor, NumberRange, Rect, and EnumItem.", {
    path: z.string().min(1).max(512), properties: z.record(z.unknown()), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "set_properties", args, context), null, 2) }] }));
  server.tool("create_instance", "Create an Instance under an existing parent. This modifies the place and requires confirm=true.", {
    parentPath: z.string().min(1).max(512), name: z.string().min(1).max(100),
    className: z.string().min(1).max(100), properties: z.record(z.unknown()).optional(), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "create_instance", args, context), null, 2) }] }));
  server.tool("delete_instance", "Destroy an Instance by path. The DataModel root is protected; requires confirm=true.", {
    path: z.string().min(1).max(512), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "delete_instance", args, context), null, 2) }] }));
  server.tool("search_instances", "Search descendants by partial name and/or exact class name.", {
    query: z.string().max(200).default(""), className: z.string().max(100).optional(),
    rootPath: z.string().min(1).max(512).default("game"), limit: z.number().int().min(1).max(100).default(50)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "search_instances", args, context), null, 2) }] }));
  server.tool("search_scripts", "Search Script, LocalScript, and ModuleScript source for a literal text query.", {
    query: z.string().min(1).max(500), rootPath: z.string().min(1).max(512).default("game"),
    limit: z.number().int().min(1).max(50).default(25)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "search_scripts", args, context), null, 2) }] }));
  server.tool("stop_test", "Request that the active Studio test session stop. Requires confirm=true.", {
    confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "stop_test", args, context), null, 2) }] }));
  server.tool("capture_screenshot", "Capture a PNG from a specific connected Roblox Studio window. Pass studioId from list_studio_sessions; defaults to the selected Studio session.", {
    studioId: z.string().min(1).max(128).optional()
  }, async (args) => {
    const value = await callStudio(env, "capture_screenshot", args, context) as { data?: string; mimeType?: string; width?: number; height?: number };
    if (!value?.data || value.mimeType !== "image/png") throw new Error("Studio did not return a PNG screenshot.");
    return { content: [
      { type: "image", data: value.data, mimeType: "image/png" },
      { type: "text", text: JSON.stringify({ width: value.width, height: value.height, format: "PNG" }) }
    ] };
  });
  server.tool("get_performance_stats", "Read Roblox Studio runtime, memory, physics FPS, and Instance-count metrics.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_performance_stats", {}, context), null, 2) }]
  }));


  server.tool("get_instance_path", "Resolve an Instance path and return its class, parent, and ancestor chain.", {
    path: z.string().min(1).max(512)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_instance_path", args, context), null, 2) }] }));
  server.tool("move_instance", "Move a BasePart or Model to a world position while preserving its current rotation. Requires confirm=true.", {
    path: z.string().min(1).max(512), position: z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "move_instance", args, context), null, 2) }] }));
  server.tool("duplicate_instance", "Clone an Instance and its descendants under the same parent. Requires confirm=true.", {
    path: z.string().min(1).max(512), newName: z.string().min(1).max(100).optional(), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "duplicate_instance", args, context), null, 2) }] }));
  server.tool("create_part", "Create an anchored Part under an existing parent, with optional typed properties. Requires confirm=true.", {
    parentPath: z.string().min(1).max(512), name: z.string().min(1).max(100), properties: z.record(z.unknown()).optional(), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "create_part", args, context), null, 2) }] }));
  server.tool("create_model", "Create an empty Model under an existing parent, with optional properties. Requires confirm=true.", {
    parentPath: z.string().min(1).max(512), name: z.string().min(1).max(100), properties: z.record(z.unknown()).optional(), confirm: z.literal(true)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "create_model", args, context), null, 2) }] }));
  server.tool("get_errors", "Read recent ERROR and WARN entries captured by the Studio plugin.", {
    limit: z.number().int().min(1).max(200).default(100)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_errors", args, context), null, 2) }] }));
  server.tool("get_client_output", "Read recent OUTPUT-level Studio messages. Roblox LogService does not reliably identify client/server origin in this plugin context.", {
    limit: z.number().int().min(1).max(200).default(100)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_client_output", args, context), null, 2) }] }));
  server.tool("get_test_results", "Read Studio test state and recent captured logs; this is a status snapshot, not an internal TestService result object.", {
    limit: z.number().int().min(1).max(200).default(100)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_test_results", args, context), null, 2) }] }));
  server.tool("get_script_references", "Find scripts whose source contains a literal reference string for a target Instance. Does not resolve dynamic/runtime references.", {
    targetPath: z.string().min(1).max(512), searchText: z.string().min(1).max(200).optional(), rootPath: z.string().min(1).max(512).default("game"), limit: z.number().int().min(1).max(100).default(50)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_script_references", args, context), null, 2) }] }));
  server.tool("get_remote_events", "List RemoteEvent, UnreliableRemoteEvent, and RemoteFunction instances under an Explorer path.", {
    rootPath: z.string().min(1).max(512).default("game"), limit: z.number().int().min(1).max(250).default(100)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "get_remote_events", args, context), null, 2) }] }));

  server.tool("output_get", "Retrieve recent Roblox Studio Output messages.", {
    limit: z.number().int().min(1).max(200).default(50)
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "output_get", args, context), null, 2) }] }));
  server.tool("play_test", "Start a Studio play test. Requires confirm=true.", {
    confirm: z.literal(true), testMode: z.enum(["Play", "Run"]).default("Play")
  }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(await callStudio(env, "play_test", args, context), null, 2) }] }));
}

export async function handleMcp(request:Request,env:Env):Promise<Response>{
 const requestId=crypto.randomUUID(),startedAt=Date.now();
 const token=(request.headers.get("authorization")??"").replace(/^Bearer /,"");
 const userId=await requireMcp(env,request);
 if(!userId){
  const origin=(env.RSB_PUBLIC_ORIGIN??new URL(request.url).origin).replace(/\/$/,"");
  return new Response(JSON.stringify({error:token?"Unauthorized":"OAuth access token required"}),{status:401,headers:{"content-type":"application/json","cache-control":"no-store","www-authenticate":'Bearer resource_metadata="'+origin+'/api/mcp/oauth-protected-resource"'}});
 }
 const configuredHosts=(env.RSB_MCP_ALLOWED_HOSTS??"")
  .split(",").map(x=>x.trim()).filter(Boolean)
  .map(value=>{try{return new URL(value.includes("://")?value:"https://"+value).host.toLowerCase();}catch{return value.toLowerCase().replace(/\/$/,"");}});
 // A missing optional allowlist must not disable the MCP endpoint entirely.
 // Default to the Worker's configured public origin (or the request URL on workers.dev).
 const canonicalHost=new URL(env.RSB_PUBLIC_ORIGIN??request.url).host.toLowerCase();
 const allowed=configuredHosts.length?configuredHosts:[canonicalHost];
 const host=(request.headers.get("host")??new URL(request.url).host).toLowerCase();
 if(!allowed.includes(host)){
  await logDiagnostic(env,"ERROR","config","mcp.allowed_hosts_rejected","MCP request host is not in the configured MCP host allowlist.",{host,allowedHosts:allowed},userId);
  return new Response(JSON.stringify({error:"MCP host is not allowed. Check RSB_MCP_ALLOWED_HOSTS or RSB_PUBLIC_ORIGIN."}),{status:421,headers:{"content-type":"application/json","cache-control":"no-store"}});
 }
 const body:any=await request.clone().json().catch(()=>({}));
 const clientInfo=body.params?.clientInfo??body.params?.client_info??null;
 const context:RequestContext={userId,requestId,userAgent:request.headers.get("user-agent"),origin:request.headers.get("origin"),host,mcpMethod:typeof body.method==="string"?body.method:null,clientName:typeof clientInfo?.name==="string"?clientInfo.name:null,clientVersion:typeof clientInfo?.version==="string"?clientInfo.version:null};
 const server=new McpServer({name:"roblox-studio-bridge",version:"0.4.0"});
 registerTools(server,context,env);
 const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true,enableDnsRebindingProtection:true,allowedHosts:allowed});
 try{
  await server.connect(transport);
  const response=await transport.handleRequest(request);
  console.info("[RSB:MCP]",JSON.stringify({requestId,event:"response",status:response.status,elapsedMs:Date.now()-startedAt}));
  return response;
 }catch(error){
  console.error("[RSB:MCP] handler failed",error);
  await logDiagnostic(env,"ERROR","mcp","mcp.http_handler_failed",error instanceof Error?error.message:"Unknown MCP HTTP handler failure.",{},userId);
  return new Response(JSON.stringify({error:"MCP request failed"}),{status:500,headers:{"content-type":"application/json","cache-control":"no-store"}});
 }finally{
  await transport.close().catch(()=>{});
  await server.close().catch(()=>{});
 }
}
