-- Keep nav-<label>.json up to date for one server, from the events it sends.
-- A key press reads these files and never calls a host: a call to a host costs
-- a network round trip, which is too slow for a key press.
-- init.lua starts one copy per server, in the background:
--   rex [-S <label>] do nav-watch.lua label=<label>
local label = rex.args.label or "local"
local cache_dir = (os.getenv("XDG_CACHE_HOME") or os.getenv("HOME") .. "/.cache") .. "/rex"
local path = cache_dir .. "/nav-" .. label .. ".json"

-- Session events are only sent for sessions this script attached to.
local EVENTS = {
    "active_window_changed", "window_created", "window_closed",
    "block_created", "block_closed", "session_created", "session_destroyed",
}

local function read_history()
    local file = io.open(path, "r")
    if not file then return {} end
    local text = file:read("*a")
    file:close()
    local ok, data = pcall(rex.json.decode, text)
    return ok and type(data) == "table" and data.history or {}
end

-- The window that was active before the current one, for each session. This is
-- how "last tab" works: the app does not record it.
local history = read_history()
local tabs_of = {}   -- session_id -> list of tabs
local attached = {}  -- session_id -> true
local dirty = {}     -- session_id -> true, sessions to read again
local scheduled = false
local flush

local function schedule(delay)
    if scheduled then return end
    scheduled = true
    rex.after(delay or 0.3, function()
        scheduled = false
        local ok, err = pcall(flush)
        if not ok then print("flush failed: " .. tostring(err)) end
    end)
end

local function refresh(session_id)
    local res = rex.call("session.attach", { session_id = session_id })
    if not (res and res.view) then return false end
    attached[session_id] = true
    local blocks = {}
    local listed = rex.call("session.list_blocks", { session_id = session_id })
    for _, block in ipairs((listed and listed.blocks) or {}) do
        blocks[block.window_id] = blocks[block.window_id] or {}
        table.insert(blocks[block.window_id], block.block_id)
    end
    local view, tabs = res.view, {}
    for _, window in ipairs(view.windows or {}) do
        tabs[#tabs + 1] = {
            session_id = session_id,
            window_id = window.window_id,
            active = window.window_id == view.active_window_id,
            blocks = blocks[window.window_id] or {},
        }
    end
    tabs_of[session_id] = tabs
    local active = view.active_window_id
    local entry = history[session_id]
    if active and (not entry or entry.current ~= active) then
        history[session_id] = { current = active, previous = entry and entry.current or nil }
    end
    return true
end

flush = function()
    local list = rex.call("session.list")
    if not list then return end  -- no answer: leave "updated" alone, so readers see it is stale
    local order, present = {}, {}
    for _, session in ipairs(list.sessions or {}) do
        order[#order + 1] = session.session_id
        present[session.session_id] = true
        if not attached[session.session_id] then dirty[session.session_id] = true end
    end
    for session_id in pairs(tabs_of) do
        if not present[session_id] then
            tabs_of[session_id], history[session_id], attached[session_id] = nil, nil, nil
        end
    end
    for session_id in pairs(dirty) do
        if present[session_id] and refresh(session_id) then dirty[session_id] = nil end
        if not present[session_id] then dirty[session_id] = nil end
    end
    local tabs = {}
    for _, session_id in ipairs(order) do
        for _, tab in ipairs(tabs_of[session_id] or {}) do tabs[#tabs + 1] = tab end
    end
    local file = assert(io.open(path .. ".tmp", "w"))
    assert(file:write(assert(rex.json.encode({
        updated = os.time(), tabs = tabs, history = history,
    }))))
    assert(file:close())
    assert(os.rename(path .. ".tmp", path))
end

for _, name in ipairs(EVENTS) do
    rex.on(name, function(ctx)
        if ctx and ctx.session_id then dirty[ctx.session_id] = true end
        schedule(0.3)
    end)
end

assert(rex.call("session.attach_all", { event_scope = "session" }))
schedule(0)
-- Also the heartbeat: it shows readers that this script is alive, and it finds
-- sessions that were created or closed without an event.
rex.every(5, function() schedule(0) end)
