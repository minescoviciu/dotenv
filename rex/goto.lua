-- Show a tab in the app, on any server. init.lua writes the target to
-- goto.json and runs this with: rex do goto.lua
-- 1. The app selects the session and the window. It finds a session on any
--    server, which a queued session.select from an action does not.
-- 2. The tab's own server then makes that window the active one. A click does
--    this on its own, but a selection from a script does not. Without it the
--    server keeps the old tab as the current one and as the tab history.
local cache_dir = (os.getenv("XDG_CACHE_HOME") or os.getenv("HOME") .. "/.cache") .. "/rex"
local file = assert(io.open(cache_dir .. "/goto.json", "r"))
local target = assert(rex.json.decode(file:read("*a")))
file:close()

local res, err = rex.call("client.perform", {
    client_id = target.client_id,
    action = "session.select",
    args = { session_id = target.session_id, window_id = target.window_id },
})
if not res then error("session.select: " .. tostring(err), 0) end

local api = rex
if target.server and target.server ~= "local" then api = rex.server(target.server) end
local attached, attach_err = api.call("session.attach", { session_id = target.session_id })
if not attached then error("session.attach: " .. tostring(attach_err), 0) end
local focused, focus_err = api.call("session.focus_window", {
    session_id = target.session_id, window_id = target.window_id,
})
if not focused then error("session.focus_window: " .. tostring(focus_err), 0) end
