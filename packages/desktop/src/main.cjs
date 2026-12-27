const { app, BrowserWindow, Menu, ipcMain, safeStorage, shell, clipboard, dialog } = require("electron");
const { autoUpdater } = require("electron-updater");
const { createClient } = require("@supabase/supabase-js");
const { spawn } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const { promises: fs } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const config = require("./config.cjs");

let mainWindow;
let supabase;
let agentProcess = null;
let agentLogs = [];
let updateCheckInProgress = false;
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

const sessionPath = () => path.join(app.getPath("userData"), "auth-session.enc");
const devicePath = () => path.join(app.getPath("userData"), "device.json");
const secretsPath = () => path.join(app.getPath("userData"), "device-secrets.enc");
const legacyConfigPath = () => path.join(app.getPath("userData"), "legacy-config.enc");
const agentTokenPath = (deviceId) => path.join(os.homedir(), ".roblox-studio-bridge", `agent-token-${deviceId}`);
const pluginPath = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Roblox", "Plugins", "RobloxStudioBridge.lua");

const secureAuthStorage = {
  async getItem() {
    try {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable.");
      const encrypted = await fs.readFile(sessionPath(), "utf8");
      return safeStorage.decryptString(Buffer.from(encrypted, "base64"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  },
  async setItem(_key, value) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable.");
    await fs.mkdir(path.dirname(sessionPath()), { recursive: true });
    const encrypted = safeStorage.encryptString(value);
    await fs.writeFile(sessionPath(), encrypted.toString("base64"), { mode: 0o600 });
  },
  async removeItem() {
    await fs.rm(sessionPath(), { force: true });
  }
};

async function readDevice() {
  try { return JSON.parse(await fs.readFile(devicePath(), "utf8")); }
  catch { return { deviceId: randomUUID() }; }
}
async function writeDevice(device) {
  await fs.mkdir(path.dirname(devicePath()), { recursive: true });
  await fs.writeFile(devicePath(), JSON.stringify(device, null, 2), { mode: 0o600 });
}
async function readSecrets() {
  try {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable.");
    const encrypted = await fs.readFile(secretsPath(), "utf8");
    return JSON.parse(safeStorage.decryptString(Buffer.from(encrypted, "base64")));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
async function writeSecrets(secrets) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable.");
  await fs.mkdir(path.dirname(secretsPath()), { recursive: true });
  const encrypted = safeStorage.encryptString(JSON.stringify(secrets));
  await fs.writeFile(secretsPath(), encrypted.toString("base64"), { mode: 0o600 });
}

async function readLegacyConfig() {
  try {
    const encrypted = await fs.readFile(legacyConfigPath(), "utf8");
    return JSON.parse(safeStorage.decryptString(Buffer.from(encrypted, "base64")));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
async function writeLegacyConfig(config) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable.");
  await fs.mkdir(path.dirname(legacyConfigPath()), { recursive: true });
  const encrypted = safeStorage.encryptString(JSON.stringify(config));
  await fs.writeFile(legacyConfigPath(), encrypted.toString("base64"), { mode: 0o600 });
}
function parseEnvFile(source) {
  const values = {};
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "").trim();
    values[match[1]] = value;
  }
  return values;
}


function agentEntryPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, "agent", "packages", "local-agent", "src", "index.js");
  return path.resolve(__dirname, "../../local-agent/dist/packages/local-agent/src/index.js");
}
function pluginSourcePath() {
  if (app.isPackaged) return path.join(process.resourcesPath, "RobloxStudioBridge.plugin.lua");
  return path.resolve(__dirname, "../../studio-plugin/Main.plugin.lua");
}
async function installPlugin(bootstrapSecret) {
  const source = await fs.readFile(pluginSourcePath(), "utf8");
  if (!source.includes("__RSB_BOOTSTRAP_SECRET__")) throw new Error("The bundled Studio plugin is missing its bootstrap placeholder.");
  const installed = source.replace("__RSB_BOOTSTRAP_SECRET__", bootstrapSecret);
  const target = pluginPath();
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, installed, "utf8");
  return target;
}

async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

async function issuePairingCode(accessToken, deviceId) {
  const response = await fetch(new URL("/api/v1/pairing-codes", config.relayUrl), {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ deviceId })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Could not create a device pairing code.");
  return body;
}

