import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  isToolName,
  type BridgeRequest,
  type BridgeResult,
  type PluginIdentity
} from "../../../shared/protocol/src/index.js";

const HOST = process.env.RSB_HOST ?? "127.0.0.1";
const PORT = Number(process.env.RSB_PORT ?? 32145);
const TOKEN = process.env.RSB_TOKEN ?? "";
const PLUGIN_BOOTSTRAP_SECRET = process.env.RSB_PLUGIN_BOOTSTRAP_SECRET ?? "";
const REQUEST_TTL_MS = 60_000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_COMPLETED = 500;

if (!TOKEN || TOKEN.length < 32) {
  throw new Error("Set RSB_TOKEN to a random secret of at least 32 characters. See .env.example.");
}
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error("RSB_PORT must be a valid TCP port.");
}

const pending = new Map<string, BridgeRequest>();
const inFlight = new Map<string, BridgeRequest>();
const completed = new Map<string, BridgeResult>();
const publishingStudioIds = new Set<string>();
// Keep the first native MCP stdio process alive for the agent lifetime. It owns
// StudioMCP's localhost listener; short-lived per-request processes can race it
// and leave Studio unable to register its named-pipe connection.
let nativeMcpHostClaimed = false;
const studios = new Map<string, PluginIdentity>();
let selectedStudioId: string | null = null;
let selectedSessionFingerprint: string | null = null;
let selectionMode: "none" | "auto" | "restored" | "explicit" = "none";
const SESSION_TTL_MS = 15_000;
const SESSION_SELECTION_GRACE_MS = 2_000;
const selectionFile = join(homedir(), ".roblox-studio-bridge", "selected-studio.json");

try {
  const saved = JSON.parse(await readFile(selectionFile, "utf8")) as { fingerprint?: unknown };
  if (typeof saved.fingerprint === "string") selectedSessionFingerprint = saved.fingerprint;
} catch {
  // First run, or no saved session selection yet.
}

function sessionFingerprint(session: PluginIdentity): string {
  return JSON.stringify({
    placeId: session.placeId ?? null,
    placeName: (session.placeName ?? "").trim().toLocaleLowerCase(),
    jobId: session.jobId ?? ""
  });
}

async function persistSessionSelection(session: PluginIdentity): Promise<void> {
  selectedSessionFingerprint = sessionFingerprint(session);
  await mkdir(join(homedir(), ".roblox-studio-bridge"), { recursive: true });
  await writeFile(selectionFile, JSON.stringify({
    fingerprint: selectedSessionFingerprint,
    savedAt: new Date().toISOString()
  }, null, 2), "utf8");
}
const execFileAsync = promisify(execFile);
const managedChildren = new Set<ReturnType<typeof spawn>>();
let recordingProcess: ReturnType<typeof spawn> | null = null;
let recordingPath: string | null = null;
let recordingStartedAt: number | null = null;
async function getStudioWindowTitle(): Promise<string> {
  const script = "$p = Get-Process RobloxStudioBeta -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Select-Object -First 1; if ($p) { $p.MainWindowTitle }";
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 5000, windowsHide: true });
  const title = stdout.trim();
  if (!title) throw new Error("Could not find an open Roblox Studio window.");
  return title;
}
async function getStudioWindowTitleForSession(studioId: string): Promise<string> {
  const session = studios.get(studioId);
  if (!session) throw new Error("The requesting Studio session is not connected.");

  const script = "$items = @(Get-Process RobloxStudioBeta -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Select-Object Id, MainWindowTitle); ConvertTo-Json -InputObject $items -Compress";
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 5000, windowsHide: true });
  if (!stdout.trim()) throw new Error("Could not find an open Roblox Studio window.");
  const parsed = JSON.parse(stdout.trim()) as { Id: number; MainWindowTitle: string } | Array<{ Id: number; MainWindowTitle: string }>;
  const windows = Array.isArray(parsed) ? parsed : [parsed];
  const placeName = session.placeName?.trim().toLocaleLowerCase();
  const matches = placeName
    ? windows.filter((item) => item.MainWindowTitle.toLocaleLowerCase().includes(placeName))
    : [];

  if (matches.length === 1) return matches[0].MainWindowTitle;
  if (matches.length > 1) {
    throw new Error(`More than one Roblox Studio window matches "${session.placeName}". Screenshot refused rather than capturing the wrong Studio.`);
  }
  if (windows.length === 1) return windows[0].MainWindowTitle;

  const titles = windows.map((item) => item.MainWindowTitle).filter(Boolean);
  throw new Error(`Could not uniquely match Studio session "${session.placeName ?? studioId}" to a window. Open Studio windows: ${titles.join(" | ") || "none"}`);
}

async function captureStudioScreenshot(studioId: string): Promise<unknown> {
  const ffmpeg = process.env.ROBLOX_STUDIO_FFMPEG || "ffmpeg";
  const title = await getStudioWindowTitleForSession(studioId);
  const args = [
    "-hide_banner", "-loglevel", "error",
    "-f", "gdigrab", "-framerate", "1", "-draw_mouse", "1",
    "-i", `title=${title}`,
    "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"
  ];
  const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  managedChildren.add(child);
  child.once("exit", () => managedChildren.delete(child));
  const stdout: Buffer[] = [];
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("FFmpeg screenshot capture timed out after 12 seconds."));
    }, 12000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`FFmpeg screenshot failed (${code}): ${stderr}`));
      else resolve();
    });
  });
  const png = Buffer.concat(stdout);
  if (png.length < 24 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    throw new Error("FFmpeg did not return a valid PNG image.");
  }

  // Resolve the actual Windows Desktop path (including OneDrive redirection),
  // then keep captures together in a dedicated folder on the Desktop.
  const { stdout: desktopOutput } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", "[Environment]::GetFolderPath('Desktop')"],
    { timeout: 5000, windowsHide: true }
  );
  const desktop = desktopOutput.trim() || join(homedir(), "Desktop");
  const screenshotDirectory = join(desktop, "RobloxStudioScreenshots");
  await mkdir(screenshotDirectory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outputPath = join(screenshotDirectory, `RobloxStudio-${stamp}.png`);
  await writeFile(outputPath, png);

  return {
    mimeType: "image/png",
    data: png.toString("base64"),
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    format: "PNG",
    captureMethod: "Windows FFmpeg gdigrab",
    savedPath: outputPath
  };
}


