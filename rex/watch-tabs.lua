-- Run once in the background with: rex do watch-tabs.lua --all
local cache_dir = (os.getenv("XDG_CACHE_HOME") or os.getenv("HOME") .. "/.cache") .. "/rex"
local result = assert(rex.exec({ "/bin/mkdir", "-p", cache_dir }))
assert(result.ok, result.stderr)
local path = cache_dir .. "/tab-history.json"
local tabs = {}
local order = {}

local function forget(id)
    tabs[id] = nil
    for index, session_id in ipairs(order) do
        if session_id == id then
            table.remove(order, index)
            return
        end
    end
end

local function remember(id, tab)
    forget(id)
    table.insert(order, id)
    tabs[id] = tab
    -- Two tab IDs per session, at most 64 sessions.
    if #order > 64 then forget(order[1]) end
end

local function save()
    local file = assert(io.open(path .. ".tmp", "w"))
    assert(file:write(assert(rex.json.encode(tabs))))
    assert(file:close())
    assert(os.rename(path .. ".tmp", path))
end

rex.on("active_window_changed", function(ctx, ev)
    local tab = tabs[ctx.session_id] or {}
    if tab.current == ev.window_id then return end
    tab.previous, tab.current = tab.current, ev.window_id
    remember(ctx.session_id, tab)
    save()
end)

rex.on("session_destroyed", function(_, ev)
    forget(ev.session_id)
    save()
end)

-- Seed each session's current tab so the first click records the tab left.
local sessions = assert(rex.call("session.attach_all", { event_scope = "session" })).sessions
for _, session in ipairs(sessions or {}) do
    local view = rex.session.view{ session_id = session.session_id }
    if view then remember(session.session_id, { current = view.active_window_id }) end
end
save()