async function stopExistingAgent(pluginToken) {
  const ownedProcess = agentProcess;
  try {
    await fetch(`http://127.0.0.1:${config.localAgentPort}/shutdown`, {
      method: "POST",
      headers: { authorization: `Bearer ${pluginToken}` },
      signal: AbortSignal.timeout(1500)
    });
  } catch { /* The old agent may already be stopped. */ }
  for (let attempt = 0; attempt < 15; attempt++) {
    if (!(await agentIsHealthy(pluginToken))) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  // If graceful shutdown did not complete, terminate the child owned by this
  // desktop process instead of leaving a detached agent behind.
  if (ownedProcess && ownedProcess.exitCode === null) {
    try { ownedProcess.kill(); } catch {}
    await Promise.race([
      new Promise(resolve => ownedProcess.once("exit", resolve)),
      new Promise(resolve => setTimeout(resolve, 1000))
    ]);
  }
  if (agentProcess === ownedProcess) agentProcess = null;
}

async function stopAgentForExit() {
  const secrets = await readSecrets().catch(() => null);
  const legacy = await readLegacyConfig().catch(() => null);
  const token = secrets?.pluginToken ?? legacy?.RSB_TOKEN;
  if (token) {
    await stopExistingAgent(token);
  } else if (agentProcess && agentProcess.exitCode === null) {
    try { agentProcess.kill(); } catch {}
    agentProcess = null;
  }
}

async function getAgentHealth(pluginToken) {
  try {
    const response = await fetch(`http://127.0.0.1:${config.localAgentPort}/health`, {
      headers: { authorization: `Bearer ${pluginToken}` },
      signal: AbortSignal.timeout(1200)
    });
    if (!response.ok) return null;
    return await response.json();
  } catch { return null; }
}
async function agentIsHealthy(pluginToken) {
  return Boolean(await getAgentHealth(pluginToken));
}
async function waitForAgent(pluginToken, requireRelay = true) {
  let lastHealth = null;
  for (let attempt = 0; attempt < 40; attempt++) {
    const health = await getAgentHealth(pluginToken);
    if (health) {
      lastHealth = health;
      if (!requireRelay || health.relayState === "connected") return true;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!lastHealth) throw new Error("The local agent did not start. Check that another Bridge instance is not using port 32145.");
  if (lastHealth.relayError) {
    throw new Error("The local agent started, but the cloud relay rejected or could not complete the connection: " + String(lastHealth.relayError).slice(0, 400));
  }
  throw new Error("The local agent started, but it could not connect to the cloud relay. Check the connection status for details.");
}

function startAgent({ pluginToken, bootstrapSecret = "", deviceId, pairingCode, agentToken, relayUrl = config.relayUrl }) {
  if (agentProcess && agentProcess.exitCode === null) return;
  const entry = agentEntryPath();
  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    RSB_HOST: "127.0.0.1",
    RSB_PORT: String(config.localAgentPort),
    RSB_PARENT_PID: String(process.pid),
    RSB_TOKEN: pluginToken,
    RSB_PLUGIN_BOOTSTRAP_SECRET: bootstrapSecret,
    ...(relayUrl ? { RSB_RELAY_URL: relayUrl, RSB_DEVICE_ID: deviceId } : {}),
    ...(agentToken ? { RSB_AGENT_TOKEN: agentToken } : {}),
    ...(pairingCode ? { RSB_PAIRING_CODE: pairingCode } : {})
  };
  if (!relayUrl) {
    delete childEnv.RSB_RELAY_URL;
    delete childEnv.RSB_DEVICE_ID;
    delete childEnv.RSB_AGENT_TOKEN;
    delete childEnv.RSB_PAIRING_CODE;
  }
  const child = spawn(process.execPath, [entry], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    env: childEnv
  });
  child.once("error", error => {
    agentLogs.push(`Agent failed to start: ${error.message}`);
    agentLogs = agentLogs.slice(-30);
  });
  child.once("exit", (code) => {
    if (agentProcess === child) agentProcess = null;
    agentLogs.push(`Agent stopped (exit ${code}).`);
    agentLogs = agentLogs.slice(-30);
  });
  child.unref();
  agentProcess = child;
}