async function publishThroughNativeStudioMcp(studioId: string): Promise<unknown> {
  if (process.platform !== "win32") throw new Error("Remote publishing is currently supported by the Windows Bridge agent only.");
  const session = studios.get(studioId);
  if (!session || Date.now() - session.lastSeenAt > SESSION_TTL_MS) throw new Error("The selected Roblox Studio session is offline.");
  if (!session.placeId) throw new Error("The selected Studio session has no Roblox Place ID; refusing to publish an unidentified place.");
  if (!process.env.LOCALAPPDATA) throw new Error("LOCALAPPDATA is unavailable; cannot locate Roblox Studio's native MCP server.");
  if (publishingStudioIds.has(studioId)) throw new Error("A publish request is already running for this Studio session.");

  publishingStudioIds.add(studioId);
  // StudioMCP uses a single localhost listener (127.0.0.1:13469). The first
  // process must remain alive as its host; spawning and killing a fresh server
  // for every publish races Studio's periodic registration attempts.
  const keepNativeMcpHost = !nativeMcpHostClaimed;
  if (keepNativeMcpHost) nativeMcpHostClaimed = true;
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn("cmd.exe", ["/d", "/c", "call", join(process.env.LOCALAPPDATA, "Roblox", "mcp.bat")], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"]
    });
    managedChildren.add(child);
    child.once("exit", () => managedChildren.delete(child));
  } catch (error) {
    if (keepNativeMcpHost) nativeMcpHostClaimed = false;
    publishingStudioIds.delete(studioId);
    throw error;
  }

  let stderr = "";
  let buffer = "";
  let nextId = 0;
  const pendingNative = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const failPending = (error: Error) => {
    for (const item of pendingNative.values()) { clearTimeout(item.timer); item.reject(error); }
    pendingNative.clear();
  };
  child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-6000); });
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;
      let message: any;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id === undefined) continue;
      const waiter = pendingNative.get(Number(message.id));
      if (!waiter) continue;
      pendingNative.delete(Number(message.id));
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(message.error.message || ("Native Studio MCP error " + (message.error.code ?? "unknown") + ".")));
      else waiter.resolve(message.result);
    }
  });
  child.once("error", (error) => {
    if (keepNativeMcpHost) nativeMcpHostClaimed = false;
    failPending(new Error("Could not start Roblox Studio's native MCP server: " + error.message));
  });
  child.once("exit", (code) => {
    if (keepNativeMcpHost) nativeMcpHostClaimed = false;
    failPending(new Error("Roblox Studio's native MCP server exited (" + code + "). " + (stderr || "Check that Studio's MCP server is enabled in Assistant settings.")));
  });

  const rpc = (method: string, params?: Record<string, unknown>, timeoutMs = 20_000): Promise<any> => {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pendingNative.delete(id); reject(new Error("Timed out waiting for native Studio MCP method " + method + ".")); }, timeoutMs);
      pendingNative.set(id, { resolve, reject, timer });
      const payload: Record<string, unknown> = { jsonrpc: "2.0", id, method };
      if (params !== undefined) payload.params = params;
      child.stdin?.write(JSON.stringify(payload) + "\n", (error) => {
        if (error) {
          const waiter = pendingNative.get(id);
          if (waiter) { pendingNative.delete(id); clearTimeout(waiter.timer); reject(error); }
        }
      });
    });
  };

  const resultText = (result: any): string => (result?.content ?? [])
    .filter((item: any) => typeof item.text === "string")
    .map((item: any) => item.text).join("\n");
  const decodeResult = (result: any): any => {
    if (result?.isError) throw new Error(resultText(result) || "Roblox Studio rejected the Open Cloud request.");
    if (result?.structuredContent !== undefined) return result.structuredContent;
    const text = resultText(result);
    if (text) {
      try { return JSON.parse(text); } catch { return text; }
    }
    return result;
  };
  const findString = (value: any, keys: RegExp): string | null => {
    if (typeof value === "string") {
      // Open Cloud MCP responses may be returned as HTTP text with a JSON
      // body after the status/header preamble.
      const trimmed = value.trim();
      const starts = [trimmed.indexOf("{"), trimmed.indexOf("[")].filter(index => index >= 0);
      if (starts.length) {
        try { return findString(JSON.parse(trimmed.slice(Math.min(...starts))), keys); } catch { /* not JSON */ }
      }
      return null;
    }
    if (!value || typeof value !== "object") return null;
    if (Array.isArray(value)) {
      for (const item of value) { const found = findString(item, keys); if (found) return found; }
      return null;
    }
    for (const [key, nested] of Object.entries(value)) {
      if (keys.test(key) && typeof nested === "string") return nested;
      const found = findString(nested, keys);
      if (found) return found;
    }
    return null;
  };

  try {
    await rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "RobloxStudioBridge", version: "0.2.1" }
    }, 8_000);
    child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

    const listed = await rpc("tools/list", {}, 8_000);
    const nativeTools = Array.isArray(listed?.tools) ? listed.tools : [];
    const listTool = nativeTools.find((tool: any) => tool?.name === "list_roblox_studios");
    const saveTool = nativeTools.find((tool: any) => tool?.name === "save_place");
    const openCloudTool = nativeTools.find((tool: any) => tool?.name === "open_cloud_invoke");
    if (!listTool) throw new Error("Roblox Studio's native MCP server does not expose list_roblox_studios. Check that Studio MCP is enabled.");
    if (!saveTool) throw new Error("Roblox Studio's native MCP server does not expose save_place. Update or repair the native MCP connection.");
    if (!openCloudTool) throw new Error("Roblox Studio is connected, but its native MCP server does not expose open_cloud_invoke. Enable Studio MCP and restart the Bridge agent.");

    let nativeData: any = null;
    let nativeEntries: any[] = [];
    const visit = (value: any) => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { for (const nested of value) visit(nested); return; }
      const nativeId = value.studio_id ?? value.studioId ?? value.id;
      if (typeof nativeId === "string" && nativeId.trim()) nativeEntries.push(value);
      for (const nested of Object.values(value)) visit(nested);
    };
    // A fresh Studio window may take a few seconds to register with the
    // persistent StudioMCP host. Retry empty discovery responses before failing.
    for (let attempt = 0; attempt < 4; attempt++) {
      const studioListResult = await rpc("tools/call", { name: listTool.name, arguments: {} }, 8_000);
      nativeData = decodeResult(studioListResult);
      nativeEntries = [];
      visit(nativeData);
      if (nativeEntries.length > 0 || attempt === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }

    // Native Studio MCP versions differ: some expose placeId, while others
    // identify an open Studio by its displayed place name only.
    const getNativePlaceId = (item: any): number | null => {
      const raw = item.place_id ?? item.placeId ?? item.PlaceId;
      if (raw === undefined || raw === null || raw === "") return null;
      const parsed = Number(raw);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    };
    const getNativeName = (item: any): string => String(
      item.name ?? item.place_name ?? item.placeName ?? item.display_name ?? item.displayName ?? ""
    ).trim().toLocaleLowerCase();
    const selectedPlaceId = Number(session.placeId);
    const placeIdMatches = nativeEntries.filter((item) => getNativePlaceId(item) === selectedPlaceId);
    // Only use name matching when MCP omitted the Place ID entirely. An
    // explicit, different Place ID must never be overridden by a name match.
    const nameMatches = placeIdMatches.length === 0
      ? nativeEntries.filter((item) => getNativePlaceId(item) === null &&
          getNativeName(item) === String(session.placeName ?? "").trim().toLocaleLowerCase())
      : [];
    const matches = placeIdMatches.length > 0 ? placeIdMatches : nameMatches;
    const unique = [...new Map(matches.map((item) => [String(item.studio_id ?? item.studioId ?? item.id), item])).values()];
    if (unique.length !== 1) {
      const nativeSummary = nativeEntries.map((item) => ({
        keys: Object.keys(item),
        id: item.studio_id ?? item.studioId ?? item.id ?? null,
        name: item.name ?? item.place_name ?? item.placeName ?? item.display_name ?? item.displayName ?? null,
        placeId: item.place_id ?? item.placeId ?? item.PlaceId ?? null
      }));
      const rawSummary = JSON.stringify(nativeData).slice(0, 3500);
      throw new Error(unique.length === 0
        ? "Native Studio MCP could not uniquely match selected Place ID " + session.placeId +
          " / name \"" + (session.placeName ?? "") + "\". Refusing to publish a different place. " +
          "Native entries: " + JSON.stringify(nativeSummary) + ". Native response: " + rawSummary
        : "More than one native Studio window matches the selected place. Refusing to guess which one to publish. " +
          "Native entries: " + JSON.stringify(nativeSummary));
    }
    const nativeStudioId = String(unique[0].studio_id ?? unique[0].studioId ?? unique[0].id);

    const saveSchema = saveTool.inputSchema ?? {};
    const saveArgs: Record<string, unknown> = {};
    for (const key of Object.keys(saveSchema.properties ?? {})) {
      if (/studio.?id/i.test(key)) saveArgs[key] = nativeStudioId;
      else if (/note/i.test(key)) saveArgs[key] = "Saved by RobloxStudioBridge before publishing.";
    }
    const saved = decodeResult(await rpc("tools/call", { name: saveTool.name, arguments: saveArgs }, 60_000));

    const cloudSchema = openCloudTool.inputSchema ?? {};
    const cloudProperties = cloudSchema.properties ?? {};
    const callOpenCloud = async (method: string, endpoint: string, scopes: string[], filePath?: string, mimeType?: string): Promise<any> => {
      const args: Record<string, unknown> = {};
      // Studio's Open Cloud tool schema requires the native Studio window ID.
      // This is distinct from the Bridge session ID used by the relay.
      for (const key of Object.keys(cloudProperties)) {
        if (/^studio.?id$/i.test(key)) args[key] = nativeStudioId;
      }
      if ("method" in cloudProperties) args.method = method;
      if ("endpoint" in cloudProperties) args.endpoint = endpoint;
      if ("scopes" in cloudProperties) args.scopes = scopes;
      if (filePath) {
        const fileSchema = cloudProperties.files;
        if (!fileSchema) throw new Error("Roblox open_cloud_invoke does not support file uploads in this Studio build.");
        if (fileSchema.type === "array" && fileSchema.items?.type === "string") {
          args.files = [filePath];
        } else if (fileSchema.type === "array" && fileSchema.items?.type === "object") {
          const itemProperties = fileSchema.items.properties ?? {};
          const fileEntry: Record<string, unknown> = {};
          for (const key of Object.keys(itemProperties)) {
            if (/^(name|field(name)?)$/i.test(key)) fileEntry[key] = "fileContent";
            else if (/path|file/i.test(key)) fileEntry[key] = filePath;
            else if (/mime|content.?type/i.test(key)) fileEntry[key] = mimeType ?? "application/octet-stream";
          }
          args.files = [fileEntry];
        } else {
          throw new Error("Unsupported open_cloud_invoke files schema; no publish request was sent.");
        }
      }
      const missing = (Array.isArray(cloudSchema.required) ? cloudSchema.required : [])
        .filter((key: string) => !(key in args));
      if (missing.length) throw new Error("open_cloud_invoke requires unsupported fields: " + missing.join(", ") + ".");
      return decodeResult(await rpc("tools/call", { name: openCloudTool.name, arguments: args }, 45_000));
    };

    // multiget-place-details requires Roblox cookie authentication and returns
    // HTTP 401 from an unauthenticated Bridge agent. Use Roblox's place-to-
    // universe lookup endpoint instead; it works for subplaces as well.
    const universeResponse = await fetch("https://apis.roblox.com/universes/v1/places/" + session.placeId + "/universe", {
      signal: AbortSignal.timeout(15_000)
    });
    if (!universeResponse.ok) throw new Error("Could not resolve the universe for Place ID " + session.placeId + " (HTTP " + universeResponse.status + ").");
    const universeDetails = await universeResponse.json() as any;
    const universeId = Number(universeDetails?.universeId ?? universeDetails?.UniverseId);
    if (!Number.isSafeInteger(universeId) || universeId <= 0) throw new Error("Roblox did not return a valid Universe ID for Place ID " + session.placeId + ".");

    const versions = await callOpenCloud("GET", "/assets/v1/assets/" + session.placeId + "/versions", ["asset:read"]);
    const versionNumbers: number[] = [];
    const collectVersions = (value: any): void => {
      if (typeof value === "string") {
        // Studio's MCP response includes an HTTP status/header preamble
        // before the JSON body (for example "GET ... -> 200 OK\\n\\n{...}").
        const trimmed = value.trim();
        const jsonStart = Math.min(
          ...[trimmed.indexOf("{"), trimmed.indexOf("[")].filter(index => index >= 0)
        );
        if (Number.isFinite(jsonStart)) {
          try { collectVersions(JSON.parse(trimmed.slice(jsonStart))); } catch { /* not JSON */ }
        }
        return;
      }
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { for (const item of value) collectVersions(item); return; }
      for (const [key, nested] of Object.entries(value)) {
        if (/^(versionNumber|version)$/i.test(key) && (typeof nested === "number" || (typeof nested === "string" && /^\d+$/.test(nested)))) {
          versionNumbers.push(Number(nested));
        } else if (/^(path|name|resourceName)$/i.test(key) && typeof nested === "string") {
          const match = nested.match(/\/versions\/(\d+)(?:$|[/?])/i);
          if (match) versionNumbers.push(Number(match[1]));
        } else collectVersions(nested);
      }
    };
    collectVersions(versions);
    const sourceVersion = Math.max(...versionNumbers);
    if (!Number.isSafeInteger(sourceVersion) || sourceVersion <= 0) {
      const summary = (() => {
        try {
          return JSON.stringify(versions, (key, value) =>
            /token|secret|authorization|downloadurl|location|^url$/i.test(key) ? "[redacted]" : value
          ).slice(0, 1800);
        } catch { return String(versions).slice(0, 1800); }
      })();
      throw new Error("Could not identify a saved place version in Roblox's asset-version response. Response: " + summary);
    }

    const delivery = await callOpenCloud("GET", "/asset-delivery-api/v1/assetId/" + session.placeId + "/version/" + sourceVersion, ["asset:read"]);
    const downloadUrl = findString(delivery, /^(location|url|downloadUrl)$/i);
    if (!downloadUrl || !/^https:\/\//i.test(downloadUrl)) {
      const summary = (() => {
        try {
          return JSON.stringify(delivery, (key, value) =>
            /token|secret|authorization|downloadurl|location|^url$/i.test(key) ? "[redacted]" : value
          ).slice(0, 1800);
        } catch { return String(delivery).slice(0, 1800); }
      })();
      throw new Error("Roblox did not return a downloadable URL for saved version " + sourceVersion + ". Delivery response: " + summary);
    }

    const download = await fetch(downloadUrl, { signal: AbortSignal.timeout(60_000) });
    if (!download.ok) throw new Error("Could not download saved place version " + sourceVersion + " (HTTP " + download.status + ").");
    const bytes = Buffer.from(await download.arrayBuffer());
    const binaryHeader = Buffer.from("<roblox!");
    const xmlHeader = Buffer.from("<roblox");
    const isBinary = bytes.subarray(0, binaryHeader.length).equals(binaryHeader);
    const isXml = bytes.subarray(0, xmlHeader.length).equals(xmlHeader);
    if (!isBinary && !isXml) throw new Error("Downloaded Roblox place version has an unexpected file signature; refusing to upload it.");
    // Native Studio's open_cloud_invoke attachment validator currently
    // rejects .rbxl/.rbxlx paths even though the publish endpoint accepts
    // the exact same Roblox binary/XML payload. Use its accepted Roblox
    // model container extensions for the temporary attachment filename;
    // do not transform the downloaded bytes.
    const extension = isBinary ? ".rbxm" : ".rbxmx";
    const mimeType = isBinary ? "application/octet-stream" : "application/xml";
    const uploadDirectory = process.env.RSB_ROBLOX_UPLOAD_DIR
      ? process.env.RSB_ROBLOX_UPLOAD_DIR
      : join(homedir(), "Documents", "RobloxStudioBridgeUploads");
    await mkdir(uploadDirectory, { recursive: true });
    const uploadPath = join(uploadDirectory, "place-" + session.placeId + "-v" + sourceVersion + extension);
    await writeFile(uploadPath, bytes);

    const published = await callOpenCloud(
      "POST",
      "/universes/v1/" + universeId + "/places/" + session.placeId + "/versions?versionType=Published",
      ["universe-places:write"],
      uploadPath,
      mimeType
    );
    const findNumber = (value: any): number | null => {
      if (!value || typeof value !== "object") return null;
      if (Array.isArray(value)) {
        for (const item of value) { const found = findNumber(item); if (found !== null) return found; }
        return null;
      }
      for (const [key, nested] of Object.entries(value)) {
        if (/^versionNumber$/i.test(key) && (typeof nested === "number" || (typeof nested === "string" && /^\\d+$/.test(nested)))) return Number(nested);
        const found = findNumber(nested);
        if (found !== null) return found;
      }
      return null;
    };
    const versionNumber = findNumber(published);
    if (versionNumber === null || !Number.isSafeInteger(versionNumber) || versionNumber <= 0) {
      throw new Error("Roblox accepted the publish request but did not return a verifiable version number. Check the place version history before retrying.");
    }
    return {
      published: true,
      placeId: session.placeId,
      universeId,
      placeName: session.placeName ?? null,
      sourceVersion,
      publishedVersion: versionNumber ? Number(versionNumber) : null,
      nativeTools: { save: saveTool.name, openCloud: openCloudTool.name },
      bridgeStudioId: studioId,
      nativeStudioId,
      saved,
      uploadPath
    };
  } finally {
    for (const item of pendingNative.values()) clearTimeout(item.timer);
    pendingNative.clear();
    // Do not terminate the first process: it is the long-lived StudioMCP
    // listener that Studio registers against. Later stdio clients are proxies.
    if (!keepNativeMcpHost) child.kill();
    publishingStudioIds.delete(studioId);
  }
}
async function startVideoRecording(): Promise<unknown> {
  if (recordingProcess && recordingProcess.exitCode === null) throw new Error("A Studio recording is already running.");
  const ffmpeg = process.env.ROBLOX_STUDIO_FFMPEG || "ffmpeg";
  const title = await getStudioWindowTitle();
  const directory = join(homedir(), "Videos", "RobloxStudioBridge");
  await mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const output = join(directory, `Studio-${stamp}.mp4`);
  const child = spawn(ffmpeg, ["-hide_banner", "-loglevel", "warning", "-y", "-f", "gdigrab", "-framerate", "30", "-draw_mouse", "1", "-i", `title=${title}`, "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", output], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 1200);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => { clearTimeout(timer); if (code !== null && code !== 0) reject(new Error(`FFmpeg startup failed (${code}): ${stderr}`)); });
  });
  if (child.exitCode !== null) throw new Error(`FFmpeg did not remain running: ${stderr}`);
  recordingProcess = child; recordingPath = output; recordingStartedAt = Date.now();
  child.once("exit", () => { if (recordingProcess === child) recordingProcess = null; });
  return { started: true, outputPath: output, windowTitle: title, fps: 30 };
}
async function stopVideoRecording(): Promise<unknown> {
  const child = recordingProcess;
  if (!child || child.exitCode !== null) throw new Error("No Studio recording is currently running.");
  const output = recordingPath;
  const durationSeconds = recordingStartedAt ? (Date.now() - recordingStartedAt) / 1000 : 0;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error("FFmpeg did not finalize after the stop command.")); }, 10000);
    child.once("exit", () => { clearTimeout(timeout); resolve(); });
    child.stdin?.write("q\n");
  });
  recordingProcess = null; recordingPath = null; recordingStartedAt = null;
  return { stopped: true, outputPath: output, durationSeconds: Math.round(durationSeconds * 10) / 10 };
}
async function stopStudioTest(): Promise<unknown> {
  const script = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; namespace RSB { public class Native { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); } }'
