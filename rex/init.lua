local config_dir = os.getenv("XDG_CONFIG_HOME") or os.getenv("HOME") .. "/.config"
local cache_dir = (os.getenv("XDG_CACHE_HOME") or os.getenv("HOME") .. "/.cache") .. "/rex"
local watcher = config_dir .. "/rex/watch-tabs.lua"
local rex_bin = os.getenv("HOME") .. "/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"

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

rex.action{
    name = "last_tab",
    title = "Toggle Last-Used Tab",
    run = function(ctx)
        local history = read(cache_dir .. "/tab-history.json")[ctx.session_id] or {}
        local view = assert(rex.session.view{})
        for _, window in ipairs(view.windows or {}) do
            if window.window_id == history.previous then
                rex.client.queue("session.select", {
                    session_id = ctx.session_id,
                    window_id = window.window_id,
                })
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
