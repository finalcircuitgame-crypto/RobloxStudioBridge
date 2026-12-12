--!strict
-- RobloxStudioBridge - independent Studio plugin
-- Local development transport. Requires Studio HTTP Requests enabled.
-- Do not expose the local agent port to the public internet.

local HttpService = game:GetService("HttpService")
local LogService = game:GetService("LogService")
local RunService = game:GetService("RunService")
local StudioTestService = game:GetService("StudioTestService")

local BASE_URL = "http://127.0.0.1:32145"
local POLL_INTERVAL = 0.6
local MAX_LOG_LINES = 200
local MAX_TREE_DEPTH = 8
local MAX_SCRIPT_BYTES = 200000
local HEARTBEAT_INTERVAL = 4

local toolbar = plugin:CreateToolbar("RobloxStudioBridge")
local toggleButton = toolbar:CreateButton(
    "RobloxStudioBridge",
    "Open the independent RobloxStudioBridge panel",
    "rbxassetid://4458901886"
)
toggleButton.ClickableWhenViewportHidden = true

local widgetInfo = DockWidgetPluginGuiInfo.new(
    Enum.InitialDockState.Right,
    false,
    false,
    460,
    700,
    380,
    520
)
local widget = plugin:CreateDockWidgetPluginGuiAsync("RobloxStudioBridge.Main", widgetInfo)
widget.Title = "RobloxStudioBridge"

local rootLayoutOrder = 0

local function make(className: string, props: {[string]: any}, parent: Instance): Instance
    local object = Instance.new(className)
    for key, value in pairs(props) do
        (object :: any)[key] = value
    end
    if parent.Name == "Root" and object:IsA("GuiObject") then
        rootLayoutOrder += 1
        (object :: GuiObject).LayoutOrder = rootLayoutOrder
    end
    object.Parent = parent
    return object
end

local root = make("Frame", {
    Name = "Root",
    BackgroundColor3 = Color3.fromRGB(17, 19, 26),
    BorderSizePixel = 0,
    Size = UDim2.fromScale(1, 1)
}, widget) :: Frame

make("UIPadding", {
    PaddingTop = UDim.new(0, 14),
    PaddingBottom = UDim.new(0, 14),
    PaddingLeft = UDim.new(0, 14),
    PaddingRight = UDim.new(0, 14)
}, root)

make("UIListLayout", {
    Padding = UDim.new(0, 10),
    SortOrder = Enum.SortOrder.LayoutOrder
}, root)

local function round(parent: Instance, radius: number?)
    make("UICorner", { CornerRadius = UDim.new(0, radius or 10) }, parent)
end

local function outline(parent: Instance, color: Color3?, transparency: number?)
    make("UIStroke", {
        Color = color or Color3.fromRGB(52, 59, 73),
        Transparency = transparency or 0.2,
        Thickness = 1
    }, parent)
end

local function card(name: string, height: number): Frame
    local frame = make("Frame", {
        Name = name,
        BackgroundColor3 = Color3.fromRGB(25, 29, 39),
        BorderSizePixel = 0,
        Size = UDim2.new(1, 0, 0, height)
    }, root) :: Frame
    round(frame, 12)
    outline(frame)
    return frame
end

local header = make("Frame", {
    Name = "Header",
    BackgroundTransparency = 1,
    Size = UDim2.new(1, 0, 0, 54)
}, root) :: Frame

make("TextLabel", {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(2, 0),
    Size = UDim2.new(1, -4, 0, 27),
    Font = Enum.Font.GothamBold,
    Text = "STUDIO BRIDGE",
    TextColor3 = Color3.fromRGB(238, 243, 255),
    TextSize = 19,
    TextXAlignment = Enum.TextXAlignment.Left
}, header)

make("TextLabel", {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(3, 29),
    Size = UDim2.new(1, -6, 0, 18),
    Font = Enum.Font.Gotham,
    Text = "LOCAL CONTROL PLANE  /  MCP TRANSPORT",
    TextColor3 = Color3.fromRGB(126, 143, 170),
    TextSize = 9,
    TextXAlignment = Enum.TextXAlignment.Left
}, header)