$p = Get-Process RobloxStudioBeta -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { throw 'Roblox Studio window not found.' }
[RSB.Native]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
[RSB.Native]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 250
(New-Object -ComObject WScript.Shell).SendKeys('+{F5}')
'Stop shortcut sent to Roblox Studio.'
`;
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 8000, windowsHide: true });
  return { stopRequested: true, method: "Studio Shift+F5 shortcut", message: stdout.trim() };
}
async function runHostControl(tool: string): Promise<unknown> {
  if (tool === "start_video_recording") return startVideoRecording();
  if (tool === "stop_video_recording") return stopVideoRecording();
  if (tool === "stop_test") return stopStudioTest();
  throw new Error("Unsupported host control tool.");
}

function getStudioSessions() {
  const now = Date.now();
  for (const [id, studio] of studios) {
    if (now - studio.lastSeenAt > SESSION_TTL_MS) studios.delete(id);
  }

  if (selectedStudioId && !studios.has(selectedStudioId)) {
    // Keep the saved fingerprint, but release the expired runtime GUID so a
    // uniquely matching reconnect can restore the selection after registration.
    selectedStudioId = null;
  }

  const online = [...studios.values()].filter((studio) => now - studio.lastSeenAt <= SESSION_TTL_MS);
  if (!selectedStudioId && selectedSessionFingerprint) {
    const restored = online.filter((studio) => sessionFingerprint(studio) === selectedSessionFingerprint);
    // Restore only when the saved identity maps to exactly one live Studio.
    // Two windows opened on the same place are intentionally treated as ambiguous.
    if (restored.length === 1 && now - restored[0].connectedAt >= SESSION_SELECTION_GRACE_MS) {
      selectedStudioId = restored[0].studioId;
      selectionMode = "restored";
      void persistSessionSelection(restored[0]).catch((error) => {
        console.error("Could not persist restored Studio session selection:", error);
      });
    }
  }
  if (!selectedStudioId && online.length === 1 &&
      now - online[0].connectedAt >= SESSION_SELECTION_GRACE_MS) {
    selectedStudioId = online[0].studioId;
    selectionMode = "auto";
    void persistSessionSelection(online[0]).catch((error) => {
      console.error("Could not persist automatic Studio session selection:", error);
    });
  }

  return {
    sessions: [...studios.values()].map((studio) => ({
      ...studio,
      connected: now - studio.lastSeenAt <= SESSION_TTL_MS,
      selected: studio.studioId === selectedStudioId
    })),
    selectedStudioId
  };
}

function handleSessionTool(tool: string, args: Record<string, unknown>): unknown | undefined {
  if (tool === "list_studio_sessions") return getStudioSessions();
  if (tool === "select_studio_session") {
    const studioId = args.studioId;
    if (typeof studioId !== "string" || !studios.has(studioId)) {
      throw new Error("That Studio session is not connected. Run list_studio_sessions and choose an online session ID.");
    }
    const session = getStudioSessions().sessions.find((item) => item.studioId === studioId);
    if (!session?.connected) throw new Error("That Studio session is offline.");
    selectedStudioId = studioId;
    selectionMode = "explicit";
    const selected = studios.get(studioId)!;
    void persistSessionSelection(selected).catch((error) => {
      console.error("Could not persist Studio session selection:", error);
    });
    return { selectedStudioId, selectedSession: { ...selected, selected: true } };
  }
  return undefined;
}

function authorized(req: IncomingMessage): boolean {
  const supplied = req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const part = Buffer.from(chunk);
    size += part.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request body too large");
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function pruneExpired(): void {
  const now = Date.now();
  for (const [id, item] of pending) {
    if (item.expiresAt <= now) pending.delete(id);
  }
  for (const [id, item] of inFlight) {
    if (item.expiresAt <= now) inFlight.delete(id);
  }
  for (const [id, result] of completed) {
    // Results are retained only briefly so a polling MCP client can collect them.
    const request = inFlight.get(id);
    if (!request && completed.size > MAX_COMPLETED) completed.delete(id);
    void result;
  }
  while (completed.size > MAX_COMPLETED) {
    const oldest = completed.keys().next().value as string | undefined;
    if (!oldest) break;
    completed.delete(oldest);
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);

  // The installer injects a random one-device bootstrap secret into the
  // installed Studio plugin. This lets the plugin obtain its local token
  // without asking the user to copy/paste it. The listener remains loopback-only.
  if (req.method === "GET" && url.pathname === "/plugin/bootstrap") {
    const supplied = url.searchParams.get("secret") ?? "";
    const remoteAddress = req.socket.remoteAddress ?? "";
    const loopback = remoteAddress === "127.0.0.1" || remoteAddress === "::1" || remoteAddress === "::ffff:127.0.0.1";
    const a = Buffer.from(supplied);
    const b = Buffer.from(PLUGIN_BOOTSTRAP_SECRET);
    const valid = PLUGIN_BOOTSTRAP_SECRET.length >= 32 && a.length === b.length && timingSafeEqual(a, b);
    if (!loopback || !valid) return send(res, 404, { error: "Not found" });
    return send(res, 200, { token: TOKEN });
  }

  if (!authorized(req)) return send(res, 401, { error: "Unauthorized" });

  try {
    pruneExpired();

    if (req.method === "POST" && url.pathname === "/shutdown") {
      send(res, 200, { ok: true });
      setTimeout(() => {
        server.close();
        for (const child of managedChildren) {
          try { child.kill(); } catch {}
        }
        setTimeout(() => process.exit(0), 250);
      }, 100);
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      return send(res, 200, {
        ok: true,
        protocolVersion: 1,
        studioConnected: getStudioSessions().sessions.length > 0,
      studioSessions: getStudioSessions().sessions.length,
      selectedStudioId,
      relayState: remoteState,
      relayError: remoteLastError,
        queuedRequests: pending.size,
        inFlightRequests: inFlight.size
      });
    }

    if (req.method === "POST" && url.pathname === "/v1/plugin/capture-screenshot") {
      const body = await readJson(req);
      if (typeof body?.studioId !== "string" || body.studioId.length < 1 || body.studioId.length > 128) {
        return send(res, 400, { error: "A valid Studio session ID is required for screenshot capture." });
      }
      const result = await captureStudioScreenshot(body.studioId);
      return send(res, 200, result);
    }

    if (req.method === "POST" && url.pathname === "/v1/mcp/control") {
      const body = await readJson(req);
      if (!["start_video_recording", "stop_video_recording", "stop_test"].includes(body?.tool)) return send(res, 400, { error: "Unsupported host control tool" });
      const result = await runHostControl(body.tool);
      return send(res, 200, { ok: true, result });
    }
    if (req.method === "POST" && url.pathname === "/v1/mcp/requests") {
      const body = await readJson(req);
      if (!isToolName(body?.tool) || typeof body.args !== "object" || body.args === null || Array.isArray(body.args)) {
        return send(res, 400, { error: "Invalid tool request" });
      }
      if (pending.size + inFlight.size >= 100) {
        return send(res, 429, { error: "Too many outstanding requests" });
      }
      const now = Date.now();
      const id = randomUUID();
      if (body.tool === "publish_place") {
        if (body.args.confirm !== true) return send(res, 400, { error: "publish_place requires confirm=true because it updates the live Roblox experience." });
        const target = typeof body.args.studioId === "string" ? body.args.studioId : selectedStudioId;
        const session = target ? studios.get(target) : undefined;
        if (!target || !session || Date.now() - session.lastSeenAt > SESSION_TTL_MS) return send(res, 409, { error: "No online Studio session is selected. Select the exact place before publishing." });
        const item: BridgeRequest = { id, protocolVersion: 1, tool: body.tool, args: body.args, createdAt: now, expiresAt: now + REQUEST_TTL_MS, targetStudioId: target };
        void publishThroughNativeStudioMcp(target)
          .then((result) => completed.set(id, { id, ok: true, result }))
          .catch((error) => completed.set(id, { id, ok: false, error: error instanceof Error ? error.message : "Native Studio publish failed." }));
        return send(res, 202, item);
      }
      try {
        const controlResult = handleSessionTool(body.tool, body.args);
        if (controlResult !== undefined) {
          const item: BridgeRequest = { id, protocolVersion: 1, tool: body.tool, args: body.args, createdAt: now, expiresAt: now + REQUEST_TTL_MS };
          completed.set(id, { id, ok: true, result: controlResult });
          return send(res, 202, item);
        }
      } catch (error) {
        const item: BridgeRequest = { id, protocolVersion: 1, tool: body.tool, args: body.args, createdAt: now, expiresAt: now + REQUEST_TTL_MS };
        completed.set(id, { id, ok: false, error: error instanceof Error ? error.message : "Session operation failed." });
        return send(res, 202, item);
      }
      const explicitTarget = typeof body.args.studioId === "string" ? body.args.studioId : selectedStudioId;
      if (!explicitTarget) {
        return send(res, 409, {
          error: "No Studio window is selected. Connect one window or choose a session with select_studio_session before sending Studio commands."
        });
      }
      if (!studios.has(explicitTarget) || Date.now() - studios.get(explicitTarget)!.lastSeenAt > SESSION_TTL_MS) {
        return send(res, 409, { error: "The selected Studio session is offline. Choose an online session before sending commands." });
      }
      const item: BridgeRequest = {
        id,
        protocolVersion: 1,
        tool: body.tool,
        args: body.args,
        createdAt: now,
        expiresAt: now + REQUEST_TTL_MS,
        targetStudioId: explicitTarget
      };
      pending.set(item.id, item);
      return send(res, 202, item);
    }

    if (req.method === "GET" && url.pathname.startsWith("/v1/mcp/results/")) {
      const id = url.pathname.slice("/v1/mcp/results/".length);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return send(res, 400, { error: "Invalid request ID" });
      const result = completed.get(id);
      if (result) {
        completed.delete(id);
        return send(res, 200, result);
      }
      const queued = pending.has(id) || inFlight.has(id);
      return send(res, queued ? 202 : 404, { status: queued ? "pending" : "expired" });
    }

    if (req.method === "GET" && url.pathname === "/v1/plugin/next") {
      getStudioSessions();
      // Legacy plugins do not send a studioId. Bind their poll only to the
      // single registered non-UUID identity (PlaceId:JobId), never to whichever
      // session happens to be selected. Otherwise an old window can steal a
      // request intended for a different, GUID-identified Studio window.
      const requestedStudioId = url.searchParams.get("studioId");
      let studioId = requestedStudioId;
      if (!studioId) {
        const legacyStudioIds = [...studios.keys()].filter(
          (id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
        );
        if (legacyStudioIds.length !== 1) {
          return send(res, 409, {
            error: legacyStudioIds.length === 0
              ? "This Studio plugin must be updated to send its runtime studioId."
              : "Multiple legacy Studio sessions cannot be routed safely; update each Studio plugin."
          });
        }
        [studioId] = legacyStudioIds;
      }
      if (!studios.has(studioId)) return send(res, 409, { error: "Studio session is not registered" });
      const item = [...pending.values()].find((candidate) => !candidate.targetStudioId || candidate.targetStudioId === studioId);
      if (!item) return send(res, 204, {});
      pending.delete(item.id);
      inFlight.set(item.id, item);
      return send(res, 200, item);
    }

    if (req.method === "POST" && url.pathname === "/v1/plugin/select-session") {
      const body = await readJson(req);
      if (typeof body?.studioId !== "string" || !studios.has(body.studioId)) {
        return send(res, 404, { error: "Studio session is not registered. Wait for its heartbeat, then try again." });
      }
      const session = studios.get(body.studioId)!;
      if (Date.now() - session.lastSeenAt > SESSION_TTL_MS) {
        studios.delete(body.studioId);
        if (selectedStudioId === body.studioId) selectedStudioId = null;
        return send(res, 409, { error: "Studio session heartbeat expired. Reconnect the plugin and try again." });
      }
      selectedStudioId = body.studioId;
      selectionMode = "explicit";
      void persistSessionSelection(session).catch((error) => {
        console.error("Could not persist Studio session selection:", error);
      });
      return send(res, 200, { ok: true, selectedStudioId, placeId: session.placeId, placeName: session.placeName });
    }

    if (req.method === "POST" && url.pathname === "/v1/plugin/hello") {
      const body = await readJson(req);
      if (typeof body?.studioId !== "string" || body.studioId.length < 1 || body.studioId.length > 128) {
        return send(res, 400, { error: "Invalid Studio identity" });
      }
      const previous = studios.get(body.studioId);
      const now = Date.now();
      const studio: PluginIdentity = {
        studioId: body.studioId,
        placeId: Number.isSafeInteger(body.placeId) ? body.placeId : undefined,
        placeName: typeof body.placeName === "string" ? body.placeName.slice(0, 128) : undefined,
        jobId: typeof body.jobId === "string" ? body.jobId.slice(0, 128) : undefined,
        connectedAt: previous?.connectedAt ?? now,
        lastSeenAt: now
      };
      studios.set(body.studioId, studio);
      // If another window appears after a single-window auto-selection, revoke
      // that guess. Explicit user selections remain stable.
      const onlineCount = [...studios.values()].filter((item) => now - item.lastSeenAt <= SESSION_TTL_MS).length;
      if (onlineCount > 1 && (selectionMode === "auto" || selectionMode === "restored")) {
        selectedStudioId = null;
        selectionMode = "none";
      }
      // Selection is resolved after a short registration grace period.
      return send(res, 200, { ok: true, selected: selectedStudioId === body.studioId });
    }

    if (req.method === "POST" && url.pathname === "/v1/plugin/result") {
      const body = await readJson(req) as BridgeResult;
      if (typeof body?.id !== "string" || !inFlight.has(body.id) || typeof body.ok !== "boolean") {
        return send(res, 400, { error: "Unknown request or invalid result" });
      }
      const result: BridgeResult = {
        id: body.id,
        ok: body.ok,
        ...(body.ok ? { result: body.result } : { error: String(body.error ?? "Studio operation failed").slice(0, 2000) })
      };
      inFlight.delete(body.id);
      completed.set(body.id, result);
      pruneExpired();
      return send(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/v1/studio") {
      const state = getStudioSessions();
      return send(res, 200, { connected: state.sessions.length > 0, ...state });
    }

    return send(res, 404, { error: "Not found" });
  } catch (error) {
    return send(res, 400, { error: error instanceof Error ? error.message : "Bad request" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`RobloxStudioBridge agent listening on http://${HOST}:${PORT}`);
  console.log("Loopback-only listener enabled. Never expose this port to the public internet.");
});

