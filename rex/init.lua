local config_dir = os.getenv("XDG_CONFIG_HOME") or os.getenv("HOME") .. "/.config"
local cache_dir = (os.getenv("XDG_CACHE_HOME") or os.getenv("HOME") .. "/.cache") .. "/rex"
local watcher = config_dir .. "/rex/watch-tabs.lua"
local mac_bin = os.getenv("HOME") .. "/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
-- The same file serves macOS and Linux hosts. A Linux host has no app bundle.
local macos = io.open(mac_bin, "r") ~= nil
local rex_bin = macos and mac_bin or "/usr/bin/rex"

-- This Rex build ignores rex.on in init.lua. Run the event handler with rex do.
-- https://www.superlogical.com/rex/docs/automate/lua-events#invalid-in-configuration-files
local running = rex.exec({ "/usr/bin/pgrep", "-f", "[r]ex do " .. watcher .. " --all" })
if running and running.code == 1 then
    assert(rex.exec.start({ rex_bin, "do", watcher, "--all" }, {
        detach = true, stdout = false, stderr = false,
    }))
end

local function read(path)
    local file = io.open(path, "r")
    if not file then return {} end
    local text = file:read("*a")
    file:close()
    return assert(rex.json.decode(text))
end

-- Rex has no session-selection event. Remember sessions at the prefix and
-- before opening the session picker. Tab history comes only from events.
local session_path = cache_dir .. "/session-history.json"
local function save_session(ctx, history)
    local clients = read(session_path)
    clients[ctx.client_id] = {
        current = history.current, previous = history.previous, used = os.time(),
    }
    -- Two session IDs per client, at most 32 clients in one file.
    local count = 0
    for _ in pairs(clients) do count = count + 1 end
    while count > 32 do
        local oldest
        for id, entry in pairs(clients) do
            if id ~= ctx.client_id and (not oldest or entry.used < clients[oldest].used) then
                oldest = id
            end
        end
        clients[oldest] = nil
        count = count - 1
    end
    local file = assert(io.open(session_path .. ".tmp", "w"))
    assert(file:write(assert(rex.json.encode(clients))))
    assert(file:close())
    assert(os.rename(session_path .. ".tmp", session_path))
end

local function remember_session(ctx)
    local history = read(session_path)[ctx.client_id]
    if not history then
        -- Import the previous file format without creating more client files.
        history = read(cache_dir .. "/sessions-" .. ctx.client_id:gsub("[^%w_-]", "_") .. ".json")
    end
    if history.current ~= ctx.session_id then
        history.previous, history.current = history.current, ctx.session_id
    end
    save_session(ctx, history)
    return history
end

-- TEMPORARY DEBUG: log where each action runs. Remove after the test.
local function dbg(name, ctx, extra)
    pcall(function()
        local f = io.open(cache_dir .. "/debug.log", "a")
        local servers = pcall(rex.servers) and table.concat(rex.servers() or {}, ",") or "?"
        f:write(string.format("%s %s host=%s server=%s session=%s client=%s origin=%s servers=[%s] %s\n",
            os.date("%H:%M:%S"), name, os.getenv("HOSTNAME") or "?", tostring(ctx.server),
            tostring(ctx.session_id), tostring(ctx.client_id), tostring(ctx.origin), servers, extra or ""))
        f:close()
    end)
end

-- A Lua action reaches one server through rex.call, and a queued session.select
-- only finds sessions on the server that runs the action. The rex command line
-- reaches the app and every other server, so an action uses it for those.
local tabs_script = config_dir .. "/rex/tabs.lua"
local goto_script = config_dir .. "/rex/goto.lua"

local function cli(...)
    local res, err = rex.exec({ rex_bin, ... })
    if not res then error("rex: " .. tostring(err), 0) end
    if res.code ~= 0 then
        error("rex: " .. (res.stderr ~= "" and res.stderr or res.stdout), 0)
    end
    return res.stdout
end

-- The tabs of this server. tabs.lua gathers them from every server.
rex.action{
    name = "tab_list",
    title = "List Tabs",
    run = function()
        local tabs = {}
        for _, session in ipairs(assert(rex.call("session.list")).sessions or {}) do
            local view = assert(rex.call("session.attach", { session_id = session.session_id })).view
            for _, window in ipairs(view.windows or {}) do
                tabs[#tabs + 1] = {
                    session_id = session.session_id,
                    window_id = window.window_id,
                    active = window.window_id == view.active_window_id,
                }
            end
        end
        return tabs
    end,
}

-- Every tab on this server and on every host, local server first.
local function all_tabs()
    return assert(rex.json.decode(cli("do", tabs_script)))
end

-- Tab history lives in a file on the host that owns the session. Ask that host.
rex.action{
    name = "previous_tab",
    title = "Previous Tab in History",
    run = function(ctx)
        return (read(cache_dir .. "/tab-history.json")[ctx.session_id] or {}).previous
    end,
}

