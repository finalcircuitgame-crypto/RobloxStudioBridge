const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("bridge", {
  getStatus: () => ipcRenderer.invoke("bridge:get-status"),
  signUp: (email, password) => ipcRenderer.invoke("auth:sign-up", { email, password }),
  signIn: (email, password) => ipcRenderer.invoke("auth:sign-in", { email, password }),
  signOut: () => ipcRenderer.invoke("auth:sign-out"),
  importLegacy: () => ipcRenderer.invoke("bridge:import-legacy"),
  connectStudio: () => ipcRenderer.invoke("bridge:connect-studio"),
  connectChatGPT: () => ipcRenderer.invoke("bridge:connect-chatgpt"),
  copyMcpUrl: () => ipcRenderer.invoke("bridge:copy-mcp-url")
});