// The desktop app owns this agent. A watchdog also covers Windows Task
// Manager's End task, which cannot run the app's normal shutdown handlers.
const parentPid = Number(process.env.RSB_PARENT_PID ?? 0);
if (Number.isSafeInteger(parentPid) && parentPid > 0) {
  const parentWatchdog = setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      console.log("Desktop app exited; stopping the local agent.");
      clearInterval(parentWatchdog);
      server.close();
      for (const child of managedChildren) {
        try { child.kill(); } catch {}
      }
      setTimeout(() => process.exit(0), 250);
    }
  }, 1500);
  parentWatchdog.unref();
}



const RELAY_URL = process.env.RSB_RELAY_URL?.replace(/\/+$/, "");
const DEVICE_ID = process.env.RSB_DEVICE_ID;
let AGENT_TOKEN = process.env.RSB_AGENT_TOKEN;
const PAIRING_CODE = process.env.RSB_PAIRING_CODE;
let remoteState: "disabled" | "pairing" | "connected" | "reconnecting" = RELAY_URL ? "pairing" : "disabled";
let remoteLastError: string | null = null;
const remoteConfigCount = [RELAY_URL, DEVICE_ID].filter(Boolean).length;
if (remoteConfigCount !== 0 && remoteConfigCount !== 2) {
  throw new Error("Remote mode requires RSB_RELAY_URL and RSB_DEVICE_ID together.");
}
if (!RELAY_URL && (AGENT_TOKEN || PAIRING_CODE)) {
  throw new Error("RSB_AGENT_TOKEN and RSB_PAIRING_CODE require RSB_RELAY_URL and RSB_DEVICE_ID.");
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface RelayWakeSocket extends EventTarget {
  readyState: number;
  send(data: string): void;
  close(): void;
}
const remoteWakeWaiters = new Set<() => void>();
let remoteWakeVersion = 0;
function signalRemotePoller(): void {
  remoteWakeVersion++;
  for (const wake of [...remoteWakeWaiters]) wake();
}
function waitForRemoteWakeOrTimeout(ms: number, observedVersion: number): Promise<void> {
  if (remoteWakeVersion !== observedVersion) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      remoteWakeWaiters.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    remoteWakeWaiters.add(finish);
  });
}

