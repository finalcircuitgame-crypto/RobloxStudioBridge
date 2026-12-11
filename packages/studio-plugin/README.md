# RobloxStudioBridge Studio plugin

This folder contains the executable plugin entry point: `Main.plugin.lua`.

## Install for local development

1. In Roblox Studio, open the Plugins folder from the local plugin management workflow.
2. Place `Main.plugin.lua` in a plugin package/file recognized by Studio. If using a `.rbxm` plugin model, put the script in the plugin's root as a Script and save it as a local plugin.
3. Start the local agent from the repository root.
4. Open the **RobloxStudioBridge** toolbar panel.
5. Paste the same `RSB_TOKEN` used by the local agent and click **Save token and connect**.
6. Keep the panel open while sending MCP requests.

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

## Current status

This is an initial local implementation. It has not yet been verified in a live Studio session. The relay/cloud gateway and end-to-end tests are still pending.