async function readLegacyAgentToken(legacy) {
  if (typeof legacy.RSB_AGENT_TOKEN === "string" && legacy.RSB_AGENT_TOKEN.length >= 32) {
    return legacy.RSB_AGENT_TOKEN;
  }
  const directory = path.join(os.homedir(), ".roblox-studio-bridge");
  const deviceId = legacy.RSB_DEVICE_ID || legacy.RSB_DEFAULT_DEVICE_ID;
  const candidates = [
    ...(deviceId ? [path.join(directory, `agent-token-${deviceId}`)] : []),
    path.join(directory, "agent-token")
  ];
  for (const candidate of candidates) {
    try {
      const token = (await fs.readFile(candidate, "utf8")).trim();
      if (token.length >= 32) return token;
    } catch {}
  }
  return "";
}

async function restartLegacyAgent(legacy, { installPlugin: shouldInstallPlugin = false } = {}) {
  const session = await getSession();
  if (!session) throw new Error("Sign in before repairing your existing Bridge setup.");
  const deviceId = legacy.RSB_DEVICE_ID || legacy.RSB_DEFAULT_DEVICE_ID;
  if (!deviceId) throw new Error("The imported setup has no device ID. Re-import the original .env file so the existing device can be preserved.");
  // Tokens issued by the retired relay are not valid on Cloudflare. Pair
  // this same device again through the signed-in account to rotate credentials.
  const pairing = await issuePairingCode(session.access_token, deviceId);
  const pairingCode = pairing.pairingCode;
  if (typeof pairingCode !== "string" || pairingCode.length < 32) {
    throw new Error("The relay did not return a valid one-time pairing code.");
  }
  const bootstrapSecret = shouldInstallPlugin
    ? randomBytes(32).toString("base64url")
    : (legacy.bootstrapSecret || "");
  await stopExistingAgent(legacy.RSB_TOKEN);
  const updatedLegacy = {
    ...legacy,
    RSB_RELAY_URL: config.relayUrl,
    RSB_DEVICE_ID: deviceId,
    RSB_AGENT_TOKEN: "",
    ...(bootstrapSecret ? { bootstrapSecret } : {})
  };
  await writeLegacyConfig(updatedLegacy);
  startAgent({
    pluginToken: legacy.RSB_TOKEN,
    bootstrapSecret,
    deviceId,
    pairingCode,
    relayUrl: config.relayUrl
  });
  if (shouldInstallPlugin) await installPlugin(bootstrapSecret);
  await waitForAgent(legacy.RSB_TOKEN, true);
  return { legacy: updatedLegacy, deviceId, pluginPath: pluginPath() };
}

async function checkVersionDate() {
  const version = app.getVersion();
  try {
    const response = await fetch(
      `https://api.github.com/repos/finalcircuitgame-crypto/RobloxStudioBridge/releases/tags/v${encodeURIComponent(version)}`,
      { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(8000) }
    );
    if (!response.ok) {
      if (response.status === 404) {
        await dialog.showMessageBox(mainWindow, {
          type: "info",
          title: "Version date",
          message: `Roblox Studio Bridge ${version}`,
          detail: "GitHub does not have a published release date for this version."
        });
        return;
      }
      throw new Error(`GitHub returned HTTP ${response.status}.`);
    }
    const release = await response.json();
    const publishedAt = release.published_at || release.created_at;
    const date = publishedAt
      ? new Date(publishedAt).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" })
      : "Not available";
    await dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "Version date",
      message: `Roblox Studio Bridge ${version}`,
      detail: `Release date: ${date}${release.html_url ? `\\n\\nRelease: ${release.html_url}` : ""}`
    });
  } catch (error) {
    await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Could not check version date",
      message: `Installed version: ${version}`,
      detail: error instanceof Error ? error.message : "Could not retrieve the release date."
    });
  }
}

async function checkForUpdates(manual = false) {
  if (!app.isPackaged) {
    if (manual && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("app:update-status", { message: "Updates are checked in the installed app.", kind: "info" });
    }
    return;
  }
  if (updateCheckInProgress) return;
  updateCheckInProgress = true;
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    agentLogs.push("Update check failed: " + detail);
    agentLogs = agentLogs.slice(-30);
    if (manual && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("app:update-status", { message: "Could not check for updates: " + detail, kind: "error" });
    }
  } finally {
    updateCheckInProgress = false;
  }
}

function installApplicationMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: "Help",
      submenu: [
        { label: "Check for Updates", click: () => { void checkForUpdates(true); } },
        { type: "separator" },
        { label: "Check Version Date", click: () => { void checkVersionDate(); } }
      ]
    }
  ]);
  Menu.setApplicationMenu(menu);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 940,
    height: 700,
    minWidth: 720,
    minHeight: 610,
    backgroundColor: "#f5f7f6",
    title: "Roblox Studio Bridge",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, "index.html"));
}