local statusCard = card("ConnectionStatus", 72)
local statusDot = make("Frame", {
    Name = "StatusIndicator",
    BackgroundColor3 = Color3.fromRGB(226, 166, 79),
    BorderSizePixel = 0,
    Position = UDim2.fromOffset(14, 17),
    Size = UDim2.fromOffset(10, 10)
}, statusCard) :: Frame
round(statusDot, 5)

local statusLabel = make("TextLabel", {
    Name = "StatusText",
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(34, 10),
    Size = UDim2.new(1, -46, 0, 22),
    Font = Enum.Font.GothamSemibold,
    Text = "Agent not connected",
    TextColor3 = Color3.fromRGB(235, 194, 125),
    TextSize = 13,
    TextXAlignment = Enum.TextXAlignment.Left
}, statusCard) :: TextLabel

local statusDetail = make("TextLabel", {
    Name = "StatusDetail",
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(34, 34),
    Size = UDim2.new(1, -46, 0, 24),
    Font = Enum.Font.Gotham,
    Text = "Waiting for a local agent heartbeat.",
    TextColor3 = Color3.fromRGB(139, 151, 173),
    TextSize = 10,
    TextWrapped = true,
    TextXAlignment = Enum.TextXAlignment.Left,
    TextYAlignment = Enum.TextYAlignment.Top
}, statusCard) :: TextLabel

local function setStatus(message: string, good: boolean?, detail: string?)
    statusLabel.Text = message
    statusLabel.TextColor3 = good and Color3.fromRGB(123, 224, 171) or Color3.fromRGB(235, 194, 125)
    statusDot.BackgroundColor3 = good and Color3.fromRGB(72, 211, 145) or Color3.fromRGB(226, 166, 79)
    statusDetail.Text = detail or (good and "Local agent is responding." or "Check the local agent and HTTP Requests permission.")
end

local tokenHeader = make("TextLabel", {
    BackgroundTransparency = 1,
    Size = UDim2.new(1, 0, 0, 18),
    Font = Enum.Font.GothamSemibold,
    Text = "DEVICE AUTHENTICATION",
    TextColor3 = Color3.fromRGB(159, 177, 207),
    TextSize = 10,
    TextXAlignment = Enum.TextXAlignment.Left
}, root)

local tokenBox = make("TextBox", {
    Name = "AgentToken",
    ClearTextOnFocus = false,
    PlaceholderText = "Local agent token · 32+ characters",
    Text = tostring(plugin:GetSetting("RSB_TOKEN") or ""),
    Size = UDim2.new(1, 0, 0, 40),
    BackgroundColor3 = Color3.fromRGB(29, 34, 45),
    TextColor3 = Color3.fromRGB(239, 243, 250),
    PlaceholderColor3 = Color3.fromRGB(113, 126, 148),
    Font = Enum.Font.Code,
    TextSize = 12
}, root) :: TextBox
round(tokenBox, 9)
outline(tokenBox, Color3.fromRGB(65, 78, 101), 0.35)

local saveButton = make("TextButton", {
    Name = "ConnectButton",
    Text = "SAVE TOKEN  ·  CONNECT",
    Size = UDim2.new(1, 0, 0, 38),
    BackgroundColor3 = Color3.fromRGB(69, 111, 204),
    TextColor3 = Color3.new(1, 1, 1),
    Font = Enum.Font.GothamBold,
    TextSize = 11,
    AutoButtonColor = true
}, root) :: TextButton
round(saveButton, 9)

local infoLabel = make("TextLabel", {
    BackgroundTransparency = 1,
    Size = UDim2.new(1, 0, 0, 34),
    Font = Enum.Font.Gotham,
    Text = "HTTP Requests must be enabled. Your token stays in this Studio plugin's local settings. Never expose the agent port publicly.",
    TextColor3 = Color3.fromRGB(123, 137, 160),
    TextSize = 10,
    TextWrapped = true,
    TextXAlignment = Enum.TextXAlignment.Left
}, root) :: TextLabel

local sessionCard = card("StudioSession", 64)
make("TextLabel", {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(13, 9),
    Size = UDim2.new(1, -26, 0, 16),
    Font = Enum.Font.GothamSemibold,
    Text = "ACTIVE STUDIO SESSION",
    TextColor3 = Color3.fromRGB(159, 177, 207),
    TextSize = 9,
    TextXAlignment = Enum.TextXAlignment.Left
}, sessionCard)

