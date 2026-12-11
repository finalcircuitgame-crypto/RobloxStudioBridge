# RobloxStudioBridge Studio plugin

This folder contains the executable plugin entry point: `Main.plugin.lua`.

## Build the installable plugin model

The repository includes a Rojo project file so the plugin can be packaged as a native Roblox model (`.rbxm`).

1. Install [Rojo](https://rojo.space/docs/v7/) and make sure `rojo` is available on your PATH.
2. From the repository root, run:

   ```powershell
   npm run build:plugin
   ```

3. The generated file will be at `dist/RobloxStudioBridge.rbxm`.
4. In Roblox Studio, use the local plugin workflow to install/save that model as a local plugin. The model contains a Script named `RobloxStudioBridge`; keep it at the model root.
5. Open the **RobloxStudioBridge** toolbar panel.

The `.rbxm` is a packaged copy of the plugin source at build time. After changing `Main.plugin.lua`, rebuild the model and reinstall/reload the local plugin to pick up the changes.

## Connect

1. Start the local agent from the repository root.
2. Paste the same `RSB_TOKEN` used by the local agent into the plugin panel.
3. Click **Save token and connect**.
4. Keep the panel open while sending MCP requests.

The first localhost request may trigger a Studio plugin network permission prompt. Allow it only when the local agent is running on your own machine.

## Supported operations

- Studio/place state
- Bounded Explorer tree snapshots
- Script source read, replace, and creation
- Output messages emitted after the plugin loads
- Play and Run test launch via `StudioTestService`

Script writes, script creation, and play-test launch require explicit `confirm: true` in the MCP request. The plugin validates these confirmations again.

## Security notes

- The plugin stores the local agent token using `plugin:SetSetting`. This is a local convenience setting, not a dedicated secret vault. Do not share your Studio plugin settings or token.
- The agent must remain bound to loopback (`127.0.0.1`).
- Do not port-forward or expose the agent port.
- The plugin does not expose arbitrary shell execution or arbitrary Luau evaluation.