function startRemoteWakeConnection(agentToken: string): void {
  const maintain = async () => {
    let retryDelayMs = 5_000;
    while (true) {
      let socket: RelayWakeSocket | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      try {
        const url = new URL("/api/v1/agent/connect", RELAY_URL);
        // The token is sent as a WebSocket subprotocol, never in the URL or logs.
        const WebSocketCtor = (globalThis as unknown as {
          WebSocket: new (url: URL, protocols: string[]) => RelayWakeSocket;
        }).WebSocket;
        const activeSocket = new WebSocketCtor(url, ["rsb-agent", agentToken]);
        socket = activeSocket;
        let resolveClosed!: () => void;
        const closed = new Promise<void>((resolve) => { resolveClosed = resolve; });
        activeSocket.addEventListener("close", () => resolveClosed(), { once: true });

        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            activeSocket.close();
            reject(new Error("Relay wake socket connection timed out."));
          }, 10_000);
          activeSocket.addEventListener("open", () => {
            clearTimeout(timeout);
            resolve();
          }, { once: true });
          activeSocket.addEventListener("error", () => {
            clearTimeout(timeout);
            reject(new Error("Relay wake socket connection failed."));
          }, { once: true });
          activeSocket.addEventListener("close", () => {
            clearTimeout(timeout);
            reject(new Error("Relay wake socket closed before connecting."));
          }, { once: true });
        });

        retryDelayMs = 5_000;
        activeSocket.addEventListener("message", (event) => {
          const data = (event as unknown as { data?: unknown }).data;
          if (typeof data !== "string" || data === "pong") return;
          try {
            const message = JSON.parse(data) as { type?: string };
            if (message.type === "wake" || message.type === "ready") signalRemotePoller();
          } catch {
            // Ignore unrecognized control messages.
          }
        });
        heartbeat = setInterval(() => {
          if (activeSocket.readyState === 1) {
            try { activeSocket.send("ping"); } catch {}
          }
        }, 30_000);
        console.log("Remote push-wake channel connected.");
        signalRemotePoller();
        await closed;
      } catch (error) {
        console.warn("Remote push-wake channel unavailable; fallback polling remains active:",
          error instanceof Error ? error.message : error);
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        if (socket) {
          try { socket.close(); } catch {}
        }
      }
      await wait(retryDelayMs);
      retryDelayMs = Math.min(60_000, retryDelayMs * 2);
    }
  };
  void maintain();
}