local sessionLabel = make("TextLabel", {
    Name = "SessionDetails",
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(13, 29),
    Size = UDim2.new(1, -26, 0, 25),
    Font = Enum.Font.Code,
    Text = "Waiting for session registration…",
    TextColor3 = Color3.fromRGB(207, 216, 231),
    TextSize = 10,
    TextWrapped = true,
    TextXAlignment = Enum.TextXAlignment.Left
}, sessionCard) :: TextLabel

local diagnosticsCard = card("Diagnostics", 154)
make("TextLabel", {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(13, 8),
    Size = UDim2.new(1, -26, 0, 18),
    Font = Enum.Font.GothamSemibold,
    Text = "LIVE DIAGNOSTICS",
    TextColor3 = Color3.fromRGB(159, 177, 207),
    TextSize = 9,
    TextXAlignment = Enum.TextXAlignment.Left
}, diagnosticsCard)

local diagnosticsScroll = make("ScrollingFrame", {
    Name = "DiagnosticLog",
    BackgroundColor3 = Color3.fromRGB(17, 20, 28),
    BorderSizePixel = 0,
    Position = UDim2.fromOffset(10, 31),
    Size = UDim2.new(1, -20, 1, -41),
    CanvasSize = UDim2.fromOffset(0, 0),
    ScrollBarThickness = 4,
    ScrollBarImageColor3 = Color3.fromRGB(83, 103, 139)
}, diagnosticsCard) :: ScrollingFrame
round(diagnosticsScroll, 7)

local diagnosticsText = make("TextLabel", {
    Name = "LogText",
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(8, 6),
    Size = UDim2.new(1, -16, 0, 20),
    Font = Enum.Font.Code,
    Text = "No diagnostic events yet.",
    TextColor3 = Color3.fromRGB(146, 164, 191),
    TextSize = 10,
    TextWrapped = true,
    TextXAlignment = Enum.TextXAlignment.Left,
    TextYAlignment = Enum.TextYAlignment.Top
}, diagnosticsScroll) :: TextLabel

