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

-- One nav-watch.lua per server keeps nav-<label>.json up to date from that
-- server's events. The labels come from the hosts the Mac knows.
local nav_script = config_dir .. "/rex/nav-watch.lua"
local host_labels = {}
if macos then
    local res = rex.exec({ rex_bin, "api", "call", "hosts.list" })
    local ok, data = pcall(rex.json.decode, res and res.stdout or "")
    for _, host in ipairs(ok and type(data) == "table" and data.hosts or {}) do
        host_labels[#host_labels + 1] = host.label
    end
end

-- Start the watcher of each server that has none. A watcher ends when its
-- connection drops, so the prefix key calls this again.
local function ensure_watchers()
    if not macos then return end
    local servers = { { label = "local" } }
    for _, label in ipairs(host_labels) do servers[#servers + 1] = { label = label, host = label } end
    for _, server in ipairs(servers) do
        local pattern = server.host
            and ("[r]ex -S " .. server.host .. " do .*nav-watch.lua")
            or "[r]ex do .*nav-watch.lua"
        local running = rex.exec({ "/usr/bin/pgrep", "-f", pattern })
        if running and running.code == 1 then
            local argv = { rex_bin }
            if server.host then table.insert(argv, "-S"); table.insert(argv, server.host) end
            for _, word in ipairs({ "do", nav_script, "label=" .. server.label }) do
                table.insert(argv, word)
            end
            rex.exec.start(argv, { detach = true, stdout = false, stderr = false })
        end
    end
end
ensure_watchers()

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
        f:write(string.format("%s %s server=%s session=%s block=%s origin=%s %s\n",
            os.date("%H:%M:%S"), name, tostring(ctx.server), tostring(ctx.session_id),
            tostring(ctx.block_id), tostring(ctx.origin), extra or ""))
        f:close()
    end)
end

-- A call to a host costs a network round trip, about 0.2 s here, which is too
-- slow for a key press. So a key press never calls a host:
--  * nav-watch.lua keeps the tabs of every server in a file, from its events.
--  * A move to a tab on a host runs in the background (spawn below).
-- A queued session.select only finds sessions on the server that runs the
-- action, so a move to a session on another server goes through the rex
-- command line, which asks the app directly.
local tabs_script = config_dir .. "/rex/tabs.lua"
local pending_path = cache_dir .. "/nav-pending.json"

local function cli(...)
    local res, err = rex.exec({ rex_bin, ... })
    if not res then error("rex: " .. tostring(err), 0) end
    if res.code ~= 0 then
        error("rex: " .. (res.stderr ~= "" and res.stderr or res.stdout), 0)
    end
    return res.stdout
end

local function spawn(...)
    assert(rex.exec.start({ rex_bin, ... }, { detach = true, stdout = false, stderr = false }))
end

-- The tabs of this server, with the blocks of each tab.
local function list_tabs()
    local tabs = {}
    for _, session in ipairs(assert(rex.call("session.list")).sessions or {}) do
        local view = assert(rex.call("session.attach", { session_id = session.session_id })).view
        local blocks = {}
        local listed = rex.call("session.list_blocks", { session_id = session.session_id })
        for _, block in ipairs((listed and listed.blocks) or {}) do
            blocks[block.window_id] = blocks[block.window_id] or {}
            table.insert(blocks[block.window_id], block.block_id)
        end
        for _, window in ipairs(view.windows or {}) do
            tabs[#tabs + 1] = {
                session_id = session.session_id,
                window_id = window.window_id,
                active = window.window_id == view.active_window_id,
                blocks = blocks[window.window_id] or {},
            }
        end
    end
    return tabs
end

rex.action{
    name = "tab_list",
    title = "List Tabs",
    run = function() return list_tabs() end,
}

-- The slow way to get every tab: ask each server now. Only a fallback for when
-- nav-watch.lua is not running.
local function all_tabs()
    return assert(rex.json.decode(cli("do", tabs_script)))
end

-- The tabs and history that the watchers keep, with the moves of the last few
-- seconds applied on top: a host takes a moment to learn about a move and the
-- watcher a moment more. Returns the tabs and the history, or nil if no
-- watcher has written recently.
local function nav_view()
    local now = os.time()
    local tabs, history, found = {}, {}, false
    local labels = { "local" }
    for _, label in ipairs(host_labels) do labels[#labels + 1] = label end
    for _, label in ipairs(labels) do
        local state = read(cache_dir .. "/nav-" .. label .. ".json")
        if state.tabs and now - (state.updated or 0) <= 20 then
            found = true
            for _, tab in ipairs(state.tabs) do
                tab.server = label
                tabs[#tabs + 1] = tab
            end
            for session_id, entry in pairs(state.history or {}) do history[session_id] = entry end
        end
    end
    if not found then return nil end
    for session_id, move in pairs(read(pending_path)) do
        if now - move.ts < 4 then
            history[session_id] = { current = move.window_id, previous = move.from }
            for _, tab in ipairs(tabs) do
                if tab.session_id == session_id then tab.active = tab.window_id == move.window_id end
            end
        end
    end
    return tabs, history
end

local function snapshot_tabs(ctx)
    local tabs = nav_view()
    if not tabs then return all_tabs() end
    if ctx.server then return tabs end
    -- The tabs of the local server are cheap to read now, so use live ones.
    local live, merged = list_tabs(), {}
    for _, tab in ipairs(live) do tab.server = "local"; merged[#merged + 1] = tab end
    for _, tab in ipairs(tabs) do
        if tab.server ~= "local" then merged[#merged + 1] = tab end
    end
    return merged
end

-- The tab the key was pressed in: the one with the focused block. The active
-- window of the session is the fallback.
local function current_index(tabs, ctx)
    if ctx.block_id then
        for index, tab in ipairs(tabs) do
            for _, block_id in ipairs(tab.blocks or {}) do
                if block_id == ctx.block_id then return index end
            end
        end
    end
    for index, tab in ipairs(tabs) do
        if tab.session_id == ctx.session_id and tab.active then return index end
    end
end

-- Tab history of a session on this machine comes from a file the watcher keeps.
rex.action{
    name = "previous_tab",
    title = "Previous Tab in History",
    run = function(ctx)
        return (read(cache_dir .. "/tab-history.json")[ctx.session_id] or {}).previous
    end,
}

-- Show a tab, on any server.
local function goto_tab(ctx, tab)
    local server = tab.server or "local"
    dbg("goto", ctx, tab.session_id .. " " .. tab.window_id .. " server=" .. server)
    if server == "local" and not ctx.server then
        rex.client.queue("session.select", { session_id = tab.session_id, window_id = tab.window_id })
        return
    end
    if not macos then
        rex.client.queue("session.select", { session_id = tab.session_id, window_id = tab.window_id })
        return
    end
    spawn("api", "call", "client.perform", rex.json.encode({
        client_id = ctx.client_id,
        action = "session.select",
        args = { session_id = tab.session_id, window_id = tab.window_id },
    }))
    if server == "local" then return end
    -- The app shows the tab, but the host still has the old active window.
    -- A click makes the host change it, a selection from a script does not.
    -- Tell the host, and remember the move until the snapshot shows it.
    spawn("-S", server, "api", "call", "-s", tab.session_id, "session.focus_window",
        rex.json.encode({ session_id = tab.session_id, window_id = tab.window_id }))
    local from
    for _, other in ipairs(nav_view() or {}) do
        if other.session_id == tab.session_id and other.active then from = other.window_id end
    end
    local pending = read(pending_path)
    pending[tab.session_id] = { window_id = tab.window_id, from = from, ts = os.time() }
    local file = assert(io.open(pending_path .. ".tmp", "w"))
    assert(file:write(assert(rex.json.encode(pending))))
    assert(file:close())
    assert(os.rename(pending_path .. ".tmp", pending_path))
end

rex.action{
    name = "last_tab",
    title = "Toggle Last-Used Tab",
    run = function(ctx)
        dbg("last_tab", ctx)
        if not ctx.server then
            -- A session on this machine: the history file the watcher keeps.
            local previous = (read(cache_dir .. "/tab-history.json")[ctx.session_id] or {}).previous
            local view = assert(rex.session.view{})
            for _, window in ipairs(view.windows or {}) do
                if window.window_id == previous then
                    goto_tab(ctx, { server = "local", session_id = ctx.session_id, window_id = previous })
                    return
                end
            end
            error("No previous open tab recorded. Select another tab first.", 0)
        end
        local tabs, history = nav_view()
        local entry = history and history[ctx.session_id]
        for _, tab in ipairs(tabs or {}) do
            if entry and tab.session_id == ctx.session_id and tab.window_id == entry.previous then
                goto_tab(ctx, tab)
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
        for _, tab in ipairs(history.previous and snapshot_tabs(ctx) or {}) do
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
        ensure_watchers()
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
    local tabs = snapshot_tabs(ctx)
    local current = current_index(tabs, ctx)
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