function summarizeToolArgs(args: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (/token|secret|password|authorization|cookie|credential|code/i.test(key)) {
      safe[key] = "[REDACTED]";
    } else if (key === "source" && typeof value === "string") {
      safe.source = { redacted: true, bytes: Buffer.byteLength(value, "utf8") };
    } else if (Array.isArray(value)) {
      safe[key] = value.slice(0, 30);
    } else if (typeof value === "string" && value.length > 1000) {
      safe[key] = value.slice(0, 1000) + "…[truncated]";
    } else {
      safe[key] = value;
    }
  }
  return safe;
}

async function remoteAgentRequest(path: string, body?: unknown): Promise<Response> {
  if (!RELAY_URL || !AGENT_TOKEN) throw new Error("Remote relay is not configured.");
  return fetch(new URL(path, RELAY_URL), {
    method: "POST",
    headers: {
      authorization: `Bearer ${AGENT_TOKEN}`,
      "content-type": "application/json"
    },
    body: body === undefined ? "{}" : JSON.stringify(body),
    signal: AbortSignal.timeout(8_000)
  });
}

const activeRemoteJobs = new Set<string>();
// The Studio plugin intentionally executes one command at a time. Fetching
// 24 remote jobs concurrently only fills its pending queue, lets slow commands
// starve newer requests, and can leave callers with requests that expire before
// Studio reaches them. Keep one remote Studio job in flight per local agent.
const MAX_CONCURRENT_REMOTE_JOBS = 1;

