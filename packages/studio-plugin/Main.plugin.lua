--!strict
-- RobloxStudioBridge - independent Studio plugin
-- Local development transport. Requires Studio HTTP Requests enabled.
-- Do not expose the local agent port to the public internet.

local HttpService = game:GetService("HttpService")
local LogService = game:GetService("LogService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local StudioTestService = game:GetService("StudioTestService")
local Selection = game:GetService("Selection")
local Stats = game:GetService("Stats")
local Workspace = game:GetService("Workspace")
local MarketplaceService = game:GetService("MarketplaceService")
local TweenService = game:GetService("TweenService")

local BASE_URL = "http://localhost:32145"
local POLL_INTERVAL = 0.6
local MAX_LOG_LINES = 200
local MAX_TREE_DEPTH = 8
local MAX_SCRIPT_BYTES = 200000
local HEARTBEAT_INTERVAL = 4
-- Replaced by the Windows installer in the user's local plugin copy.
local BOOTSTRAP_SECRET = "__RSB_BOOTSTRAP_SECRET__"

-- game.Name is often the generic place name ("Place1"), while Studio's
-- title bar shows the published place asset name. Resolve that display name
-- from Roblox and keep game.Name only as a safe offline/unsaved fallback.
local cachedPlaceDisplayNames: {[number]: string} = {}
local function getPlaceDisplayName(): string
    local cached = cachedPlaceDisplayNames[game.PlaceId]
    if cached and cached ~= "" then
        return cached
    end

    local fallback = game.Name
    if game.PlaceId <= 0 then
        return fallback
    end

    local ok, info = pcall(function()
        return MarketplaceService:GetProductInfo(game.PlaceId)
    end)
    if ok and type(info) == "table" and type(info.Name) == "string" and info.Name ~= "" then
        cachedPlaceDisplayNames[game.PlaceId] = info.Name
        return info.Name
    end

    return fallback
end

local function loadInitialToken(): string
    local saved = tostring(plugin:GetSetting("RSB_TOKEN") or "")
    if #saved >= 32 then
        return saved
    end
    if #BOOTSTRAP_SECRET < 32 then
        return ""
    end
    local ok, response = pcall(function()
        return HttpService:GetAsync(BASE_URL .. "/plugin/bootstrap?secret=" .. HttpService:UrlEncode(BOOTSTRAP_SECRET))
    end)
    if not ok then
        return ""
    end
    local decodedOk, payload = pcall(function()
        return HttpService:JSONDecode(response)
    end)
    if decodedOk and type(payload) == "table" and type(payload.token) == "string" and #payload.token >= 32 then
        plugin:SetSetting("RSB_TOKEN", payload.token)
        return payload.token
    end
    return ""
end

local initialToken = loadInitialToken()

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
    760,
    340,
    480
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

local root = make("ScrollingFrame", {
    Name = "Root",
    BackgroundColor3 = Color3.fromRGB(246, 248, 247),
    BorderSizePixel = 0,
    Size = UDim2.fromScale(1, 1),
    CanvasSize = UDim2.fromOffset(0, 0),
    AutomaticCanvasSize = Enum.AutomaticSize.Y,
    ScrollingDirection = Enum.ScrollingDirection.Y,
    ScrollBarThickness = 5,
    ScrollBarImageColor3 = Color3.fromRGB(166, 184, 174),
    ScrollBarImageTransparency = 0.15
}, widget) :: ScrollingFrame

make("UIPadding", {
    PaddingTop = UDim.new(0, 18),
    PaddingBottom = UDim.new(0, 18),
    PaddingLeft = UDim.new(0, 16),
    PaddingRight = UDim.new(0, 16)
}, root)

local rootList = make("UIListLayout", {
    Padding = UDim.new(0, 11),
    SortOrder = Enum.SortOrder.LayoutOrder
}, root) :: UIListLayout
rootList:GetPropertyChangedSignal("AbsoluteContentSize"):Connect(function()
    root.CanvasSize = UDim2.fromOffset(0, rootList.AbsoluteContentSize.Y + 30)
end)

local function round(parent: Instance, radius: number?)
    make("UICorner", { CornerRadius = UDim.new(0, radius or 10) }, parent)
end

local function outline(parent: Instance, color: Color3?, transparency: number?)
    make("UIStroke", {
        Color = color or Color3.fromRGB(225, 232, 227),
        Transparency = transparency or 0.2,
        Thickness = 1
    }, parent)
end

local function card(name: string, height: number): Frame
    local frame = make("Frame", {
        Name = name,
        BackgroundColor3 = Color3.fromRGB(255, 255, 255),
        BorderSizePixel = 0,
        Size = UDim2.new(1, 0, 0, height)
    }, root) :: Frame
    round(frame, 12)
    outline(frame, Color3.fromRGB(225, 232, 227), 0)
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
    Size = UDim2.new(1, -54, 0, 27),
    Font = Enum.Font.GothamBold,
    Text = "Roblox Studio Bridge",
    TextColor3 = Color3.fromRGB(31, 48, 39),
    TextSize = 21,
    TextXAlignment = Enum.TextXAlignment.Left
}, header)

make("TextLabel", {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(3, 29),
    Size = UDim2.new(1, -54, 0, 18),
    Font = Enum.Font.Gotham,
    Text = "YOUR STUDIO WORKSPACE  ·  LIVE CONNECTION",
    TextColor3 = Color3.fromRGB(119, 135, 125),
    TextSize = 9,
    TextXAlignment = Enum.TextXAlignment.Left
}, header)

local statusCard = card("ConnectionStatus", 72)
local statusDot = make("Frame", {
    Name = "StatusIndicator",
    BackgroundColor3 = Color3.fromRGB(201, 145, 61),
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
    TextColor3 = Color3.fromRGB(151, 103, 42),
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
    TextColor3 = Color3.fromRGB(111, 127, 117),
    TextSize = 10,
    TextWrapped = true,
    TextXAlignment = Enum.TextXAlignment.Left,
    TextYAlignment = Enum.TextYAlignment.Top
}, statusCard) :: TextLabel

