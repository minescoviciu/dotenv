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

-- Tab history lives in a file on the host that owns the session. When the Mac
-- runs an action for a session on another server, ctx.server names that server
-- and the Mac's own file knows nothing about the session. Ask that host.
rex.action{
    name = "previous_tab",
    title = "Previous Tab in History",
    run = function(ctx)
        return (read(cache_dir .. "/tab-history.json")[ctx.session_id] or {}).previous
    end,
}

local function previous_window(ctx)
    if ctx.server then
        local res, err = rex.call("client.action", {
            action = "previous_tab", session_id = ctx.session_id,
        })
        if res == nil then
            error("Cannot read the tab history on " .. ctx.server .. ": " .. tostring(err), 0)
        end
        return res.result
    end
    return (read(cache_dir .. "/tab-history.json")[ctx.session_id] or {}).previous
end

-- session.select resolves the session on the Mac's server, so it cannot show
-- a tab of a session on another server. Move the active window there instead.
local function show_window(ctx, session_id, window_id)
    if ctx.server and session_id == ctx.session_id then
        local res, err = rex.call("session.focus_window", {
            session_id = session_id, window_id = window_id,
        })
        if res == nil then error("Cannot show the tab: " .. tostring(err), 0) end
        return
    end
    rex.client.queue("session.select", { session_id = session_id, window_id = window_id })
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
                show_window(ctx, ctx.session_id, window.window_id)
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
        local sessions = assert(rex.call("session.list")).sessions
        for _, session in ipairs(sessions or {}) do
            if session.session_id == history.previous then
                rex.client.queue("session.select", { session_id = session.session_id })
                history.previous, history.current = ctx.session_id, session.session_id
                save_session(ctx, history)
                return
            end
        end
        error("No previous session recorded. Switch sessions with Cmd+K first.", 0)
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

-- Step through tabs in sidebar order, crossing into the next session.
local function sidebar_step(ctx, step)
    dbg("sidebar_step", ctx)
    if not sidebar_shown() then return end
    local tabs, current = {}, nil
    for _, session in ipairs(assert(rex.call("session.list")).sessions or {}) do
        local view = assert(rex.call("session.attach", { session_id = session.session_id })).view
        for _, window in ipairs(view.windows or {}) do
            tabs[#tabs + 1] = { session_id = session.session_id, window_id = window.window_id }
            if session.session_id == ctx.session_id and window.window_id == view.active_window_id then
                current = #tabs
            end
        end
    end
    if not current then error("The current tab isn't in the sidebar.", 0) end
    local target = tabs[(current - 1 + step) % #tabs + 1]
    dbg("sidebar_target", ctx, "target=" .. target.session_id .. " tabs=" .. #tabs)
    show_window(ctx, target.session_id, target.window_id)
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