app.whenReady().then(async () => {
  if (!safeStorage.isEncryptionAvailable()) {
    app.quit();
    return;
  }
  supabase = createClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: { storage: secureAuthStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
  installApplicationMenu();
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

  // Published GitHub releases are checked automatically. Downloads happen in
  // the background; installation waits until the user chooses to restart.
  if (app.isPackaged) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on("checking-for-update", () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("app:update-status", { message: "Checking for updates…", kind: "info" });
      }
    });
    autoUpdater.on("error", error => {
      agentLogs.push(`Updater error: ${error.message}`);
      agentLogs = agentLogs.slice(-30);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("app:update-status", { message: "Update check failed: " + error.message, kind: "error" });
      }
    });
    autoUpdater.on("update-not-available", info => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("app:update-status", { message: `You're up to date (v${info.version}).`, kind: "success" });
      }
    });
    autoUpdater.on("update-available", info => {
      agentLogs.push(`Update ${info.version} found; downloading in the background.`);
      agentLogs = agentLogs.slice(-30);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("app:update-status", { message: `Update v${info.version} found. Downloading in the background…`, kind: "success" });
      }
    });
    autoUpdater.on("update-downloaded", async info => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const choice = await dialog.showMessageBox(mainWindow, {
        type: "info",
        title: "Roblox Studio Bridge update ready",
        message: `Version ${info.version} has been downloaded.`,
        detail: "Restart Roblox Studio Bridge to install the update. You can also install it when you next close the app.",
        buttons: ["Restart now", "Later"],
        defaultId: 0,
        cancelId: 1
      });
      if (choice.response === 0) autoUpdater.quitAndInstall();
    });
    // Check shortly after launch, then keep checking while the app remains open.
    setTimeout(() => { void checkForUpdates(false); }, 7000);
    setInterval(() => { void checkForUpdates(false); }, UPDATE_CHECK_INTERVAL_MS);
  }
});

function normalizeEmail(email) {
  return String(email ?? "").trim().toLowerCase();
}

ipcMain.handle("app:check-updates", async () => {
  await checkForUpdates(true);
  return { checked: true };
});

ipcMain.handle("auth:sign-up", async (_event, { email, password }) => {
  const normalizedEmail = normalizeEmail(email);
  const { data, error } = await supabase.auth.signUp({ email: normalizedEmail, password: String(password) });
  if (error) throw new Error(error.message);

  // Supabase intentionally makes duplicate-email signups look successful when
  // email confirmations are enabled. If no session is returned, try signing
  // in with the submitted credentials so an existing account is not mistaken
  // for a newly-created account.
  if (!data.session) {
    const existingLogin = await supabase.auth.signInWithPassword({
      email: normalizedEmail,
      password: String(password)
    });
    if (!existingLogin.error && existingLogin.data.session) {
      return { confirmationRequired: false, alreadyExisted: true, email: existingLogin.data.user.email };
    }
    if (data.user?.email_confirmed_at || data.user?.confirmed_at) {
      throw new Error("An account with this email already exists, but that password was not accepted. Choose Sign in and use the password for that existing account.");
    }
    return {
      confirmationRequired: true,
      alreadyExisted: false,
      email: data.user?.email ?? normalizedEmail
    };
  }

  return { confirmationRequired: false, alreadyExisted: false, email: data.user?.email ?? normalizedEmail };
});
ipcMain.handle("auth:sign-in", async (_event, { email, password }) => {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: normalizeEmail(email),
    password: String(password)
  });
  if (error) throw new Error(error.message);
  return { email: data.user.email };
});
ipcMain.handle("auth:sign-out", async () => {
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error(error.message);
  return { signedOut: true };
});


