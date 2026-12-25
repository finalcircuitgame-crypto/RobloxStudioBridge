import { handleMcp } from "./mcp";
export { BridgeWakeHub } from "./wake-hub";
interface WakeNamespace { idFromName(name:string):unknown; get(id:unknown):{fetch(request:Request):Promise<Response>}; }
interface Env {
  BRIDGE_WAKE_HUB: WakeNamespace;
  SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string; SUPABASE_ANON_KEY?: string; SUPABASE_PUBLISHABLE_KEY?: string;
  RSB_ALLOWED_USER_ID?: string; RSB_DEFAULT_DEVICE_ID?: string; RSB_PUBLIC_ORIGIN?: string; ASSETS: { fetch(request: Request): Promise<Response> };
}
type Json = Record<string, any>;
const TOOL_ALLOWLIST = new Set(["get_diagnostics","list_studio_sessions","select_studio_session","publish_place","get_studio_state","get_explorer_tree","get_runtime_snapshot","get_runtime_tree","get_test_status","start_video_recording","stop_video_recording","script_read","script_edit","script_create","execute_luau","get_selection","get_properties","set_properties","create_instance","delete_instance","search_instances","search_scripts","stop_test","capture_screenshot","get_performance_stats","get_instance_path","move_instance","duplicate_instance","create_part","create_model","get_errors","get_client_output","get_test_results","get_script_references","get_remote_events","output_get","play_test"]);
const headers={"cache-control":"no-store","content-type":"application/json; charset=utf-8"};
const json=(body:unknown,status=200,extra:Record<string,string>={})=>new Response(JSON.stringify(body),{status,headers:{...headers,...extra}});
const noContent=()=>new Response(null,{status:204,headers:{"cache-control":"no-store"}});
function bearer(req:Request){const h=req.headers.get("authorization")??"";return h.startsWith("Bearer ")?h.slice(7):"";}
function hex(bytes:ArrayBuffer){return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,"0")).join("");}
async function sha256(value:string){return hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)));}
function randomToken(bytes=32){const a=new Uint8Array(bytes);crypto.getRandomValues(a);return btoa(String.fromCharCode(...a)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");}
function validId(id:string){return /^[0-9a-f-]{36}$/i.test(id);}
async function db(env:Env,path:string,init:RequestInit={}){
 const response=await fetch(env.SUPABASE_URL.replace(/\/$/,"")+"/rest/v1/"+path,{...init,headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,"content-type":"application/json",prefer:"return=representation",...(init.headers??{})}});
 const body=await response.text();let parsed:any=null;try{parsed=body?JSON.parse(body):null;}catch{}
 if(!response.ok)throw new Error("Supabase request failed ("+response.status+"): "+(parsed?.message??body.slice(0,300)));return parsed;
}
async function rpc(env:Env,name:string,args:Json){
 const response=await fetch(env.SUPABASE_URL.replace(/\/$/,"")+"/rest/v1/rpc/"+name,{method:"POST",headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,"content-type":"application/json"},body:JSON.stringify(args)});
 if(!response.ok)throw new Error("Supabase RPC failed: "+response.status);return response.json();
}
async function userForToken(env:Env,token:string){
 if(!token)return null;const r=await fetch(env.SUPABASE_URL.replace(/\/$/,"")+"/auth/v1/user",{headers:{apikey:env.SUPABASE_ANON_KEY??env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+token}});
 if(!r.ok)return null;const u:any=await r.json();return typeof u.id==="string"?u.id:null;
}
async function deviceForUser(env:Env,userId:string){
 const rows=await db(env,"bridge_devices?select=device_id&user_id=eq."+encodeURIComponent(userId)+"&disabled=eq.false&order=last_seen_at.desc.nullslast&limit=1");
 if(rows?.[0]?.device_id)return String(rows[0].device_id);
 if(env.RSB_ALLOWED_USER_ID!==userId||!env.RSB_DEFAULT_DEVICE_ID)return null;
 const legacy=await db(env,"bridge_devices?select=device_id&device_id=eq."+encodeURIComponent(env.RSB_DEFAULT_DEVICE_ID)+"&user_id=is.null&disabled=eq.false");
 if(!legacy?.length)return null;
 const claimed=await db(env,"bridge_devices?device_id=eq."+encodeURIComponent(env.RSB_DEFAULT_DEVICE_ID)+"&user_id=is.null",{method:"PATCH",body:JSON.stringify({user_id:userId})});
 return claimed?.[0]?.device_id??null;
}
// Short-lived isolate cache avoids a database lookup on every agent queue poll.
 // Revocations and device disablement take effect within at most 15 seconds.