async function processRemoteJob(job: BridgeRequest): Promise<void> {
  if (job.expiresAt <= Date.now()) {
    // Never leak the job ID in activeRemoteJobs: the worker uses this set for
    // backpressure, so an early return without cleanup permanently stalls polls.
    try {
      const expired = await remoteAgentRequest("/api/v1/agent/result", {
        id: job.id,
        ok: false,
        error: "Studio command expired before it could be dispatched."
      });
      if (!expired.ok) {
        console.error(`Could not report expired relay request ${job.id}: HTTP ${expired.status}.`);
      }
    } catch (error) {
      console.error(`Could not report expired relay request ${job.id}:`,
        error instanceof Error ? error.message : error);
    } finally {
      activeRemoteJobs.delete(job.id);
    }
    return;
  }
  let controlResult: unknown;
  try {
    if (["start_video_recording", "stop_video_recording", "stop_test"].includes(job.tool)) controlResult = await runHostControl(job.tool);
    else if (job.tool === "publish_place") {
      if (job.args.confirm !== true) throw new Error("publish_place requires confirm=true because it updates the live Roblox experience.");
      const target = typeof job.args.studioId === "string" ? job.args.studioId : selectedStudioId;
      if (!target || !studios.has(target) || Date.now() - studios.get(target)!.lastSeenAt > SESSION_TTL_MS) throw new Error("No online Studio session is selected. Select the exact place before publishing.");
      controlResult = await publishThroughNativeStudioMcp(target);
    } else controlResult = handleSessionTool(job.tool, job.args);
  }
  catch (error) {
    completed.set(job.id, { id: job.id, ok: false, error: error instanceof Error ? error.message : "Session operation failed." });
  }
  if (controlResult !== undefined) completed.set(job.id, { id: job.id, ok: true, result: controlResult });
  if (controlResult === undefined && !completed.has(job.id)) {
    const explicitTarget = typeof job.args.studioId === "string" ? job.args.studioId : selectedStudioId;
    if (!explicitTarget || !studios.has(explicitTarget) ||
        Date.now() - studios.get(explicitTarget)!.lastSeenAt > SESSION_TTL_MS) {
      completed.set(job.id, {
        id: job.id,
        ok: false,
        error: "No online Studio session is selected. Select an online Studio window before sending commands."
      });
    } else {
      job.targetStudioId = explicitTarget;
      pending.set(job.id, job);
    }
  }

  const requestStartedAt = Date.now();
  const trace = {
    requestId: job.id,
    tool: job.tool,
    args: summarizeToolArgs(job.args),
    source: "MCP caller via Cloudflare relay",
    studioDeviceId: DEVICE_ID
  };
  console.info("[RSB:TRACE]", JSON.stringify({ event: "relay_request_received", ...trace }));
  if (pending.has(job.id)) console.log(`Relay request ${job.id} queued for Studio session ${job.targetStudioId ?? "(unselected)"}: ${job.tool} ${JSON.stringify(trace.args)}`);
  else console.log(`Relay session-control request ${job.id} handled by local agent: ${job.tool}.`);

  try {
    while (Date.now() < job.expiresAt) {
      const result = completed.get(job.id);
      if (result) {
        const posted = await remoteAgentRequest("/api/v1/agent/result", result);
        if (posted.ok) {
          const durationMs = Date.now() - requestStartedAt;
          console.info("[RSB:TRACE]", JSON.stringify({
            event: "relay_request_completed", ...trace, durationMs,
            outcome: result.ok ? "success" : "failure",
            error: result.ok ? undefined : result.error
          }));
          console.log(`Relay request ${job.id} completed: ${job.tool} (${durationMs}ms, ${result.ok ? "success" : "failure"}).`);
          return;
        }
        console.error(`Could not return relay result: HTTP ${posted.status}; retrying.`);
      } else if (!pending.has(job.id) && !inFlight.has(job.id)) {
        // The plugin did not claim the request before its lease expired.
        return;
      }
      await wait(250);
    }
    console.error(`Relay request ${job.id} expired before Studio returned a result.`);
    // Expired in_progress rows are reclaimable by the relay. Explicitly mark
    // this attempt failed or the same stale Studio command will be dispatched
    // again on every poll after its lease expires.
    try {
      const expired = await remoteAgentRequest("/api/v1/agent/result", {
        id: job.id,
        ok: false,
        error: "Studio did not finish the command before its relay deadline. The command was stopped; retry it after Studio is responsive."
      });
      if (!expired.ok) {
        console.error(`Could not report timed-out relay request ${job.id}: HTTP ${expired.status}.`);
      }
    } catch (reportError) {
      console.error(`Could not report timed-out relay request ${job.id}:`,
        reportError instanceof Error ? reportError.message : reportError);
    }
  } catch (error) {
    console.error(`Relay job ${job.id} failed:`, error instanceof Error ? error.message : error);
  } finally {
    pending.delete(job.id);
    inFlight.delete(job.id);
    completed.delete(job.id);
    activeRemoteJobs.delete(job.id);
  }
}

