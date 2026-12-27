const $ = (id) => document.getElementById(id);
let createMode = false;
let toastTimer;
let lastStatus = null;

function message(text, good = false) {
  const node = $("message");
  node.textContent = text;
  node.className = good ? "show" : "show error";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.className = ""; }, 3800);
}

async function run(button, action) {
  if (button) button.disabled = true;
  try { await action(); }
  catch (error) { message(error.message || String(error)); }
  finally { if (button) button.disabled = false; }
}

function setDot(id, state) {
  const node = $(id);
  node.className = "dot" + (state === "good" ? " good" : state === "warn" ? " warn" : "");
}

function setCreateMode(enabled) {
  createMode = enabled;
  $("signIn").textContent = enabled ? "Create account" : "Sign in";
  $("createAccountMode").textContent = enabled ? "Back to sign in" : "Create account";
  $("accountHint").textContent = enabled
    ? "Create your Bridge account to pair this PC."
    : "Sign in to pair this PC with your Bridge account.";
  $("password").autocomplete = enabled ? "new-password" : "current-password";
}

async function refresh() {
  const status = await window.bridge.getStatus();
  lastStatus = status;

  $("signedOutView").classList.toggle("hidden", status.signedIn);
  $("signedInView").classList.toggle("hidden", !status.signedIn);
  if (status.signedIn) {
    $("accountEmail").textContent = status.email || "Signed in";
    $("accountAvatar").textContent = (status.email || "U").slice(0, 1).toUpperCase();
    $("dashboardAccount").textContent = status.email || "Bridge account connected";
    $("dashboardAccountHint").textContent = "This PC is paired to your account";
  } else {
    $("dashboardAccount").textContent = "Account not connected";
    $("dashboardAccountHint").textContent = "Sign in to pair this PC";
  }

  const studioReady = Boolean(status.agentHealthy && status.pluginInstalled && status.relayState === "connected");
  const signedIn = Boolean(status.signedIn);
  const stateText = studioReady ? "Connected" : status.agentHealthy ? "Agent running" : status.pluginInstalled ? "Plugin installed" : "Not connected";
  $("studioState").textContent = stateText;
  setDot("studioDot", studioReady ? "good" : status.agentHealthy || status.pluginInstalled ? "warn" : "idle");

  $("overallText").textContent = studioReady ? "Bridge is ready" : signedIn ? "Ready to set up" : "Account needed";
  setDot("overallDot", studioReady ? "good" : signedIn ? "warn" : "idle");

  $("heroTitle").textContent = studioReady ? "You're all connected." : status.agentHealthy ? "One step from ready." : "Bring Studio online.";
  $("heroCopy").textContent = studioReady
    ? "Your local agent and Studio plugin are connected. Open Roblox Studio and start building."
    : status.agentHealthy
      ? "Your local agent is running. Install or refresh the Studio plugin to finish connecting."
      : "Connect your Roblox Studio plugin and local agent in one step. Your projects stay on your PC.";
  $("connectStudio").textContent = studioReady ? "Reinstall / refresh Studio plugin" : "Connect Roblox Studio";
  $("stopAgent").classList.toggle("hidden", !status.agentHealthy);
  $("stopAgentSettings").classList.toggle("hidden", !status.agentHealthy);
  $("deviceLabel").textContent = "This PC · " + (status.deviceId ? status.deviceId.slice(0, 8) : "Local agent");

  $("studioStatus").textContent = [
    "Setup: " + (status.setupMode || "not configured"),
    "Device: " + (status.deviceId || "not assigned"),
    "Local agent: " + (status.agentHealthy ? "running" : "not running"),
    "Cloud relay: " + (status.relayState || "unknown"),
    ...(status.relayError ? ["Relay message: " + status.relayError] : []),
    "Studio plugin: " + (status.pluginInstalled ? "installed" : "not installed"),
    ...(status.agentLogs || [])
  ].join("\n");
}

$("signIn").addEventListener("click", () => run($("signIn"), async () => {
  const email = $("email").value.trim();
  const password = $("password").value;
  if (!email || !password) throw new Error("Enter your email and password first.");
  if (createMode) {
    const result = await window.bridge.signUp(email, password);
    await refresh();
    if (result.confirmationRequired) {
      message("Check your email to confirm your account, then sign in.", true);
      setCreateMode(false);
    } else {
      message(result.alreadyExisted ? "That account already existed. You're signed in." : "Account created. You're signed in.", true);
    }
  } else {
    const result = await window.bridge.signIn(email, password);
    $("password").value = "";
    await refresh();
    message("Welcome back" + (result.email ? ", " + result.email : "") + ".", true);
  }
}));

$("createAccountMode").addEventListener("click", () => setCreateMode(!createMode));

$("signOut").addEventListener("click", () => run($("signOut"), async () => {
  await window.bridge.signOut();
  await refresh();
  message("Signed out.", true);
}));

