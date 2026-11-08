local M = {}
local project, address
local module_path = vim.uv.fs_realpath(debug.getinfo(1, 'S').source:sub(2))

local function focus_rex()
    -- Use the editor's Rex context, not the Unity launcher's environment.
    local session, block = vim.env.REX_SESSION, vim.env.REX_BLOCK
    if not session or not block then return end
    local rex = vim.fn.exepath('rex')
    if rex == '' then
        vim.notify('Unity opened the file, but the Rex CLI is not on Neovim\'s PATH.', vim.log.levels.WARN)
        return
    end
    local script = vim.fs.normalize(vim.fs.dirname(module_path) .. '/../../rex/focus-editor.lua')
    vim.system({ rex, '--autostart=false', '--timeout', '3s', 'do', script,
        '-s', session, '-b', block, 'activate=' .. tostring(vim.fn.has('mac') == 1) },
        { text = true, timeout = 10000 }, vim.schedule_wrap(function(result)
            if result.code ~= 0 then
                local message = result.stderr or ''
                if message == '' then message = result.stdout or '' end
                vim.notify('Unity opened the file, but Rex focus failed:\n'
                    .. vim.trim(message), vim.log.levels.WARN)
            end
        end))
end

local function project_root(path)
    if not path or path == '' then return end
    local root = vim.fs.root(path, 'ProjectSettings')
    if root and vim.fn.filereadable(root .. '/ProjectSettings/ProjectVersion.txt') == 1 then
        return vim.uv.fs_realpath(root)
    end
end

local function socket_directory()
    return '/tmp/unity-nvim-' .. vim.uv.getuid()
end

local function socket_prefix(root)
    return socket_directory() .. '/' .. vim.fn.sha256(root):sub(1, 16) .. '-'
end

local function connect(root, before)
    local sockets = vim.fn.glob(socket_prefix(root) .. '*.sock', false, true)
    table.sort(sockets)
    for _, socket in ipairs(sockets) do
        if not before or socket < before then
            local ok, channel = pcall(vim.fn.sockconnect, 'pipe', socket, { rpc = true })
            if ok and channel > 0 then return channel end
        end
    end
end

local function unregister()
    if address then vim.fn.serverstop(address) end
    project, address = nil, nil
    vim.g.unity_nvim_project = nil
    vim.g.unity_nvim_socket = nil
end

function M.register()
    local root = project_root(vim.fn.getcwd())
    if not root and vim.bo.buftype == '' then
        root = project_root(vim.api.nvim_buf_get_name(0))
    end
    if root == project then return end
    unregister()
    if not root then return end

    vim.fn.mkdir(socket_directory(), 'p', 448) -- 0700
    -- A unique address avoids reusing a dead socket or taking another editor's socket.
    -- The timestamp keeps the first registered instance ahead of any later ones.
    local socket = socket_prefix(root) .. string.format('%020.0f', vim.uv.hrtime())
        .. '-' .. vim.uv.os_getpid() .. '.sock'
    address = vim.fn.serverstart(socket)
    project = root
    vim.g.unity_nvim_project = project
    vim.g.unity_nvim_socket = address

    local channel = connect(root, address)
    if channel then
        vim.fn.chanclose(channel)
        vim.schedule(function()
            vim.notify('Unity targets an earlier Neovim instance for this project. '
                .. 'This instance will take over when it closes.', vim.log.levels.INFO)
        end)
    end
end

function M.open(root, file, line, column)
    assert(root == project, 'This Neovim instance is no longer registered for the Unity project.')
    vim.cmd.stopinsert()
    if not file or file == '' then
        focus_rex()
        return true
    end
    vim.api.nvim_cmd({ cmd = 'edit', args = { file }, magic = { file = false, bar = false } }, {})
    local buffer = vim.api.nvim_get_current_buf()
    -- Run after BufReadPost restores the last saved cursor position.
    vim.schedule(function()
        if vim.api.nvim_get_current_buf() ~= buffer then return end
        local row = math.min(math.max(1, math.floor(tonumber(line) or 1)), vim.api.nvim_buf_line_count(buffer))
        local text = vim.api.nvim_buf_get_lines(buffer, row - 1, row, false)[1]
        local col = math.max(0, math.floor(tonumber(column) or 1) - 1)
        local byte = vim.str_byteindex(text, 'utf-16', col, false)
        vim.api.nvim_win_set_cursor(0, { row, byte })
        vim.cmd.normal({ 'zz', bang = true })
    end)
    focus_rex()
    return true
end

local function alert(message)
    io.stderr:write(message .. '\n')
    if vim.fn.has('mac') == 1 and vim.fn.executable('osascript') == 1 then
        -- Pass the message as data so paths cannot become AppleScript code.
        local script = [[on run argv
display alert "Unity / Neovim" message (item 1 of argv) as warning buttons {"OK"} default button "OK"
end run]]
        vim.system({ 'osascript', '-e', script, message }):wait()
    end
    vim.cmd('cquit 1')
end

function M.client(args)
    local root = project_root(args[1])
    if not root then
        return alert('Could not find a Unity project at: ' .. (args[1] or '(no project path)'))
    end
    local channel = connect(root)
    if not channel then
        return alert('Open Neovim inside this Unity project first:\n\n' .. root)
    end
    local ok, result = pcall(function()
        -- Let the editor finish leaving Insert/Visual/Terminal/command-line mode
        -- before opening the file, so mode changes cannot move the new cursor.
        vim.rpcrequest(channel, 'nvim_input', '<C-\\><C-N>')
        assert(vim.wait(1000, function()
            local mode = vim.rpcrequest(channel, 'nvim_get_mode')
            return mode.mode == 'n' and not mode.blocking
        end, 10), 'Neovim is busy. Return to Normal mode and try again.')
        return vim.rpcrequest(channel, 'nvim_exec_lua', 'return require("unity").open(...)',
            { root, args[2] or '', args[3] or '1', args[4] or '1' })
    end)
    vim.fn.chanclose(channel)
    if not ok or result ~= true then
        return alert('Could not open the Unity file in Neovim:\n\n' .. tostring(result))
    end
end

function M.setup()
    local group = vim.api.nvim_create_augroup('unity_nvim', { clear = true })
    vim.api.nvim_create_autocmd({ 'VimEnter', 'DirChanged', 'BufEnter' }, {
        group = group,
        callback = function()
            local ok, err = pcall(M.register)
            if not ok then vim.notify('Unity listener: ' .. err, vim.log.levels.ERROR) end
        end,
    })
    vim.api.nvim_create_autocmd('VimLeavePre', { group = group, callback = unregister })
end

return M