local function setStatus(message: string, good: boolean?, detail: string?)
    statusLabel.Text = message
    statusLabel.TextColor3 = good and Color3.fromRGB(48, 139, 96) or Color3.fromRGB(151, 103, 42)
    statusDot.BackgroundColor3 = good and Color3.fromRGB(48, 160, 105) or Color3.fromRGB(201, 145, 61)
    statusDetail.Text = detail or (good and "Local agent is responding." or "Check the local agent and HTTP Requests permission.")
end

local tokenHeader = make("TextLabel", {
    BackgroundTransparency = 1,
    Size = UDim2.new(1, 0, 0, 18),
    Font = Enum.Font.GothamSemibold,
    Text = "DEVICE AUTHENTICATION",
    TextColor3 = Color3.fromRGB(104, 124, 111),
    TextSize = 10,
    TextXAlignment = Enum.TextXAlignment.Left
}, root)

local tokenBox = make("TextBox", {
    Name = "AgentToken",
    ClearTextOnFocus = false,
    PlaceholderText = "Local agent token · 32+ characters",
    Text = initialToken == "" and "" or "A local token was installed automatically.",
    Size = UDim2.new(1, 0, 0, 40),
    BackgroundColor3 = Color3.fromRGB(248, 250, 248),
    TextColor3 = Color3.fromRGB(39, 55, 44),
    PlaceholderColor3 = Color3.fromRGB(145, 160, 149),
    Font = Enum.Font.Code,
    TextSize = 12
}, root) :: TextBox
tokenBox.Visible = initialToken == ""
round(tokenBox, 9)
outline(tokenBox, Color3.fromRGB(213, 224, 216), 0.35)

local saveButton = make("TextButton", {
    Name = "ConnectButton",
    Text = initialToken ~= "" and "CONNECT" or "SAVE TOKEN  ·  CONNECT",
    Size = UDim2.new(1, 0, 0, 38),
    BackgroundColor3 = Color3.fromRGB(43, 126, 91),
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
    TextColor3 = Color3.fromRGB(112, 129, 117),
    TextSize = 10,
    TextWrapped = true,
    TextXAlignment = Enum.TextXAlignment.Left
}, root) :: TextLabel

local sessionCard = card("StudioSession", 104)
make("TextLabel", {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(13, 9),
    Size = UDim2.new(1, -26, 0, 16),
    Font = Enum.Font.GothamSemibold,
    Text = "ACTIVE STUDIO SESSION",
    TextColor3 = Color3.fromRGB(104, 124, 111),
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
    TextColor3 = Color3.fromRGB(54, 70, 59),
    TextSize = 10,
    TextWrapped = true,
    TextXAlignment = Enum.TextXAlignment.Left
}, sessionCard) :: TextLabel

local selectSessionButton = make("TextButton", {
    Name = "SelectThisStudio",
    Text = "USE THIS STUDIO WINDOW",
    Position = UDim2.fromOffset(13, 61),
    Size = UDim2.new(1, -26, 0, 30),
    BackgroundColor3 = Color3.fromRGB(235, 244, 238),
    TextColor3 = Color3.fromRGB(43, 105, 69),
    Font = Enum.Font.GothamBold,
    TextSize = 10,
    AutoButtonColor = false
}, sessionCard) :: TextButton
round(selectSessionButton, 8)
outline(selectSessionButton, Color3.fromRGB(215, 231, 219), 0.1)

local diagnosticsCard = card("Diagnostics", 154)
make("TextLabel", {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(13, 8),
    Size = UDim2.new(1, -26, 0, 18),
    Font = Enum.Font.GothamSemibold,
    Text = "LIVE DIAGNOSTICS",
    TextColor3 = Color3.fromRGB(104, 124, 111),
    TextSize = 9,
    TextXAlignment = Enum.TextXAlignment.Left
}, diagnosticsCard)

local diagnosticsScroll = make("ScrollingFrame", {
    Name = "DiagnosticLog",
    BackgroundColor3 = Color3.fromRGB(247, 249, 247),
    BorderSizePixel = 0,
    Position = UDim2.fromOffset(10, 31),
    Size = UDim2.new(1, -20, 1, -41),
    CanvasSize = UDim2.fromOffset(0, 0),
    ScrollBarThickness = 4,
    ScrollBarImageColor3 = Color3.fromRGB(174, 190, 178)
}, diagnosticsCard) :: ScrollingFrame
round(diagnosticsScroll, 7)

