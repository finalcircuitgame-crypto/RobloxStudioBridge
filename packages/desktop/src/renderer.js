const $ = (id) => document.getElementById(id);
const message = (text, good = false) => {
  $("message").textContent = text;
  $("message").className = good ? "good" : "";
};
const run = async (button, action) => {
  button.disabled = true;
  try { await action(); }
  catch (error) { message(error.message || String(error)); }
  finally { button.disabled = false; }
};
async function refresh() {
  const status = await window.bridge.getStatus();
  $("accountStatus").textContent = status.signedIn ? `Signed in as ${status.email}` : "Not signed in.";
  $("accountStatus").className = status.signedIn ? "status good" : "status";
  $("studioStatus").textContent = [
    `Setup: ${status.setupMode || "not configured"}`,
    `Device: ${status.deviceId}`,
    `Local agent: ${status.agentHealthy ? "running" : "not running"}`,
    `Cloud relay: ${status.relayState || "unknown"}`,
    ...(status.relayError ? [`Relay error: ${status.relayError}`] : []),
    `Studio plugin: ${status.pluginInstalled ? "installed" : "not installed"}`,
    ...status.agentLogs
  ].join("\n");
}
$("signIn").addEventListener("click", () => run($("signIn"), async () => {
  const result = await window.bridge.signIn($("email").value, $("password").value);
  await refresh().catch(() => {});
  message(`Signed in as ${result.email}.`, true);
}));
$("signUp").addEventListener("click", () => run($("signUp"), async () => {
  const result = await window.bridge.signUp($("email").value, $("password").value);
  await refresh().catch(() => {});
  const status = result.alreadyExisted
    ? "This account already existed. Signed you in."
    : result.confirmationRequired
      ? "Account request received. Check your email to confirm it, then sign in."
      : "Account created and signed in.";
  message(status, true);
}));
$("signOut").addEventListener("click", () => run($("signOut"), async () => {
  await window.bridge.signOut();
  message("Signed out.", true);
  await refresh();
}));
$("startAgentOnly").addEventListener("click", () => run($("startAgentOnly"), async () => {
  const result = await window.bridge.startAgentOnly();
  message(result.message, true);
  await refresh();
}));
$("connectStudio").addEventListener("click", () => run($("connectStudio"), async () => {
  const result = await window.bridge.connectStudio();
  message(`Setup complete. Plugin installed at ${result.pluginPath}. ${result.instruction}`, true);
  await refresh();
}));
$("importLegacy").addEventListener("click", () => run($("importLegacy"), async () => {
  const result = await window.bridge.importLegacy();
  if (result.canceled) return;
  message(result.message, true);
  await refresh();
}));
$("copyUrl").addEventListener("click", () => run($("copyUrl"), async () => {
  await window.bridge.copyMcpUrl();
  message("MCP URL copied.", true);
}));
$("openChatGPT").addEventListener("click", () => run($("openChatGPT"), async () => {
  await window.bridge.connectChatGPT();
  message("ChatGPT opened. Add the copied MCP URL and complete OAuth approval.", true);
}));
refresh().catch(error => message(error.message));
setInterval(() => refresh().catch(() => {}), 5000);