ipcMain.handle("bridge:import-legacy", async () => {
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: "Select your existing RobloxStudioBridge .env file",
    properties: ["openFile"],
    filters: [{ name: "All files", extensions: ["*"] }]
  });
  if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
  const envPath = picked.filePaths[0];
  const values = parseEnvFile(await fs.readFile(envPath, "utf8"));
  if (!values.RSB_TOKEN || values.RSB_TOKEN.length < 32) {
    throw new Error("That .env file does not contain a valid RSB_TOKEN (at least 32 characters). Your existing Studio plugin token is required to attach safely.");
  }
  const legacyDeviceId = values.RSB_DEVICE_ID || values.RSB_DEFAULT_DEVICE_ID || "";
  let agentToken = values.RSB_AGENT_TOKEN || "";
  if (!agentToken && legacyDeviceId) {
    const directory = path.join(os.homedir(), ".roblox-studio-bridge");
    for (const filename of ["agent-token-" + legacyDeviceId, "agent-token"]) {
      try { agentToken = (await fs.readFile(path.join(directory, filename), "utf8")).trim(); if (agentToken) break; } catch {}
    }
  }
  const legacy = {
    RSB_TOKEN: values.RSB_TOKEN,
    RSB_RELAY_URL: config.relayUrl,
    RSB_DEVICE_ID: legacyDeviceId,
    RSB_AGENT_TOKEN: agentToken,
    RSB_DEFAULT_DEVICE_ID: values.RSB_DEFAULT_DEVICE_ID || "",
    RSB_ALLOWED_USER_ID: values.RSB_ALLOWED_USER_ID || "",
    importedFrom: path.basename(envPath),
    importedAt: new Date().toISOString()
  };
  await writeLegacyConfig(legacy);
  const existingHealth = await getAgentHealth(legacy.RSB_TOKEN);
  if (existingHealth) {
    return { attached: true, started: false, relayState: existingHealth.relayState || "unknown", message: "Attached to your already-running local agent. Your existing Studio plugin and token were left untouched." };
  }
  const deviceId = legacy.RSB_DEVICE_ID || ("legacy-" + randomUUID());
  startAgent({ pluginToken: legacy.RSB_TOKEN, deviceId, agentToken: legacy.RSB_AGENT_TOKEN || undefined, relayUrl: legacy.RSB_RELAY_URL || null });
  await waitForAgent(legacy.RSB_TOKEN, Boolean(legacy.RSB_RELAY_URL));
  return { attached: true, started: true, relayState: legacy.RSB_RELAY_URL ? "connected" : "disabled", message: "Started the bundled local agent with your existing credentials. Your Studio plugin was not reinstalled or changed." };
});


ipcMain.handle("bridge:get-status", async () => {
  const session = await getSession();
  const device = await readDevice();
  const secrets = await readSecrets();
  const legacy = await readLegacyConfig();
  const activeToken = secrets?.pluginToken ?? legacy?.RSB_TOKEN;
  const healthy = activeToken ? await agentIsHealthy(activeToken) : false;
  const health = healthy ? await getAgentHealth(activeToken) : null;
  return {
    signedIn: Boolean(session),
    email: session?.user?.email ?? null,
    deviceId: legacy?.RSB_DEVICE_ID || legacy?.RSB_DEFAULT_DEVICE_ID || device.deviceId,
    agentHealthy: healthy,
    setupMode: secrets ? "managed" : legacy ? "legacy-imported" : "not-configured",
    relayState: healthy ? health?.relayState ?? "unknown" : "offline",
    relayError: healthy ? health?.relayError ?? null : null,
    pluginInstalled: await fs.access(pluginPath()).then(() => true).catch(() => false),
    agentLogs: agentLogs.slice(-8)
  };
});

ipcMain.handle("bridge:stop-agent", async () => {
  const secrets = await readSecrets();
  const legacy = await readLegacyConfig();
  const pluginToken = secrets?.pluginToken ?? legacy?.RSB_TOKEN;
  if (!pluginToken) throw new Error("No saved Bridge agent credentials were found.");
  const wasRunning = await agentIsHealthy(pluginToken);
  await stopExistingAgent(pluginToken);
  return { stopped: wasRunning || Boolean(agentProcess === null), message: "The local Bridge agent has been stopped." };
});