async function runRemoteWorker(): Promise<void> {
  if (!RELAY_URL || !DEVICE_ID) return;

  const tokenDirectory = join(homedir(), ".roblox-studio-bridge");
  const tokenFile = join(tokenDirectory, `agent-token-${DEVICE_ID ?? "default"}`);
  const legacyTokenFile = join(tokenDirectory, "agent-token");
  // An explicit pairing code rotates credentials on the current relay.
  // Ignore any stale token file from a previous relay in this case.
  if (!AGENT_TOKEN && !PAIRING_CODE) {
    try {
      AGENT_TOKEN = (await readFile(tokenFile, "utf8")).trim();
    } catch {
      if (DEVICE_ID && DEVICE_ID === process.env.RSB_DEFAULT_DEVICE_ID) {
        try { AGENT_TOKEN = (await readFile(legacyTokenFile, "utf8")).trim(); }
        catch { /* First pairing for this device. */ }
      }
    }
  }
  if (PAIRING_CODE) {
    const paired = await fetch(new URL("/api/v1/pair", RELAY_URL), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: PAIRING_CODE, deviceId: DEVICE_ID }),
      signal: AbortSignal.timeout(10_000)
    });
    if (!paired.ok) {
      throw new Error(`Pairing failed: HTTP ${paired.status}. Check the one-time code and retry.`);
    }
    const payload = await paired.json() as { agentToken?: string };
    if (!payload.agentToken || payload.agentToken.length < 32) {
      throw new Error("Pairing response did not contain a valid agent token.");
    }
    AGENT_TOKEN = payload.agentToken;
    await mkdir(tokenDirectory, { recursive: true });
    await writeFile(tokenFile, AGENT_TOKEN, { encoding: "utf8", mode: 0o600 });
    console.log(`Paired device ${DEVICE_ID}; token stored in ${tokenFile}.`);
    console.log("Remove RSB_PAIRING_CODE from your environment; the saved token will be reused.");
  }
  if (!AGENT_TOKEN) {
    throw new Error("Remote mode needs RSB_AGENT_TOKEN or RSB_PAIRING_CODE for first-time pairing.");
  }
  remoteState = "connected";
  remoteLastError = null;
  console.log(`Remote relay worker enabled for device ${DEVICE_ID}.`);
  startRemoteWakeConnection(AGENT_TOKEN);

  // Durable Object push notifications wake the agent immediately when a
  // Studio command is queued. A five-minute fallback poll covers reconnect
  // failures and missed notifications without constant idle Worker traffic.
  const MIN_IDLE_POLL_MS = 1_000;
  const MAX_IDLE_POLL_MS = 300_000;
  const MIN_ERROR_RETRY_MS = 1_000;
  const MAX_ERROR_RETRY_MS = 30_000;
  let idlePollDelayMs = MIN_IDLE_POLL_MS;
  let errorRetryDelayMs = MIN_ERROR_RETRY_MS;
  const waitWithJitter = (ms: number) =>
    wait(Math.max(250, Math.round(ms * (0.85 + Math.random() * 0.3))));

  while (true) {
    try {
      if (activeRemoteJobs.size >= MAX_CONCURRENT_REMOTE_JOBS) {
        await wait(250);
        continue;
      }
      const wakeVersionBeforePoll = remoteWakeVersion;
      const response = await remoteAgentRequest("/api/v1/agent/next");
      if (response.status === 204) {
        await waitForRemoteWakeOrTimeout(
          Math.max(250, Math.round(idlePollDelayMs * (0.85 + Math.random() * 0.3))),
          wakeVersionBeforePoll
        );
        idlePollDelayMs = Math.min(MAX_IDLE_POLL_MS, idlePollDelayMs * 2);
        continue;
      }
      if (!response.ok) {
        // Preserve the relay's safe error message so HTTP failures such as 402
        // can be diagnosed without exposing request headers or device tokens.
        const payload = await response.clone().json().catch(() => null) as { error?: unknown; message?: unknown } | null;
        const reason = typeof payload?.error === "string" ? payload.error
          : typeof payload?.message === "string" ? payload.message : "";
        remoteState = "reconnecting";
        remoteLastError = `Relay poll failed: HTTP ${response.status}${reason ? ` — ${reason.slice(0, 300)}` : ""}`;
        console.error(remoteLastError);
        await waitWithJitter(errorRetryDelayMs);
        errorRetryDelayMs = Math.min(MAX_ERROR_RETRY_MS, errorRetryDelayMs * 2);
        continue;
      }
      remoteState = "connected";
      remoteLastError = null;
      errorRetryDelayMs = MIN_ERROR_RETRY_MS;

      const job = await response.json() as BridgeRequest;
      if (!job || typeof job.id !== "string" || !isToolName(job.tool) ||
          typeof job.args !== "object" || job.args === null) {
        console.error("Relay returned a malformed job; ignoring it.");
        await wait(500);
        continue;
      }
      if (job.expiresAt <= Date.now()) {
        idlePollDelayMs = MIN_IDLE_POLL_MS;
        continue;
      }
      if (activeRemoteJobs.has(job.id)) {
        idlePollDelayMs = MIN_IDLE_POLL_MS;
        continue;
      }

      idlePollDelayMs = MIN_IDLE_POLL_MS;
      activeRemoteJobs.add(job.id);
      void processRemoteJob(job);
      // Keep polling while the Studio plugin works through its local queue.
    } catch (error) {
      console.error("Remote relay worker error:", error instanceof Error ? error.message : error);
      await waitWithJitter(errorRetryDelayMs);
      errorRetryDelayMs = Math.min(MAX_ERROR_RETRY_MS, errorRetryDelayMs * 2);
    }
  }
}
if (RELAY_URL) {
  const startWorker = async (): Promise<void> => {
    try {
      await runRemoteWorker();
    } catch (error) {
      remoteState = "reconnecting";
      remoteLastError = error instanceof Error ? error.message : "Remote pairing failed.";
      console.error("Remote relay worker could not start:", remoteLastError);
      setTimeout(() => void startWorker(), 5_000);
    }
  };
  void startWorker();
}
