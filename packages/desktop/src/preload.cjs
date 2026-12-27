const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bridge", {
  getStatus: () => ipcRenderer.invoke("bridge:get-status"),
  signUp: (email, password) => ipcRenderer.invoke("auth:sign-up", { email, password }),
  signIn: (email, password) => ipcRenderer.invoke("auth:sign-in", { email, password }),
  signOut: () => ipcRenderer.invoke("auth:sign-out"),
  importLegacy: () => ipcRenderer.invoke("bridge:import-legacy"),
  connectStudio: () => ipcRenderer.invoke("bridge:connect-studio"),
  startAgentOnly: () => ipcRenderer.invoke("bridge:start-agent-only"),
  stopAgent: () => ipcRenderer.invoke("bridge:stop-agent"),
  connectChatGPT: () => ipcRenderer.invoke("bridge:connect-chatgpt"),
  copyMcpUrl: () => ipcRenderer.invoke("bridge:copy-mcp-url"),
  checkForUpdates: () => ipcRenderer.invoke("app:check-updates"),
  onUpdateStatus: (callback) => ipcRenderer.on("app:update-status", (_event, status) => callback(status))
});