$("connectStudio").addEventListener("click", () => run($("connectStudio"), async () => {
  if (!lastStatus?.signedIn && lastStatus?.setupMode !== "legacy-imported") {
    throw new Error("Sign in to your Bridge account first.");
  }
  const result = await window.bridge.connectStudio();
  await refresh();
  message("Studio plugin installed. " + (result.instruction || "Restart Roblox Studio to load it."), true);
}));

$("startAgentOnly").addEventListener("click", () => run($("startAgentOnly"), async () => {
  const result = await window.bridge.startAgentOnly();
  await refresh();
  message(result.message || "Local agent started.", true);
}));

$("stopAgent").addEventListener("click", () => run($("stopAgent"), async () => {
  const result = await window.bridge.stopAgent();
  await refresh();
  message(result.message || "Local agent stopped.", true);
}));

$("copyUrl").addEventListener("click", () => run($("copyUrl"), async () => {
  await window.bridge.copyMcpUrl();
  message("MCP address copied to your clipboard.", true);
}));

$("openChatGPT").addEventListener("click", () => run($("openChatGPT"), async () => {
  await window.bridge.connectChatGPT();
  message("ChatGPT opened. Add the MCP address and approve the connection.", true);
}));
$("openChatGPTSetup").addEventListener("click", () => run($("openChatGPTSetup"), async () => {
  await window.bridge.connectChatGPT();
  message("ChatGPT opened. Add the MCP address and approve the connection.", true);
}));

$("importLegacy").addEventListener("click", () => run($("importLegacy"), async () => {
  const result = await window.bridge.importLegacy();
  if (result.canceled) return;
  await refresh();
  message(result.message, true);
}));

$("refreshStatus").addEventListener("click", () => run($("refreshStatus"), async () => {
  await refresh();
  message("Status refreshed.", true);
}));

refresh().catch(error => message(error.message));
setInterval(() => refresh().catch(() => {}), 7000);


$("checkUpdates").addEventListener("click", () => run($("checkUpdates"), async () => {
  await window.bridge.checkForUpdates();
  message("Checking GitHub for a newer Bridge release…", true);
}));

window.bridge.onUpdateStatus((status) => {
  message(status.message, status.kind !== "error");
  if (status.kind === "success" && status.message.includes("up to date")) {
    $("versionLabel").textContent = "UP TO DATE";
  } else if (status.message.includes("found")) {
    $("versionLabel").textContent = "UPDATE AVAILABLE";
  }
});


// Fluid workspace navigation and compact hamburger menu.
const pages = {
  dashboard: { node: $("pageDashboard"), title: "Your workspace.<br>All in sync.", copy: "A calm little control center for Roblox Studio and ChatGPT.", nav: $("navDashboard") },
  setup: { node: $("pageSetup"), title: "Everything connected.", copy: "Manage your Bridge account and ChatGPT connection.", nav: $("navSetup") },
  settings: { node: $("pageSettings"), title: "Your controls.<br>Right where you need them.", copy: "Local agent, diagnostics, and application maintenance.", nav: $("navSettings") }
};
let activePage = "dashboard";
function navigate(page) {
  if (!pages[page]) return;
  activePage = page;
  for (const [key, value] of Object.entries(pages)) {
    value.node.classList.toggle("hidden", key !== page);
    value.nav.classList.toggle("active", key === page);
  }
  $("welcomeTitle").innerHTML = pages[page].title;
  $("welcomeCopy").textContent = pages[page].copy;
  $("navMenu").classList.add("hidden");
  $("menuButton").setAttribute("aria-expanded", "false");
}
function toggleMenu(force) {
  const open = typeof force === "boolean" ? force : $("navMenu").classList.contains("hidden");
  $("navMenu").classList.toggle("hidden", !open);
  $("menuButton").setAttribute("aria-expanded", String(open));
}
$("menuButton").addEventListener("click", (event) => {
  event.stopPropagation();
  toggleMenu();
});
$("navMenu").addEventListener("click", (event) => event.stopPropagation());
document.addEventListener("click", () => toggleMenu(false));
$("navDashboard").addEventListener("click", () => navigate("dashboard"));
$("navSetup").addEventListener("click", () => navigate("setup"));
$("navSettings").addEventListener("click", () => navigate("settings"));
$("goSetup").addEventListener("click", () => navigate("setup"));
$("menuCheckUpdates").addEventListener("click", () => {
  navigate("settings");
  run($("checkUpdates"), async () => {
    await window.bridge.checkForUpdates();
    message("Checking GitHub for a newer Bridge release…", true);
  });
});
$("stopAgentSettings").addEventListener("click", () => run($("stopAgentSettings"), async () => {
  const result = await window.bridge.stopAgent();
  await refresh();
  message(result.message || "Local agent stopped.", true);
}));