local function refreshDiagnostics(lines: {string})
    diagnosticsText.Text = #lines > 0 and table.concat(lines, "\n") or "No diagnostic events yet."
    local height = math.max(20, #lines * 16)
    diagnosticsText.Size = UDim2.new(1, -16, 0, height)
    diagnosticsScroll.CanvasSize = UDim2.fromOffset(0, height + 12)
    diagnosticsScroll.CanvasPosition = Vector2.new(0, math.max(0, height - diagnosticsScroll.AbsoluteWindowSize.Y))
end

local connected = false

local token = tostring(plugin:GetSetting("RSB_TOKEN") or "")
-- A runtime GUID distinguishes Studio windows even when they open the same place.
local studioId = HttpService:GenerateGUID(false)
local lastHelloAt = 0
local logs: {string} = {}

local function request(method: string, path: string, body: any?): (boolean, any)
    local ok, response = pcall(function()
        -- Roblox rejects request options that include a Body on GET requests.
        -- Only attach JSON headers and a body when the caller supplied a payload.
        local options: {[string]: any} = {
            Url = BASE_URL .. path,
            Method = method,
            Headers = {
                ["Authorization"] = "Bearer " .. token
            }
        }
        if body ~= nil then
            options.Headers["Content-Type"] = "application/json"
            options.Body = HttpService:JSONEncode(body)
        end
        return HttpService:RequestAsync(options)
    end)
    if not ok then
        return false, tostring(response)
    end
    if not response.Success then
        return false, "HTTP " .. tostring(response.StatusCode) .. ": " .. tostring(response.Body)
    end
    if response.StatusCode == 204 or response.Body == "" then
        return true, nil
    end
    local decodedOk, decoded = pcall(function()
        return HttpService:JSONDecode(response.Body)
    end)
    if not decodedOk then
        return false, "Agent returned invalid JSON"
    end
    return true, decoded
end

local function findPath(path: string): Instance?
    if path == "game" or path == "" then
        return game
    end
    local current: Instance = game
    for segment in string.gmatch(path, "[^%.]+") do
        if segment == "game" then
            continue
        end
        if segment == ".." or segment == "" then
            return nil
        end
        if current == game then
            local serviceOk, service = pcall(function()
                return game:GetService(segment)
            end)
            if serviceOk then
                current = service
                continue
            end
        end
        local nextObject = current:FindFirstChild(segment)
        if not nextObject then
            return nil
        end
        current = nextObject
    end
    return current
end

local function fullPath(instance: Instance): string
    local parts = {}
    local current: Instance? = instance
    while current and current ~= game do
        table.insert(parts, 1, current.Name)
        current = current.Parent
    end
    return "game" .. (#parts > 0 and "." .. table.concat(parts, ".") or "")
end

local function explorerTree(instance: Instance, depth: number, maxDepth: number): any
    local node = {
        name = instance.Name,
        className = instance.ClassName,
        path = fullPath(instance),
        children = {}
    }
    if depth < maxDepth then
        for _, child in ipairs(instance:GetChildren()) do
            table.insert(node.children, explorerTree(child, depth + 1, maxDepth))
        end
    end
    return node
end

local function handle(requestData: any): any
    if type(requestData) ~= "table" or type(requestData.id) ~= "string" then
        error("Malformed request")
    end
    if requestData.protocolVersion ~= 1 then
        error("Unsupported protocol version")
    end
    local args = type(requestData.args) == "table" and requestData.args or {}
    local tool = requestData.tool

    if tool == "get_studio_state" then
        return {
            studioId = studioId,
            placeId = game.PlaceId,
            placeName = game.Name,
            jobId = game.JobId,
            isStudio = RunService:IsStudio(),
            connectedAt = os.time()
        }
    elseif tool == "get_explorer_tree" then
        local path = args.path or "game"
        local maxDepth = math.clamp(tonumber(args.maxDepth) or 4, 1, MAX_TREE_DEPTH)
        if type(path) ~= "string" or #path > 512 then
            error("Invalid Explorer path")
        end
        local target = findPath(path)
        if not target then
            error("Explorer path not found: " .. path)
        end
        return explorerTree(target, 0, maxDepth)
    elseif tool == "script_read" then
        if type(args.path) ~= "string" or #args.path > 512 then
            error("Invalid script path")
        end
        local target = findPath(args.path)
        if not target then
            error("Script not found: " .. args.path)
        end
        if not (target:IsA("Script") or target:IsA("LocalScript") or target:IsA("ModuleScript")) then
            error("Target is not a Script, LocalScript, or ModuleScript")
        end
        local source = target.Source
        if #source > MAX_SCRIPT_BYTES then
            error("Script source exceeds the 200 KB bridge limit")
        end
        return { path = fullPath(target), className = target.ClassName, source = source }
    elseif tool == "script_edit" then
        if args.confirm ~= true then
            error("script_edit requires confirm=true")
        end
        if type(args.path) ~= "string" or #args.path > 512 or type(args.source) ~= "string" or #args.source > MAX_SCRIPT_BYTES then
            error("Invalid path or source size")
        end
        local target = findPath(args.path)
        if not target then
            error("Script not found: " .. args.path)
        end
        if not (target:IsA("Script") or target:IsA("LocalScript") or target:IsA("ModuleScript")) then
            error("Target is not a script")
        end
        target.Source = args.source
        return { path = fullPath(target), bytes = #args.source, updated = true }
    elseif tool == "script_create" then
        if args.confirm ~= true then
            error("script_create requires confirm=true")
        end
        if type(args.parentPath) ~= "string" or #args.parentPath > 512 then
            error("Invalid parent path")
        end
        if type(args.name) ~= "string" or #args.name < 1 or #args.name > 100 or string.find(args.name, "[/\\%.]") then
            error("Invalid script name")
        end
        if type(args.source) ~= "string" or #args.source > MAX_SCRIPT_BYTES then
            error("Invalid script source size")
        end
        local classes = { Script = true, LocalScript = true, ModuleScript = true }
        if not classes[args.className] then
            error("Unsupported script class")
        end
        local parent = findPath(args.parentPath)
        if not parent then
            error("Parent not found: " .. args.parentPath)
        end
        if parent:FindFirstChild(args.name) then
            error("An object with that name already exists under the parent")
        end
        local scriptObject = Instance.new(args.className)
        scriptObject.Name = args.name
        scriptObject.Source = args.source
        scriptObject.Parent = parent
        return { path = fullPath(scriptObject), className = scriptObject.ClassName, created = true }
    elseif tool == "execute_luau" then
        if args.confirm ~= true then
            error("execute_luau requires confirm=true because code can modify the open place")
        end
        if type(args.code) ~= "string" or #args.code < 1 or #args.code > 50000 then
            error("Code must be a non-empty string no larger than 50 KB")
        end
        if type(loadstring) ~= "function" then
            error("Luau execution is unavailable in this Studio plugin environment (loadstring is not exposed).")
        end
        local compileOk, command, compileError = pcall(loadstring, args.code, "StudioLinkCommand")
        if not compileOk or type(command) ~= "function" then
            error("Luau compile failed: " .. tostring(compileError or command))
        end
        local runOk, result = pcall(command)
        if not runOk then
            error("Luau runtime error: " .. tostring(result))
        end
        local resultType = typeof(result)
        local resultText
        if result == nil then
            resultText = "nil"
        elseif resultType == "string" or resultType == "number" or resultType == "boolean" then
            resultText = tostring(result)
        else
            local encodeOk, encoded = pcall(function()
                return HttpService:JSONEncode(result)
            end)
            resultText = encodeOk and encoded or tostring(result)
        end
        return { executed = true, resultType = resultType, result = resultText }
    elseif tool == "output_get" then
        local limit = math.clamp(math.floor(tonumber(args.limit) or 50), 1, MAX_LOG_LINES)
        local output = {}
        for index = math.max(1, #logs - limit + 1), #logs do
            table.insert(output, logs[index])
        end
        return { messages = output, note = "Only messages emitted after this plugin loaded are captured." }
    elseif tool == "play_test" then
        if args.confirm ~= true then
            error("play_test requires confirm=true")
        end
        if not StudioTestService.EditModeActive then
            error("A Studio test session is already active")
        end
        local mode = args.testMode or "Play"
        if mode ~= "Play" and mode ~= "Run" then
            error("testMode must be Play or Run")
        end
        -- Pass a non-nil, serializable payload. Some Studio builds reject nil
        -- here with "Argument 1 missing or nil", despite the API documenting
        -- nil as an optional value.
        local testArgs = {
            bridge = "RobloxStudioBridge",
            requestId = requestData.id
        }

        -- These methods yield until the test session ends, so run them outside
        -- the request loop and report the launch immediately.
        task.spawn(function()
            local ok, err = pcall(function()
                if mode == "Run" then
                    StudioTestService:ExecuteRunModeAsync(testArgs)
                else
                    StudioTestService:ExecutePlayModeAsync(testArgs)
                end
            end)
            if not ok then
                warn("[RobloxStudioBridge] Could not start Studio test: " .. tostring(err))
            end
        end)
        return { started = true, mode = mode }
    end

    error("Unknown tool: " .. tostring(tool))
end

local function addDiagnostic(message: string)
    table.insert(logs, os.date("%H:%M:%S") .. "  " .. message)
    while #logs > MAX_LOG_LINES do
        table.remove(logs, 1)
    end
    local visible = {}
    for index = math.max(1, #logs - 7), #logs do
        table.insert(visible, logs[index])
    end
    refreshDiagnostics(visible)
end

LogService.MessageOut:Connect(function(message: string, messageType: Enum.MessageType)
    local prefix = messageType == Enum.MessageType.MessageError and "ERROR"
        or messageType == Enum.MessageType.MessageWarning and "WARN"
        or "OUTPUT"
    addDiagnostic(prefix .. "  " .. message)
end)

local function sendHello()
    return request("POST", "/v1/plugin/hello", {
        studioId = studioId,
        placeId = game.PlaceId,
        placeName = game.Name,
        jobId = game.JobId
    })
end

local function updateSessionDetails(health: any)
    local count = tonumber(health and health.studioSessions) or 0
    if count > 0 then
        sessionLabel.Text = string.format("%s  ·  Place %d  ·  %d session(s)  ·  %s", game.Name, game.PlaceId, count, string.sub(studioId, 1, 8))
        setStatus("STUDIO SESSION ONLINE", true, "Agent heartbeat and Studio registration are both healthy.")
    else
        sessionLabel.Text = "Session not registered with the local agent."
        setStatus("AGENT ONLINE  ·  WAITING FOR STUDIO", false, "The local agent responds, but it has not seen this Studio plugin heartbeat.")
    end
end

local function checkAgentHealth()
    local ok, health = request("GET", "/health")
    if ok and type(health) == "table" then
        updateSessionDetails(health)
        return true
    end
    return false
end

saveButton.MouseButton1Click:Connect(function()
    token = tokenBox.Text
    if #token < 32 then
        setStatus("TOKEN TOO SHORT", false, "The local agent token must contain at least 32 characters.")
        addDiagnostic("Authentication token rejected: fewer than 32 characters.")
        return
    end

    plugin:SetSetting("RSB_TOKEN", token)
    connected = false
    local ok, result = sendHello()
    if ok then
        connected = true
        lastHelloAt = os.clock()
        addDiagnostic("Connected to local agent; Studio session registered.")
        checkAgentHealth()
    else
        setStatus("CONNECTION FAILED", false, tostring(result))
        addDiagnostic("Connect failed: " .. tostring(result))
    end
end)

toggleButton.Click:Connect(function()
    widget.Enabled = not widget.Enabled
end)

widget:GetPropertyChangedSignal("Enabled"):Connect(function()
    toggleButton:SetActive(widget.Enabled)
end)

-- Heartbeats run independently from command polling. A slow tool request can
-- no longer starve the session lease and make this Studio window disappear.
task.spawn(function()
    while true do
        if #token >= 32 then
            local wasConnected = connected
            local ok, result = sendHello()
            connected = ok
            if ok then
                lastHelloAt = os.clock()
                if not wasConnected then
                    addDiagnostic("Local agent heartbeat restored.")
                end
            else
                setStatus("LOCAL AGENT UNREACHABLE", false, tostring(result))
                addDiagnostic("Heartbeat failed: " .. tostring(result))
            end
        end
        task.wait(HEARTBEAT_INTERVAL)
    end
end)

-- Polling is its own worker and remains active when the dock widget is hidden.
-- The session ID is always sent so multiple Studio windows cannot steal jobs.
task.spawn(function()
    while true do
        task.wait(POLL_INTERVAL)
        if #token >= 32 and connected then
            local ok, job = request("GET", "/v1/plugin/next?studioId=" .. HttpService:UrlEncode(studioId))
            if not ok then
                connected = false
                setStatus("POLL FAILED", false, tostring(job))
                addDiagnostic("Command poll failed: " .. tostring(job))
            elseif type(job) == "table" and type(job.id) == "string" then
                addDiagnostic("Received MCP command: " .. tostring(job.tool))
                local success, result = pcall(handle, job)
                local payload
                if success then
                    payload = { id = job.id, ok = true, result = result }
                else
                    payload = { id = job.id, ok = false, error = tostring(result) }
                    addDiagnostic("Command failed: " .. tostring(result))
                end
                local posted, postError = request("POST", "/v1/plugin/result", payload)
                if not posted then
                    connected = false
                    setStatus("RESULT DELIVERY FAILED", false, tostring(postError))
                    addDiagnostic("Could not return command result: " .. tostring(postError))
                else
                    addDiagnostic("Command completed: " .. tostring(job.tool))
                end
            end
        end
    end
end)

-- Health polling distinguishes "agent reachable" from "Studio session live".
task.spawn(function()
    while true do
        task.wait(3)
        if #token >= 32 and connected then
            if not checkAgentHealth() then
                setStatus("AGENT HEALTH CHECK FAILED", false, "The local agent did not return a valid health response.")
            end
        end
    end
end)

if #token >= 32 then
    setStatus("TOKEN SAVED  ·  CONNECTING", false, "Background heartbeat and command polling are starting.")
    addDiagnostic("Saved device token found; reconnecting automatically.")
end