local function previous_window(ctx)
    if ctx.server then
        local out = cli("-S", ctx.server, "api", "call", "-s", ctx.session_id,
            "client.action", rex.json.encode({ action = "previous_tab" }))
        return assert(rex.json.decode(out)).result
    end
    return (read(cache_dir .. "/tab-history.json")[ctx.session_id] or {}).previous
end

-- Show a tab, on any server. goto.lua selects it in the app and then makes it
-- the active window on its own server, so that server's history stays right.
-- It runs in the background: the app waits for this action to return.
local function goto_tab(ctx, tab)
    if not macos then
        rex.client.queue("session.select", { session_id = tab.session_id, window_id = tab.window_id })
        return
    end
    dbg("goto", ctx, tab.session_id .. " " .. tab.window_id .. " server=" .. tostring(tab.server))
    local file = assert(io.open(cache_dir .. "/goto.json", "w"))
    assert(file:write(assert(rex.json.encode({
        client_id = ctx.client_id,
        server = tab.server or ctx.server or "local",
        session_id = tab.session_id,
        window_id = tab.window_id,
    }))))
    assert(file:close())
    assert(rex.exec.start({ rex_bin, "do", goto_script }, {
        detach = true, stdout = false, stderr = false,
    }))
end

rex.action{
    name = "last_tab",
    title = "Toggle Last-Used Tab",
    run = function(ctx)
        dbg("last_tab", ctx)
        local previous = previous_window(ctx)
        local view = assert(rex.session.view{})
        for _, window in ipairs(view.windows or {}) do
            if window.window_id == previous then
                goto_tab(ctx, { server = ctx.server, session_id = ctx.session_id, window_id = previous })
                return
            end
        end
        error("No previous open tab recorded. Select another tab first.", 0)
    end,
}

rex.action{
    name = "last_session",
    title = "Toggle Last-Used Session",
    run = function(ctx)
        local history = remember_session(ctx)
        local target
        for _, tab in ipairs(history.previous and all_tabs() or {}) do
            if tab.session_id == history.previous and (tab.active or not target) then
                target = tab
            end
        end
        if not target then
            error("No previous session recorded. Switch sessions with Cmd+K first.", 0)
        end
        history.previous, history.current = ctx.session_id, target.session_id
        save_session(ctx, history)
        goto_tab(ctx, target)
    end,
}

rex.action{
    name = "session_picker",
    title = "Change Session with History",
    run = function(ctx)
        remember_session(ctx)
        rex.client.queue("session.switch")
    end,
}

rex.action{
    name = "prefix",
    title = "Enter Prefix Mode",
    run = function(ctx)
        remember_session(ctx)
        rex.client.queue("client.mode.enter", { name = "prefix", once = true })
    end,
}

rex.mode("prefix", { exclusive = true })
rex.bind("ctrl+a", "prefix")
rex.bind("prefix/l", "last_tab")
rex.bind("prefix/shift+l", "last_session")
rex.bind("prefix/ctrl+a", "pane.send_key", { key = "ctrl+a" })
rex.bind("prefix/n", "client.tab.next")
rex.bind("prefix/p", "client.tab.previous")
rex.bind("prefix/w", "session_picker")
rex.bind("prefix/z", "pane.zoom")
for _, direction in ipairs({ "left", "right", "up", "down" }) do
    rex.bind("cmd+" .. direction, "pane.focus." .. direction)
    rex.bind("prefix/" .. direction, "pane.focus." .. direction)
end
rex.bind("cmd+k", "session_picker")

-- The app saves whether the sidebar is collapsed as soon as it changes.
local function sidebar_shown()
    -- A Linux server cannot read the macOS app setting. Assume the sidebar shows.
    if not macos then return true end
    local result = rex.exec({
        "/usr/bin/defaults", "read", "com.superlogical.rex", "Workspace.sidebarCollapsed",
    })
    return result and result.code == 0 and result.stdout:match("^%s*0") ~= nil
end

-- Step through the tabs of every host, crossing into the next session.
local function sidebar_step(ctx, step)
    dbg("sidebar_step", ctx)
    if not sidebar_shown() then return end
    local tabs, current = all_tabs(), nil
    for index, tab in ipairs(tabs) do
        if tab.session_id == ctx.session_id and tab.active then current = index end
    end
    if not current then error("The current tab isn't in the sidebar.", 0) end
    goto_tab(ctx, tabs[(current - 1 + step) % #tabs + 1])
end

rex.action{
    name = "sidebar_next",
    title = "Next Tab in Sidebar",
    run = function(ctx) sidebar_step(ctx, 1) end,
}

rex.action{
    name = "sidebar_previous",
    title = "Previous Tab in Sidebar",
    run = function(ctx) sidebar_step(ctx, -1) end,
}

rex.bind("cmd+shift+down", "sidebar_next")
rex.bind("cmd+shift+up", "sidebar_previous")
