-- Print every tab on this server and on every host as JSON, local server first.
-- Each server lists its own tabs with its tab_list action, so a host costs one
-- call. init.lua runs this with: rex do tabs.lua
local tabs = {}

local function collect(label, api)
    local res = api.call("client.action", { action = "tab_list" })
    for _, tab in ipairs((res and res.result) or {}) do
        tab.server = label
        tabs[#tabs + 1] = tab
    end
end

collect("local", rex)
for _, label in ipairs(rex.servers() or {}) do
    local ok, api = pcall(rex.server, label)
    if ok then collect(label, api) end
end

print(rex.json.encode(tabs))