const agentAuthCache = new Map<string,{deviceId:string;expiresAt:number}>();
async function requireAgent(env:Env,req:Request){
 const token=bearer(req);if(token.length<32)return null;
 const tokenHash=await sha256(token);
 const cached=agentAuthCache.get(tokenHash);
 if(cached && cached.expiresAt>Date.now())return cached.deviceId;
 if(cached)agentAuthCache.delete(tokenHash);
 const rows=await db(env,"bridge_devices?select=device_id&token_hash=eq."+tokenHash+"&disabled=eq.false&limit=1");
 const deviceId=rows?.[0]?.device_id?String(rows[0].device_id):null;
 if(deviceId){
  if(agentAuthCache.size>=100)agentAuthCache.delete(agentAuthCache.keys().next().value!);
  agentAuthCache.set(tokenHash,{deviceId,expiresAt:Date.now()+15_000});
 }
 return deviceId;
}
async function notifyAgent(env:Env,deviceId:string):Promise<void>{
 try{
  const id=env.BRIDGE_WAKE_HUB.idFromName(deviceId);
  const stub=env.BRIDGE_WAKE_HUB.get(id);
  await stub.fetch(new Request("https://bridge-wake.internal/wake",{method:"POST"}));
 }catch(error){
  // Queue persistence is authoritative; the agent's slow poll remains a fallback.
  console.error("[RSB:wake] Could not notify the connected agent:",error);
 }
}
function websocketAgentToken(req:Request):string|null{
 const offered=(req.headers.get("sec-websocket-protocol")??"").split(",").map(value=>value.trim());
 if(offered[0]!=="rsb-agent"||!offered[1]||offered[1].length<32)return null;
 return offered[1];
}
async function route(env:Env,req:Request):Promise<Response>{
 const url=new URL(req.url),path=url.pathname,method=req.method;
 if((path==="/oauth/consent"||path==="/oauth/consent/")&&method==="GET"){
  const assetUrl=new URL("/oauth-consent.html",url);assetUrl.search=url.search;
  return env.ASSETS.fetch(new Request(assetUrl,req));
 }
 if((path==="/login"||path==="/login/")&&method==="GET"){
  const assetUrl=new URL("/login.html",url);assetUrl.search=url.search;assetUrl.hash=url.hash;
  return env.ASSETS.fetch(new Request(assetUrl,req));
 }
 if(path==="/health"||path==="/api/health")return json({ok:true,service:"roblox-studio-bridge-relay",provider:"cloudflare-workers"});
 if(path==="/api/public-config"&&method==="GET"){
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY)return json({error:"Public Supabase configuration is missing"},503);
  return json({supabaseUrl:env.SUPABASE_URL,supabaseAnonKey:env.SUPABASE_ANON_KEY});
 }
 if(path==="/api/mcp/oauth-protected-resource"&&(method==="GET"||method==="OPTIONS")){
  if(method==="OPTIONS")return new Response(null,{status:204,headers:{"access-control-allow-origin":"*","access-control-allow-methods":"GET, OPTIONS","access-control-allow-headers":"Content-Type, Authorization"}});
  const origin=(env.RSB_PUBLIC_ORIGIN??url.origin).replace(/\/$/,"");
  return json({resource:origin+"/api/mcp",authorization_servers:[env.SUPABASE_URL.replace(/\/$/,"")+"/auth/v1"],bearer_methods_supported:["header"],scopes_supported:["openid","email","profile"]},200,{"cache-control":"public, max-age=300","access-control-allow-origin":"*"});
 }
 if(path==="/api/v1/pair"&&method==="POST"){
  const body:any=await req.json().catch(()=>({}));const code=String(body.code??""),deviceId=String(body.deviceId??"");
  if(!/^[a-zA-Z0-9._:-]{1,100}$/.test(deviceId)||code.length<32||code.length>256)return json({error:"Invalid pairing request"},400);
  const token=randomToken();const ok=await rpc(env,"consume_bridge_pairing_code",{p_code_hash:await sha256(code),p_device_id:deviceId,p_token_hash:await sha256(token)});
  return ok===true?json({paired:true,deviceId,agentToken:token}):json({error:"Pairing code is invalid, expired, or already used"},403);
 }
 if(path==="/api/v1/pairing-codes"&&method==="POST"){
  const userId=await userForToken(env,bearer(req));if(!userId)return json({error:"Unauthorized"},401);
  const body:any=await req.json().catch(()=>({}));const deviceId=String(body.deviceId??"").trim();
  if(!/^[a-zA-Z0-9._:-]{1,100}$/.test(deviceId))return json({error:"Invalid deviceId"},400);
  const code=randomToken(),expiresAt=new Date(Date.now()+600000).toISOString();
  const ok=await rpc(env,"create_bridge_pairing_code",{p_user_id:userId,p_device_id:deviceId,p_code_hash:await sha256(code),p_expires_at:expiresAt});
  if(ok!==true)return json({error:"Too many active pairing codes, or pairing request invalid"},429);
  return json({deviceId,pairingCode:code,expiresAt,expiresInSeconds:600},201);
 }
 if(path==="/api/v1/agent/connect"&&method==="GET"){
  const token=websocketAgentToken(req);
  if(!token)return json({error:"Unauthorized"},401);
  const authRequest=new Request(req.url,{headers:{authorization:"Bearer "+token}});
  const deviceId=await requireAgent(env,authRequest);
  if(!deviceId)return json({error:"Unauthorized"},401);
  const id=env.BRIDGE_WAKE_HUB.idFromName(deviceId);
  const stub=env.BRIDGE_WAKE_HUB.get(id);
  // Forward the original upgrade request so Cloudflare preserves its WebSocket handshake.
  // The Durable Object selects only the non-secret "rsb-agent" subprotocol in its response.
  return stub.fetch(req);
 }
 if(path==="/api/v1/agent/next"&&method==="POST"){
  const deviceId=await requireAgent(env,req);if(!deviceId)return json({error:"Unauthorized"},401);
  const data:any=await rpc(env,"claim_bridge_request",{p_device_id:deviceId});const job=Array.isArray(data)?data[0]:data;
  if(!job)return noContent();return json({id:job.request_id,protocolVersion:1,tool:job.tool_name,args:job.args,createdAt:new Date(job.created_at).getTime(),expiresAt:new Date(job.expires_at).getTime()});
 }
 if(path==="/api/v1/agent/result"&&method==="POST"){
  const deviceId=await requireAgent(env,req);if(!deviceId)return json({error:"Unauthorized"},401);
  const body:any=await req.json().catch(()=>({}));const id=String(body.id??""),ok=body.ok;
  if(!validId(id)||typeof ok!=="boolean")return json({error:"Invalid result payload"},400);
  const result=await rpc(env,"complete_bridge_request",{p_device_id:deviceId,p_request_id:id,p_ok:ok,p_result:ok?(body.result??null):null,p_error:ok?null:String(body.error??"Studio operation failed").slice(0,2000)});
  return result===true?json({ok:true}):json({error:"Request not found or no longer active"},404);
 }
 if(path==="/api/v1/mcp/requests"&&method==="POST"){
  const userId=await userForToken(env,bearer(req));if(!userId)return json({error:"Unauthorized"},401);
  const deviceId=await deviceForUser(env,userId);if(!deviceId)return json({error:"No paired device is registered for this account"},409);
  const body:any=await req.json().catch(()=>({})),tool=body.tool,args=body.args;
  if(typeof tool!=="string"||!TOOL_ALLOWLIST.has(tool)||!args||typeof args!=="object"||Array.isArray(args))return json({error:"Invalid tool request"},400);
  const id=crypto.randomUUID(),now=new Date(),expires=new Date(now.getTime()+45000);
  await db(env,"bridge_requests",{method:"POST",body:JSON.stringify({request_id:id,user_id:userId,device_id:deviceId,tool_name:tool,args,status:"queued",created_at:now.toISOString(),expires_at:expires.toISOString()})});
  await notifyAgent(env,deviceId);
  return json({id,status:"queued",expiresAt:expires.getTime()},202);
 }
 const match=path.match(/^\/api\/v1\/mcp\/results\/([0-9a-f-]{36})$/i);
 if(match&&method==="GET"){
  const userId=await userForToken(env,bearer(req));if(!userId)return json({error:"Unauthorized"},401);
  const id=match[1],rows=await db(env,"bridge_requests?select=status,result,error,expires_at,result_read_at&request_id=eq."+id+"&user_id=eq."+encodeURIComponent(userId)+"&limit=1");
  const row=rows?.[0];if(!row)return json({status:"expired"},404);
  if(!["completed","failed"].includes(row.status)){if(new Date(row.expires_at).getTime()<=Date.now())return json({status:"expired"},404);return json({status:row.status},202);}
  if(row.result_read_at)return json({error:"Result already collected"},410);
  await db(env,"bridge_requests?request_id=eq."+id+"&user_id=eq."+encodeURIComponent(userId)+"&result_read_at=is.null",{method:"PATCH",body:JSON.stringify({result_read_at:new Date().toISOString()})});
  return row.status==="failed"?json({id,ok:false,error:row.error}):json({id,ok:true,result:row.result});
 }
 if(path==="/api/mcp")return await handleMcp(req,env);
 return env.ASSETS.fetch(req);
}
export default {async fetch(req:Request,env:Env):Promise<Response>{try{return await route(env,req);}catch(error){console.error("[RSB:Cloudflare]",error);return json({error:"Relay request failed"},500);}}};
