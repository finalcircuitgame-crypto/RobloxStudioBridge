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
    420,
    560,
    340,
    360
)
local widget = plugin:CreateDockWidgetPluginGuiAsync("RobloxStudioBridge.Main", widgetInfo)
widget.Title = "RobloxStudioBridge"

local function make(className: string, props: {[string]: any}, parent: Instance): Instance
    local object = Instance.new(className)
    for key, value in pairs(props) do
        (object :: any)[key] = value
    end
    object.Parent = parent
    return object
end

local root = make("Frame", {
    Name = "Root",
    BackgroundColor3 = Color3.fromRGB(28, 30, 36),
    BorderSizePixel = 0,
    Size = UDim2.fromScale(1, 1)
}, widget) :: Frame

make("UIPadding", {
    PaddingTop = UDim.new(0, 12),
    PaddingBottom = UDim.new(0, 12),
    PaddingLeft = UDim.new(0, 12),
    PaddingRight = UDim.new(0, 12)
}, root)

local layout = make("UIListLayout", {
    Padding = UDim.new(0, 8),
    SortOrder = Enum.SortOrder.LayoutOrder
}, root) :: UIListLayout

local function label(text: string, height: number, color: Color3?): TextLabel
    return make("TextLabel", {
        BackgroundTransparency = 1,
        Size = UDim2.new(1, 0, 0, height),
        Font = Enum.Font.Gotham,
        Text = text,
        TextColor3 = color or Color3.fromRGB(235, 238, 245),
        TextSize = 13,
        TextXAlignment = Enum.TextXAlignment.Left,
        TextWrapped = true
    }, root) :: TextLabel
end

label("Independent MCP bridge for Roblox Studio", 24, Color3.fromRGB(130, 190, 255))

local tokenBox = make("TextBox", {
    ClearTextOnFocus = false,
    PlaceholderText = "Paste the local agent token (32+ characters)",
    Text = tostring(plugin:GetSetting("RSB_TOKEN") or ""),
    Size = UDim2.new(1, 0, 0, 34),
    BackgroundColor3 = Color3.fromRGB(42, 45, 54),
    TextColor3 = Color3.fromRGB(245, 245, 245),
    PlaceholderColor3 = Color3.fromRGB(160, 165, 175),
    Font = Enum.Font.Code,
    TextSize = 12
}, root) :: TextBox

local statusLabel = label("Status: token required", 32, Color3.fromRGB(255, 205, 115))
local function setStatus(message: string, good: boolean?)
    statusLabel.Text = "Status: " .. message
    statusLabel.TextColor3 = good and Color3.fromRGB(130, 220, 160) or Color3.fromRGB(255, 205, 115)
end

local saveButton = make("TextButton", {
    Text = "Save token and connect",
    Size = UDim2.new(1, 0, 0, 34),
    BackgroundColor3 = Color3.fromRGB(55, 105, 170),
    TextColor3 = Color3.new(1, 1, 1),
    Font = Enum.Font.GothamSemibold,
    TextSize = 13
}, root) :: TextButton

local infoLabel = label(
    "Local mode only. Enable Game Settings > Security > Allow HTTP Requests. The token is stored in this Studio plugin's local settings; do not share it.",
    54,
    Color3.fromRGB(175, 180, 192)
)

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

LogService.MessageOut:Connect(function(message: string, messageType: Enum.MessageType)
    table.insert(logs, os.date("%H:%M:%S") .. " [" .. tostring(messageType) .. "] " .. message)
    while #logs > MAX_LOG_LINES do
        table.remove(logs, 1)
    end
end)

local function sendHello()
    return request("POST", "/v1/plugin/hello", {
        studioId = studioId,
        placeId = game.PlaceId,
        placeName = game.Name,
        jobId = game.JobId
    })
end

saveButton.MouseButton1Click:Connect(function()
    token = tokenBox.Text
    if #token < 32 then
        setStatus("token must be at least 32 characters")
        return
    end
    plugin:SetSetting("RSB_TOKEN", token)
    local ok, result = sendHello()
    if ok then
        connected = true
        lastHelloAt = os.clock()
        setStatus("connected to local agent", true)
    else
        connected = false
        setStatus(tostring(result) .. " (check agent + HTTP Requests)")
    end
end)

toggleButton.Click:Connect(function()
    widget.Enabled = not widget.Enabled
end)

widget:GetPropertyChangedSignal("Enabled"):Connect(function()
    toggleButton:SetActive(widget.Enabled)
end)

task.spawn(function()
    while true do
        task.wait(POLL_INTERVAL)
        -- Keep transport alive independently of the dock widget's visibility.
        if #token >= 32 then
            if not connected then
                local ok = sendHello()
                connected = ok
                if ok then lastHelloAt = os.clock() end
                if not ok then
                    setStatus("cannot reach local agent; check it is running and HTTP Requests are enabled")
                else
                    setStatus("connected to local agent", true)
                end
            elseif os.clock() - lastHelloAt >= HEARTBEAT_INTERVAL then
                local ok, heartbeatError = sendHello()
                connected = ok
                lastHelloAt = os.clock()
                if not ok then setStatus(tostring(heartbeatError)) end
            end
            if connected then
                local ok, job = request("GET", "/v1/plugin/next?studioId=" .. HttpService:UrlEncode(studioId))
                if not ok then
                    connected = false
                    setStatus(tostring(job))
                elseif type(job) == "table" and type(job.id) == "string" then
                    local success, result = pcall(handle, job)
                    local payload
                    if success then
                        payload = { id = job.id, ok = true, result = result }
                    else
                        payload = { id = job.id, ok = false, error = tostring(result) }
                    end
                    local posted, postError = request("POST", "/v1/plugin/result", payload)
                    if not posted then
                        connected = false
                        setStatus("could not return result: " .. tostring(postError))
                    end
                end
            end
        end
    end
end)

if #token >= 32 then
    setStatus("token saved; connecting in background")
end