ipcMain.handle("bridge:start-agent-only", async () => {
  const legacy = await readLegacyConfig();
  const managedSecrets = await readSecrets();

  // Existing imported setups can start their bundled agent without touching
  // the Studio plugin or replacing any of its credentials.
  if (legacy && !managedSecrets) {
    const repaired = await restartLegacyAgent(legacy);
    return {
      started: true,
      relayState: "connected",
      deviceId: repaired.deviceId,
      message: "Existing device reconnected to the current relay. Its device ID, agent token, and Studio plugin were preserved."
    };
  }

  const session = await getSession();
  if (!session) throw new Error("Sign in first so the agent can pair with your Bridge account. No Studio plugin will be installed.");

  let device = await readDevice();
  const secrets = managedSecrets ?? {
    pluginToken: randomBytes(32).toString("base64url"),
    bootstrapSecret: randomBytes(32).toString("base64url")
  };
  if (device.userId && device.userId !== session.user.id) {
    await stopExistingAgent(secrets.pluginToken);
    device = { deviceId: randomUUID() };
  }
  device = { ...device, userId: session.user.id };
  await writeDevice(device);
  await writeSecrets(secrets);

  const healthy = await agentIsHealthy(secrets.pluginToken);
  const alreadyPaired = await fs.access(agentTokenPath(device.deviceId)).then(() => true).catch(() => false);
  const pairing = healthy || alreadyPaired ? null : await issuePairingCode(session.access_token, device.deviceId);
  if (!healthy) {
    startAgent({
      pluginToken: secrets.pluginToken,
      bootstrapSecret: secrets.bootstrapSecret,
      deviceId: device.deviceId,
      pairingCode: pairing?.pairingCode
    });
  }
  await waitForAgent(secrets.pluginToken);
  await writeDevice({ ...device, paired: true });

  return {
    started: !healthy,
    relayState: "connected",
    deviceId: device.deviceId,
    pairingExpiresAt: pairing?.expiresAt ?? null,
    message: healthy
      ? "The local agent is already running. No Studio plugin files were changed."
      : "Local agent started and paired. No Studio plugin was installed, replaced, or modified."
  };
});

ipcMain.handle("bridge:connect-studio", async () => {
  const legacy = await readLegacyConfig();
  const managedSecrets = await readSecrets();
  if (legacy && !managedSecrets) {
    const repaired = await restartLegacyAgent(legacy, { installPlugin: true });
    return {
      pluginPath: repaired.pluginPath,
      deviceId: repaired.deviceId,
      agentStarted: true,
      instruction: "Your existing device was moved to the current relay and the Studio plugin was installed using your existing local plugin token. Restart Roblox Studio to load it."
    };
  }
  const session = await getSession();
  if (!session) throw new Error("Sign in before connecting Roblox Studio.");
  let device = await readDevice();
  const secrets = await readSecrets() ?? {
    pluginToken: randomBytes(32).toString("base64url"),
    bootstrapSecret: randomBytes(32).toString("base64url")
  };
  if (device.userId && device.userId !== session.user.id) {
    await stopExistingAgent(secrets.pluginToken);
    device = { deviceId: randomUUID() };
  }
  device = { ...device, userId: session.user.id };
  await writeDevice(device);
  await writeSecrets(secrets);

  const healthy = await agentIsHealthy(secrets.pluginToken);
  const alreadyPaired = await fs.access(agentTokenPath(device.deviceId)).then(() => true).catch(() => false);
  const pairing = healthy || alreadyPaired ? null : await issuePairingCode(session.access_token, device.deviceId);
  await installPlugin(secrets.bootstrapSecret);
  if (!healthy) {
    startAgent({
      pluginToken: secrets.pluginToken,
      bootstrapSecret: secrets.bootstrapSecret,
      deviceId: device.deviceId,
      pairingCode: pairing?.pairingCode
    });
  }
  await waitForAgent(secrets.pluginToken);
  await writeDevice({ ...device, paired: true, pluginInstalledAt: new Date().toISOString() });

  return {
    pluginPath: pluginPath(),
    deviceId: device.deviceId,
    agentStarted: true,
    pairingExpiresAt: pairing?.expiresAt ?? null,
    instruction: "Open or restart Roblox Studio. The installed plugin will securely retrieve its local token and connect automatically."
  };
});

ipcMain.handle("bridge:connect-chatgpt", async () => {
  await shell.openExternal("https://chatgpt.com/");
  return { opened: true, mcpUrl: `${config.relayUrl}/api/mcp` };
});
ipcMain.handle("bridge:copy-mcp-url", async () => {
  const url = `${config.relayUrl}/api/mcp`;
  clipboard.writeText(url);
  return { copied: true, url };
});

let completingQuit = false;
app.on("before-quit", (event) => {
  if (completingQuit) return;
  event.preventDefault();
  completingQuit = true;
  void stopAgentForExit().finally(() => app.quit());
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