local diagnosticsText = make("TextLabel", {
    Name = "LogText",
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(8, 6),
    Size = UDim2.new(1, -16, 0, 20),
    Font = Enum.Font.Code,
    Text = "No diagnostic events yet.",
    TextColor3 = Color3.fromRGB(94, 112, 99),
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


-- Navigation shell: Overview, Diagnostics and Settings are separate pages.
-- The hamburger menu keeps the Studio dock compact while exposing the full toolset.
local function createPage(name: string): Frame
    local page = make("Frame", {
        Name = name,
        BackgroundTransparency = 1,
        Size = UDim2.new(1, 0, 0, 0),
        AutomaticSize = Enum.AutomaticSize.Y,
        Visible = false
    }, root) :: Frame
    make("UIListLayout", {
        Padding = UDim.new(0, 11),
        SortOrder = Enum.SortOrder.LayoutOrder
    }, page)
    return page
end

local overviewPage = createPage("OverviewPage")
local diagnosticsPage = createPage("DiagnosticsPage")
local settingsPage = createPage("SettingsPage")

header.Parent = overviewPage
statusCard.Parent = overviewPage
sessionCard.Parent = overviewPage
diagnosticsCard.Parent = diagnosticsPage
tokenHeader.Parent = settingsPage
tokenBox.Parent = settingsPage
saveButton.Parent = settingsPage
infoLabel.Parent = settingsPage

local function makeNavButton(parent: Instance, label: string, order: number): TextButton
    local button = make("TextButton", {
        Name = label:gsub("%s+", "") .. "MenuItem",
        LayoutOrder = order,
        Size = UDim2.new(1, -12, 0, 36),
        Position = UDim2.fromOffset(6, 0),
        BackgroundColor3 = Color3.fromRGB(247, 249, 247),
        BorderSizePixel = 0,
        Text = label,
        TextColor3 = Color3.fromRGB(48, 66, 54),
        Font = Enum.Font.GothamSemibold,
        TextSize = 11,
        TextXAlignment = Enum.TextXAlignment.Left,
        AutoButtonColor = false,
        ZIndex = 32
    }, parent) :: TextButton
    make("UIPadding", { PaddingLeft = UDim.new(0, 12) }, button)
    round(button, 9)
    button.MouseEnter:Connect(function()
        TweenService:Create(button, TweenInfo.new(0.14), { BackgroundColor3 = Color3.fromRGB(235, 243, 237) }):Play()
    end)
    button.MouseLeave:Connect(function()
        TweenService:Create(button, TweenInfo.new(0.18), { BackgroundColor3 = Color3.fromRGB(244, 248, 245) }):Play()
    end)
    return button
end

-- Fixed to the dock, so it remains visible on every page.
local menuButton = make("TextButton", {
    Name = "HamburgerMenu",
    AnchorPoint = Vector2.new(1, 0),
    Position = UDim2.new(1, -14, 0, 12),
    Size = UDim2.fromOffset(38, 38),
    BackgroundColor3 = Color3.fromRGB(250, 252, 250),
    BorderSizePixel = 0,
    Text = "",
    AutoButtonColor = false,
    ZIndex = 50
}, widget) :: TextButton
round(menuButton, 12)
outline(menuButton, Color3.fromRGB(218, 228, 220), 0)

-- Use real UI bars instead of a font glyph that can render as a square.
for index = 1, 3 do
    local bar = make("Frame", {
        Name = "Bar" .. tostring(index),
        AnchorPoint = Vector2.new(0.5, 0.5),
        Position = UDim2.new(0.5, 0, 0.5, (index - 2) * 6),
        Size = UDim2.fromOffset(16, 2),
        BackgroundColor3 = Color3.fromRGB(53, 91, 67),
        BorderSizePixel = 0,
        ZIndex = 52
    }, menuButton) :: Frame
    round(bar, 2)
end

menuButton.MouseEnter:Connect(function()
    TweenService:Create(menuButton, TweenInfo.new(0.14), { BackgroundColor3 = Color3.fromRGB(237, 245, 239) }):Play()
end)
menuButton.MouseLeave:Connect(function()
    TweenService:Create(menuButton, TweenInfo.new(0.18), { BackgroundColor3 = Color3.fromRGB(250, 252, 250) }):Play()
end)

local menuPanel = make("Frame", {
    Name = "NavigationDropdown",
    AnchorPoint = Vector2.new(1, 0),
    Position = UDim2.new(1, -14, 0, 58),
    Size = UDim2.fromOffset(184, 166),
    BackgroundColor3 = Color3.fromRGB(255, 255, 255),
    BorderSizePixel = 0,
    Visible = false,
    ZIndex = 48
}, widget) :: Frame
round(menuPanel, 14)
outline(menuPanel, Color3.fromRGB(215, 229, 219), 0)
make("UIListLayout", {
    Padding = UDim.new(0, 5),
    SortOrder = Enum.SortOrder.LayoutOrder
}, menuPanel)
make("UIPadding", {
    PaddingTop = UDim.new(0, 9),
    PaddingBottom = UDim.new(0, 9)
}, menuPanel)

local menuTitle = make("TextLabel", {
    LayoutOrder = 0,
    Size = UDim2.new(1, -18, 0, 20),
    Position = UDim2.fromOffset(9, 0),
    BackgroundTransparency = 1,
    Text = "WORKSPACE MENU",
    TextColor3 = Color3.fromRGB(126, 148, 133),
    Font = Enum.Font.GothamBold,
    TextSize = 9,
    TextXAlignment = Enum.TextXAlignment.Left,
    ZIndex = 32
}, menuPanel)

local overviewNav = makeNavButton(menuPanel, "Overview", 1)
local diagnosticsNav = makeNavButton(menuPanel, "Diagnostics", 2)
local settingsNav = makeNavButton(menuPanel, "Settings", 3)

local activePage: Frame? = nil
local function showPage(target: Frame)
    if activePage == target then
        menuPanel.Visible = false
        return
    end
    if activePage then
        activePage.Visible = false
    end
    activePage = target
    target.Visible = true
    target.Position = UDim2.fromOffset(0, 7)
    TweenService:Create(target, TweenInfo.new(0.2, Enum.EasingStyle.Quart, Enum.EasingDirection.Out), {
        Position = UDim2.fromOffset(0, 0)
    }):Play()
    menuPanel.Visible = false
end

menuButton.Activated:Connect(function()
    menuPanel.Visible = not menuPanel.Visible
end)
overviewNav.Activated:Connect(function() showPage(overviewPage) end)
diagnosticsNav.Activated:Connect(function() showPage(diagnosticsPage) end)
settingsNav.Activated:Connect(function() showPage(settingsPage) end)
showPage(overviewPage)

-- A subtle top sheen gives cards and controls the layered, polished finish.
for _, panel in ipairs({statusCard, sessionCard, diagnosticsCard}) do
    make("UIGradient", {
        Rotation = 90,
        Color = ColorSequence.new({
            ColorSequenceKeypoint.new(0, Color3.fromRGB(255, 255, 255)),
            ColorSequenceKeypoint.new(1, Color3.fromRGB(246, 250, 247))
        })
    }, panel)
end
-- Keep action colors solid and restrained for consistent Studio contrast.

local connected = false

local token = initialToken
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


local function serializeValue(value: any): any
    local valueType = typeof(value)
    if valueType == "nil" or valueType == "string" or valueType == "number" or valueType == "boolean" then
        return value
    elseif valueType == "EnumItem" then
        return { type = "EnumItem", enumType = tostring(value.EnumType), name = value.Name, value = value.Value }
    elseif valueType == "Vector2" then
        return { type = "Vector2", x = value.X, y = value.Y }
    elseif valueType == "Vector3" then
        return { type = "Vector3", x = value.X, y = value.Y, z = value.Z }
    elseif valueType == "Color3" then
        return { type = "Color3", r = value.R, g = value.G, b = value.B }
    elseif valueType == "UDim" then
        return { type = "UDim", scale = value.Scale, offset = value.Offset }
    elseif valueType == "UDim2" then
        return { type = "UDim2", xScale = value.X.Scale, xOffset = value.X.Offset, yScale = value.Y.Scale, yOffset = value.Y.Offset }
    elseif valueType == "CFrame" then
        return { type = "CFrame", components = { value:GetComponents() } }
    elseif valueType == "BrickColor" then
        return { type = "BrickColor", name = value.Name, number = value.Number }
    elseif valueType == "NumberRange" then
        return { type = "NumberRange", min = value.Min, max = value.Max }
    elseif valueType == "Rect" then
        return { type = "Rect", minX = value.Min.X, minY = value.Min.Y, maxX = value.Max.X, maxY = value.Max.Y }
    end
    return tostring(value)
end

local function runtimeTree(instance: Instance, depth: number, maxDepth: number, budget: {[string]: number}): any?
    if budget.remaining <= 0 then return nil end
    budget.remaining -= 1

    local node: {[string]: any} = {
        name = instance.Name,
        className = instance.ClassName,
        path = fullPath(instance),
        properties = {},
        attributes = {}
    }

    local function addProperty(name: string, getter: () -> any)
        local ok, value = pcall(getter)
        if ok then node.properties[name] = serializeValue(value) end
    end

    if instance:IsA("BasePart") then
        local part = instance :: BasePart
        addProperty("Position", function() return part.Position end)
        addProperty("CFrame", function() return part.CFrame end)
        addProperty("Size", function() return part.Size end)
        addProperty("Anchored", function() return part.Anchored end)
        addProperty("CanCollide", function() return part.CanCollide end)
        addProperty("Transparency", function() return part.Transparency end)
    elseif instance:IsA("Model") then
        local model = instance :: Model
        addProperty("Pivot", function() return model:GetPivot() end)
        addProperty("PrimaryPart", function() return model.PrimaryPart and fullPath(model.PrimaryPart) or nil end)
    elseif instance:IsA("Humanoid") then
        local humanoid = instance :: Humanoid
        addProperty("Health", function() return humanoid.Health end)
        addProperty("MaxHealth", function() return humanoid.MaxHealth end)
        addProperty("WalkSpeed", function() return humanoid.WalkSpeed end)
        addProperty("MoveDirection", function() return humanoid.MoveDirection end)
        addProperty("State", function() return humanoid:GetState() end)
    elseif instance:IsA("ValueBase") then
        addProperty("Value", function() return (instance :: any).Value end)
    elseif instance:IsA("BaseScript") then
        local baseScript = instance :: BaseScript
        addProperty("Enabled", function() return baseScript.Enabled end)
        addProperty("RunContext", function() return baseScript.RunContext end)
    end

    local attributesOk, attributes = pcall(function() return instance:GetAttributes() end)
    if attributesOk then
        for name, value in pairs(attributes) do
            node.attributes[name] = serializeValue(value)
        end
    end

    node.children = {}
    if depth < maxDepth then
        for _, child in ipairs(instance:GetChildren()) do
            if budget.remaining <= 0 then
                node.truncated = true
                break
            end
            local childNode = runtimeTree(child, depth + 1, maxDepth, budget)
            if childNode then table.insert(node.children, childNode) end
        end
    end
    return node
end

local function countDescendants(root: Instance, cap: number): number
    local count = 0
    for _, _ in ipairs(root:GetDescendants()) do
        count += 1
        if count >= cap then break end
    end
    return count
end

local function runtimeSnapshot(): any
    local editModeActive = StudioTestService.EditModeActive
    local playerRows = {}
    for _, player in ipairs(Players:GetPlayers()) do
        local character = player.Character
        local rootPart = character and (character:FindFirstChild("HumanoidRootPart") or character:FindFirstChildWhichIsA("BasePart"))
        local humanoidInstance = character and character:FindFirstChildOfClass("Humanoid")
        local position = nil
        if rootPart and rootPart:IsA("BasePart") then
            position = serializeValue((rootPart :: BasePart).Position)
        end
        local humanoidInfo = nil
        if humanoidInstance and humanoidInstance:IsA("Humanoid") then
            local humanoid = humanoidInstance :: Humanoid
            humanoidInfo = {
                health = humanoid.Health,
                maxHealth = humanoid.MaxHealth,
                walkSpeed = humanoid.WalkSpeed,
                state = humanoid:GetState().Name
            }
        end
        table.insert(playerRows, {
            name = player.Name,
            displayName = player.DisplayName,
            userId = player.UserId,
            team = player.Team and player.Team.Name or nil,
            characterPath = character and fullPath(character) or nil,
            position = position,
            humanoid = humanoidInfo
        })
    end

    local workspaceChildren = {}
    for _, child in ipairs(Workspace:GetChildren()) do
        table.insert(workspaceChildren, {
            name = child.Name,
            className = child.ClassName,
            path = fullPath(child),
            childCount = #child:GetChildren()
        })
    end

    local camera = Workspace.CurrentCamera
    local cameraInfo = nil
    if camera then
        cameraInfo = {
            cameraType = camera.CameraType.Name,
            fieldOfView = camera.FieldOfView,
            cframe = serializeValue(camera.CFrame),
            focus = serializeValue(camera.Focus),
            subject = camera.CameraSubject and {
                name = camera.CameraSubject.Name,
                className = camera.CameraSubject.ClassName,
                path = fullPath(camera.CameraSubject)
            } or nil
        }
    end

    local scriptRows = {}
    local scriptsScanned = 0
    local totalScripts = 0
    for _, descendant in ipairs(game:GetDescendants()) do
        if descendant:IsA("BaseScript") then
            totalScripts += 1
            if scriptsScanned < 500 then
                scriptsScanned += 1
                local enabledOk, enabled = pcall(function() return descendant.Enabled end)
                local contextOk, runContext = pcall(function() return descendant.RunContext end)
                table.insert(scriptRows, {
                    name = descendant.Name,
                    className = descendant.ClassName,
                    path = fullPath(descendant),
                    enabled = enabledOk and enabled or nil,
                    runContext = contextOk and tostring(runContext) or nil
                })
            end
        end
    end

    local recentLogs = {}
    for index = math.max(1, #logs - 39), #logs do
        table.insert(recentLogs, logs[index])
    end

    return {
        mode = editModeActive and "Edit" or "TestSession",
        testSessionActive = not editModeActive,
        editModeActive = editModeActive,
        runServiceIsRunning = RunService:IsRunning(),
        runServiceIsStudio = RunService:IsStudio(),
        runServiceIsClient = RunService:IsClient(),
        runServiceIsServer = RunService:IsServer(),
        placeId = game.PlaceId,
        jobId = game.JobId,
        distributedGameTime = Workspace.DistributedGameTime,
        playerCount = #playerRows,
        players = playerRows,
        camera = cameraInfo,
        workspaceChildCount = #workspaceChildren,
        workspaceChildren = workspaceChildren,
        workspaceDescendantCount = countDescendants(Workspace, 100000),
        scriptCount = totalScripts,
        scriptsReturned = #scriptRows,
        scriptsTruncated = totalScripts > #scriptRows,
        scripts = scriptRows,
        recentMessages = recentLogs,
        note = "Runtime details are read from the DataModel visible to the Studio plugin. Compare testSessionActive and playerCount to confirm this is the live test context."
    }
end

local function decodeValue(value: any): any
    if type(value) ~= "table" or type(value.type) ~= "string" then
        return value
    end
    local kind = value.type
    if kind == "Vector2" then
        return Vector2.new(tonumber(value.x) or 0, tonumber(value.y) or 0)
    elseif kind == "Vector3" then
        return Vector3.new(tonumber(value.x) or 0, tonumber(value.y) or 0, tonumber(value.z) or 0)
    elseif kind == "Color3" then
        return Color3.new(tonumber(value.r) or 0, tonumber(value.g) or 0, tonumber(value.b) or 0)
    elseif kind == "UDim" then
        return UDim.new(tonumber(value.scale) or 0, tonumber(value.offset) or 0)
    elseif kind == "UDim2" then
        return UDim2.new(tonumber(value.xScale) or 0, tonumber(value.xOffset) or 0, tonumber(value.yScale) or 0, tonumber(value.yOffset) or 0)
    elseif kind == "CFrame" and type(value.components) == "table" and #value.components == 12 then
        return CFrame.new(table.unpack(value.components))
    elseif kind == "BrickColor" and type(value.name) == "string" then
        return BrickColor.new(value.name)
    elseif kind == "NumberRange" then
        return NumberRange.new(tonumber(value.min) or 0, tonumber(value.max) or 0)
    elseif kind == "Rect" then
        return Rect.new(tonumber(value.minX) or 0, tonumber(value.minY) or 0, tonumber(value.maxX) or 0, tonumber(value.maxY) or 0)
    elseif kind == "EnumItem" and type(value.enumType) == "string" and type(value.name) == "string" then
        local enumName = string.match(value.enumType, "^Enum%.(.+)$")
        if not enumName then error("Invalid enum type") end
        local enum = (Enum :: any)[enumName]
        if not enum then error("Unknown enum type: " .. enumName) end
        return enum[value.name]
    end
    error("Unsupported encoded property type: " .. kind)
end

local BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local function encodeBase64(input: string): string
    local output = {}
    for index = 1, #input, 3 do
        local a = string.byte(input, index) or 0
        local b = string.byte(input, index + 1)
        local c = string.byte(input, index + 2)
        local triple = bit32.lshift(a, 16) + bit32.lshift(b or 0, 8) + (c or 0)
        local one = bit32.band(bit32.rshift(triple, 18), 63) + 1
        local two = bit32.band(bit32.rshift(triple, 12), 63) + 1
        local three = bit32.band(bit32.rshift(triple, 6), 63) + 1
        local four = bit32.band(triple, 63) + 1
        table.insert(output, string.sub(BASE64_ALPHABET, one, one))
        table.insert(output, string.sub(BASE64_ALPHABET, two, two))
        table.insert(output, b and string.sub(BASE64_ALPHABET, three, three) or "=")
        table.insert(output, c and string.sub(BASE64_ALPHABET, four, four) or "=")
    end
    return table.concat(output)
end

local function selectedInstances()
    local result = {}
    for _, instance in ipairs(Selection:Get()) do
        table.insert(result, { name = instance.Name, className = instance.ClassName, path = fullPath(instance) })
    end
    return result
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
            placeName = getPlaceDisplayName(),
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

    elseif tool == "get_selection" then
        return { count = #Selection:Get(), selection = selectedInstances() }
    elseif tool == "get_properties" then
        if type(args.path) ~= "string" or #args.path > 512 then error("Invalid Instance path") end
        if type(args.properties) ~= "table" or #args.properties < 1 or #args.properties > 50 then
            error("properties must contain 1–50 property names")
        end
        local target = findPath(args.path)
        if not target then error("Instance not found: " .. args.path) end
        local values = {}
        for _, propertyName in ipairs(args.properties) do
            if type(propertyName) ~= "string" or #propertyName < 1 or #propertyName > 100 then
                error("Invalid property name")
            end
            local ok, value = pcall(function() return (target :: any)[propertyName] end)
            values[propertyName] = ok and serializeValue(value) or { error = tostring(value) }
        end
        return { path = fullPath(target), className = target.ClassName, properties = values }
    elseif tool == "set_properties" then
        if args.confirm ~= true then error("set_properties requires confirm=true") end
        if type(args.path) ~= "string" or #args.path > 512 or type(args.properties) ~= "table" then
            error("Invalid path or properties")
        end
        local target = findPath(args.path)
        if not target then error("Instance not found: " .. args.path) end
        local updated = {}
        for propertyName, encodedValue in pairs(args.properties) do
            if type(propertyName) ~= "string" or #propertyName > 100 then error("Invalid property name") end
            local value = decodeValue(encodedValue)
            local ok, err = pcall(function() (target :: any)[propertyName] = value end)
            if not ok then error("Could not set " .. propertyName .. ": " .. tostring(err)) end
            table.insert(updated, propertyName)
        end
        return { path = fullPath(target), updated = updated, count = #updated }
    elseif tool == "create_instance" then
        if args.confirm ~= true then error("create_instance requires confirm=true") end
        if type(args.parentPath) ~= "string" or #args.parentPath > 512 then error("Invalid parent path") end
        if type(args.name) ~= "string" or #args.name < 1 or #args.name > 100 or string.find(args.name, "[/\\\\%.]") then
            error("Invalid Instance name")
        end
        if type(args.className) ~= "string" or #args.className < 1 or #args.className > 100 then error("Invalid className") end
        local parent = findPath(args.parentPath)
        if not parent then error("Parent not found: " .. args.parentPath) end
        if parent:FindFirstChild(args.name) then error("An object with that name already exists under the parent") end
        local createOk, objectOrError = pcall(function() return Instance.new(args.className) end)
        if not createOk then error("Could not create class " .. args.className .. ": " .. tostring(objectOrError)) end
        local object = objectOrError :: Instance
        object.Name = args.name
        if type(args.properties) == "table" then
            for propertyName, encodedValue in pairs(args.properties) do
                if propertyName ~= "Name" and propertyName ~= "Parent" then
                    local value = decodeValue(encodedValue)
                    local ok, err = pcall(function() (object :: any)[propertyName] = value end)
                    if not ok then object:Destroy(); error("Could not set " .. propertyName .. ": " .. tostring(err)) end
                end
            end
        end
        object.Parent = parent
        return { path = fullPath(object), className = object.ClassName, created = true }
    elseif tool == "delete_instance" then
        if args.confirm ~= true then error("delete_instance requires confirm=true") end
        if type(args.path) ~= "string" or #args.path > 512 or args.path == "game" then error("Invalid or protected Instance path") end
        local target = findPath(args.path)
        if not target then error("Instance not found: " .. args.path) end
        local path = fullPath(target)
        target:Destroy()
        return { path = path, deleted = true }
    elseif tool == "search_instances" then
        local rootPath = args.rootPath or "game"
        local query = string.lower(tostring(args.query or ""))
        local className = args.className
        local limit = math.clamp(math.floor(tonumber(args.limit) or 50), 1, 100)
        if type(rootPath) ~= "string" or #rootPath > 512 then error("Invalid rootPath") end
        if className ~= nil and (type(className) ~= "string" or #className > 100) then error("Invalid className") end
        local root = findPath(rootPath)
        if not root then error("Search root not found: " .. rootPath) end
        local matches = {}
        local scanned = 0
        for _, instance in ipairs(root:GetDescendants()) do
            scanned += 1
            if scanned > 20000 then break end
            local nameMatches = query == "" or string.find(string.lower(instance.Name), query, 1, true) ~= nil
            local classMatches = className == nil or instance.ClassName == className
            if nameMatches and classMatches then
                table.insert(matches, { name = instance.Name, className = instance.ClassName, path = fullPath(instance) })
                if #matches >= limit then break end
            end
        end
        return { rootPath = rootPath, query = query, scanned = scanned, truncated = scanned >= 20000, count = #matches, results = matches }
    elseif tool == "search_scripts" then
        local rootPath = args.rootPath or "game"
        local query = string.lower(tostring(args.query or ""))
        if query == "" or #query > 500 then error("query must be 1–500 characters") end
        local limit = math.clamp(math.floor(tonumber(args.limit) or 25), 1, 50)
        if type(rootPath) ~= "string" or #rootPath > 512 then error("Invalid rootPath") end
        local root = findPath(rootPath)
        if not root then error("Search root not found: " .. rootPath) end
        local matches = {}
        local scanned = 0
        for _, instance in ipairs(root:GetDescendants()) do
            if instance:IsA("LuaSourceContainer") then
                scanned += 1
                local readOk, scriptSource = pcall(function() return instance.Source end)
                if readOk and type(scriptSource) == "string" then
                    local lowered = string.lower(scriptSource)
                    local foundAt = string.find(lowered, query, 1, true)
                    if foundAt then
                        local startAt = math.max(1, foundAt - 100)
                        local endAt = math.min(#scriptSource, foundAt + #query + 140)
                        table.insert(matches, {
                            name = instance.Name,
                            className = instance.ClassName,
                            path = fullPath(instance),
                            excerpt = string.sub(scriptSource, startAt, endAt)
                        })
                        if #matches >= limit then break end
                    end
                end
            end
            if scanned >= 2000 then break end
        end
        return { query = query, scannedScripts = scanned, count = #matches, results = matches }

    elseif tool == "get_instance_path" then
        if type(args.path) ~= "string" or #args.path > 512 then error("Invalid Instance path") end
        local target = findPath(args.path)
        if not target then error("Instance not found: " .. args.path) end
        local ancestors = {}
        local current = target.Parent
        while current and current ~= game do
            table.insert(ancestors, 1, { name = current.Name, className = current.ClassName, path = fullPath(current) })
            current = current.Parent
        end
        return { path = fullPath(target), name = target.Name, className = target.ClassName, parentPath = target.Parent and fullPath(target.Parent) or nil, ancestors = ancestors }
    elseif tool == "move_instance" then
        if args.confirm ~= true then error("move_instance requires confirm=true") end
        if type(args.path) ~= "string" or #args.path > 512 or type(args.position) ~= "table" then error("Expected path and position {x,y,z}") end
        local target = findPath(args.path)
        if not target then error("Instance not found: " .. args.path) end
        local x, y, z = tonumber(args.position.x), tonumber(args.position.y), tonumber(args.position.z)
        if not x or not y or not z or math.abs(x) > 1000000 or math.abs(y) > 1000000 or math.abs(z) > 1000000 then error("Position must contain finite coordinates within +/-1,000,000") end
        local destination = Vector3.new(x, y, z)
        if target:IsA("BasePart") then
            local old = target.CFrame
            target.CFrame = CFrame.new(destination) * (old - old.Position)
        elseif target:IsA("Model") then
            local old = target:GetPivot()
            target:PivotTo(CFrame.new(destination) * (old - old.Position))
        else
            error("move_instance supports BasePart and Model instances only")
        end
        return { path = fullPath(target), position = { x = x, y = y, z = z }, moved = true }
    elseif tool == "duplicate_instance" then
        if args.confirm ~= true then error("duplicate_instance requires confirm=true") end
        if type(args.path) ~= "string" or #args.path > 512 then error("Invalid Instance path") end
        local target = findPath(args.path)
        if not target or target == game then error("Instance not found or protected") end
        local parent = target.Parent
        if not parent then error("Cannot duplicate an unparented Instance") end
        local newName = args.newName
        if newName ~= nil and (type(newName) ~= "string" or #newName < 1 or #newName > 100 or string.find(newName, "[/\\\\%.]")) then error("Invalid newName") end
        local clone = target:Clone()
        if not clone then error("Clone returned nil; the Instance may not be Archivable") end
        if type(newName) == "string" then clone.Name = newName end
        clone.Parent = parent
        return { sourcePath = fullPath(target), path = fullPath(clone), className = clone.ClassName, duplicated = true }
    elseif tool == "create_part" or tool == "create_model" then
        if args.confirm ~= true then error(tool .. " requires confirm=true") end
        if type(args.parentPath) ~= "string" or #args.parentPath > 512 then error("Invalid parentPath") end
        if type(args.name) ~= "string" or #args.name < 1 or #args.name > 100 or string.find(args.name, "[/\\\\%.]") then error("Invalid name") end
        local parent = findPath(args.parentPath)
        if not parent then error("Parent not found: " .. args.parentPath) end
        if parent:FindFirstChild(args.name) then error("An object with that name already exists under the parent") end
        local className = tool == "create_part" and "Part" or "Model"
        local object = Instance.new(className)
        object.Name = args.name
        if tool == "create_part" then
            object.Anchored = true
            object.Size = Vector3.new(4, 1, 2)
        end
        if type(args.properties) == "table" then
            for propertyName, encodedValue in pairs(args.properties) do
                if propertyName ~= "Name" and propertyName ~= "Parent" then
                    local value = decodeValue(encodedValue)
                    local ok, err = pcall(function() (object :: any)[propertyName] = value end)
                    if not ok then object:Destroy(); error("Could not set " .. propertyName .. ": " .. tostring(err)) end
                end
            end
        end
        object.Parent = parent
        return { path = fullPath(object), className = object.ClassName, created = true }
    elseif tool == "get_errors" or tool == "get_client_output" or tool == "get_test_results" then
        local limit = math.clamp(math.floor(tonumber(args.limit) or 100), 1, MAX_LOG_LINES)
        local selected = {}
        local errorsCount = 0
        local warningsCount = 0
        for _, entry in ipairs(logs) do
            if string.find(entry, "ERROR  ", 1, true) == 11 then errorsCount += 1 end
            if string.find(entry, "WARN  ", 1, true) == 11 then warningsCount += 1 end
        end
        for index = #logs, 1, -1 do
            local entry = logs[index]
            local include = tool == "get_errors" and (string.find(entry, "ERROR  ", 1, true) ~= nil or string.find(entry, "WARN  ", 1, true) ~= nil)
                or tool == "get_client_output" and string.find(entry, "OUTPUT  ", 1, true) ~= nil
                or tool == "get_test_results"
            if include then
                table.insert(selected, 1, entry)
                if #selected >= limit then break end
            end
        end
        if tool == "get_errors" then
            return { count = #selected, errorCount = errorsCount, warningCount = warningsCount, messages = selected, note = "Captured after this plugin loaded." }
        elseif tool == "get_client_output" then
            return { count = #selected, messages = selected, note = "Roblox LogService does not expose reliable client/server origin metadata here; these are OUTPUT-level Studio messages, not guaranteed client-only messages." }
        end
        return { editModeActive = StudioTestService.EditModeActive, isRunning = RunService:IsRunning(), capturedLogCount = #selected, recentMessages = selected, note = "This is a Studio status/log snapshot, not Roblox's internal TestService result object." }
    elseif tool == "get_script_references" then
        if type(args.targetPath) ~= "string" or #args.targetPath < 1 or #args.targetPath > 512 then error("Invalid targetPath") end
        local target = findPath(args.targetPath)
        if not target then error("Target not found: " .. args.targetPath) end
        local rootPath = args.rootPath or "game"
        if type(rootPath) ~= "string" or #rootPath > 512 then error("Invalid rootPath") end
        local root = findPath(rootPath)
        if not root then error("Search root not found: " .. rootPath) end
        local query = args.searchText
        if type(query) ~= "string" or query == "" then query = target.Name end
        if #query > 200 then error("searchText must be 1–200 characters") end
        local lowered = string.lower(query)
        local limit = math.clamp(math.floor(tonumber(args.limit) or 50), 1, 100)
        local results = {}
        local scanned = 0
        for _, instance in ipairs(root:GetDescendants()) do
            if instance:IsA("LuaSourceContainer") then
                scanned += 1
                local ok, source = pcall(function() return instance.Source end)
                if ok and type(source) == "string" and string.find(string.lower(source), lowered, 1, true) then
                    table.insert(results, { path = fullPath(instance), name = instance.Name, className = instance.ClassName })
                    if #results >= limit then break end
                end
            end
            if scanned >= 2000 then break end
        end
        return { targetPath = fullPath(target), searchText = query, scannedScripts = scanned, count = #results, truncated = scanned >= 2000, results = results, note = "Literal source-text matches; this does not resolve dynamic requires or runtime references." }
    elseif tool == "get_remote_events" then
        local rootPath = args.rootPath or "game"
        if type(rootPath) ~= "string" or #rootPath > 512 then error("Invalid rootPath") end
        local root = findPath(rootPath)
        if not root then error("Search root not found: " .. rootPath) end
        local limit = math.clamp(math.floor(tonumber(args.limit) or 100), 1, 250)
        local results = {}
        local scanned = 0
        for _, instance in ipairs(root:GetDescendants()) do
            scanned += 1
            if instance:IsA("RemoteEvent") or instance:IsA("RemoteFunction") or instance:IsA("UnreliableRemoteEvent") then
                table.insert(results, { name = instance.Name, className = instance.ClassName, path = fullPath(instance) })
                if #results >= limit then break end
            end
            if scanned >= 10000 then break end
        end
        return { rootPath = rootPath, scannedInstances = scanned, count = #results, truncated = scanned >= 10000, remotes = results }

    elseif tool == "stop_test" then
        if args.confirm ~= true then error("stop_test requires confirm=true") end
        if StudioTestService.EditModeActive then
            return { stopped = false, reason = "Studio is already in Edit mode." }
        end
        local ok, err = pcall(function() StudioTestService:EndTest("Stopped by RobloxStudioBridge") end)
        if not ok then error("StudioTestService could not stop this test from the plugin context: " .. tostring(err)) end
        return { stopped = true, message = "Stop request sent to StudioTestService." }
    elseif tool == "capture_screenshot" then
        -- StudioCaptureService currently reports "Feature not supported yet"
        -- in some Studio builds. Capture the Studio window through the local
        -- authenticated agent instead; this works independently of that API.
        local screenshotOk, screenshot = request("POST", "/v1/plugin/capture-screenshot", {
            studioId = studioId
        })
        if not screenshotOk then
            error("Host screenshot capture failed: " .. tostring(screenshot))
        end
        if type(screenshot) ~= "table" or screenshot.mimeType ~= "image/png" or type(screenshot.data) ~= "string" then
            error("Local agent returned an invalid screenshot payload.")
        end
        return screenshot
    elseif tool == "get_runtime_snapshot" then
        return runtimeSnapshot()
    elseif tool == "get_runtime_tree" then
        local path = args.path or "game.Workspace"
        if type(path) ~= "string" or #path > 512 then error("Invalid runtime tree path") end
        local target = findPath(path)
        if not target then error("Runtime tree target not found: " .. path) end
        local maxDepth = math.clamp(math.floor(tonumber(args.maxDepth) or 4), 1, MAX_TREE_DEPTH)
        local maxNodes = math.clamp(math.floor(tonumber(args.maxNodes) or 250), 1, 1000)
        local budget = {remaining = maxNodes}
        local tree = runtimeTree(target, 0, maxDepth, budget)
        return {
            mode = StudioTestService.EditModeActive and "Edit" or "TestSession",
            testSessionActive = not StudioTestService.EditModeActive,
            tree = tree,
            maxNodes = maxNodes,
            nodesRemaining = budget.remaining,
            truncated = budget.remaining <= 0
        }
    elseif tool == "get_test_status" then
        return { editModeActive = StudioTestService.EditModeActive, isRunning = RunService:IsRunning(), isStudio = RunService:IsStudio() }
    elseif tool == "get_performance_stats" then
        local memoryOk, memoryMb = pcall(function() return Stats:GetTotalMemoryUsageMb() end)
        local fpsOk, physicsFps = pcall(function() return Workspace:GetRealPhysicsFPS() end)
        return {
            isStudio = RunService:IsStudio(),
            isRunning = RunService:IsRunning(),
            totalMemoryMb = memoryOk and memoryMb or nil,
            physicsFps = fpsOk and physicsFps or nil,
            distributedGameTime = Workspace.DistributedGameTime,
            gravity = Workspace.Gravity,
            descendantCount = countDescendants(game, 100000),
            descendantCountLimit = 100000
        }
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
        placeName = getPlaceDisplayName(),
        jobId = game.JobId
    })
end

selectSessionButton.Activated:Connect(function()
    if not connected or token == "" then
        addDiagnostic("WARN  Connect the local agent before selecting this Studio window.")
        return
    end
    local ok, result = request("POST", "/v1/plugin/select-session", { studioId = studioId })
    if ok and type(result) == "table" and result.ok then
        addDiagnostic("OUTPUT  This Studio window is now selected for MCP commands.")
        setStatus("THIS STUDIO WINDOW SELECTED", true, "Subsequent MCP commands will be routed to this window.")
    else
        addDiagnostic("ERROR  Could not select this Studio window: " .. tostring(result))
    end
end)

local function updateSessionDetails(health: any)
    local count = tonumber(health and health.studioSessions) or 0
    if count > 0 then
        sessionLabel.Text = string.format("%s  ·  Place %d  ·  %d session(s)  ·  %s", getPlaceDisplayName(), game.PlaceId, count, string.sub(studioId, 1, 8))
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
    token = initialToken ~= "" and initialToken or tokenBox.Text
    if #token < 32 then
        setStatus("TOKEN TOO SHORT", false, "The local agent token must contain at least 32 characters.")
        addDiagnostic("Authentication token rejected: fewer than 32 characters.")
        return
    end

    plugin:SetSetting("RSB_TOKEN", token)
    initialToken = token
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
-- Retry bootstrap as well: Studio can load the plugin before the local agent is
-- started, so a one-shot token fetch at plugin startup is not reliable.
task.spawn(function()
    local reportedMissingToken = false
    while true do
        if #token < 32 then
            local recoveredToken = loadInitialToken()
            if #recoveredToken >= 32 then
                token = recoveredToken
                initialToken = recoveredToken
                plugin:SetSetting("RSB_TOKEN", recoveredToken)
                reportedMissingToken = false
                addDiagnostic("Retrieved local agent token; registering Studio session.")
            elseif not reportedMissingToken then
                addDiagnostic("Waiting for a valid local agent token; bootstrap will retry automatically.")
                reportedMissingToken = true
            end
        end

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

-- Polling remains responsive even when a command yields. In particular,
-- execute_luau can run user code that waits indefinitely; handling it inline
-- used to suspend this worker forever, leaving every later script_read queued.
local commandBusy = false

local function postCommandResult(payload: any, tool: string)
    commandBusy = false
    task.spawn(function()
        local posted, postError = request("POST", "/v1/plugin/result", payload)
        if not posted then
            connected = false
            setStatus("RESULT DELIVERY FAILED", false, tostring(postError))
            addDiagnostic("Could not return command result: " .. tostring(postError))
        else
            addDiagnostic("Command completed: " .. tostring(tool))
        end
    end)
end

task.spawn(function()
    while true do
        task.wait(POLL_INTERVAL)
        if #token >= 32 and connected and not commandBusy then
            local ok, job = request("GET", "/v1/plugin/next?studioId=" .. HttpService:UrlEncode(studioId))
            if not ok then
                connected = false
                setStatus("POLL FAILED", false, tostring(job))
                addDiagnostic("Command poll failed: " .. tostring(job))
            elseif type(job) == "table" and type(job.id) == "string" then
                commandBusy = true
                addDiagnostic("Received MCP command: " .. tostring(job.tool))

                local finished = false
                local commandThread = task.spawn(function()
                    local success, result = pcall(handle, job)
                    if finished then return end
                    finished = true
                    local payload
                    if success then
                        payload = { id = job.id, ok = true, result = result }
                    else
                        payload = { id = job.id, ok = false, error = tostring(result) }
                        addDiagnostic("Command failed: " .. tostring(result))
                    end
                    postCommandResult(payload, tostring(job.tool))
                end)

                task.delay(35, function()
                    if finished then return end
                    finished = true
                    pcall(task.cancel, commandThread)
                    addDiagnostic("Command timed out after 35 seconds and was cancelled: " .. tostring(job.tool))
                    postCommandResult({
                        id = job.id,
                        ok = false,
                        error = "Studio command timed out after 35 seconds and was cancelled. Retry the operation."
                    }, tostring(job.tool))
                end)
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
