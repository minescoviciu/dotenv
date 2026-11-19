-- Center a markdown buffer at a fixed text width, like a web page.
-- Blank windows ("pads") fill the space on the left and right. They appear only
-- when the markdown buffer is the only normal window in the tab.
local M = {}

local TEXT_WIDTH = 100 -- text columns, without the number and sign columns
local MIN_PAD = 4 -- below this pad width the screen is too narrow to center

local function is_pad(win)
    return vim.w[win].markdown_center_pad ~= nil
end

local function pads(tab)
    return vim.tbl_filter(is_pad, vim.api.nvim_tabpage_list_wins(tab))
end

local function normal_wins(tab)
    return vim.tbl_filter(function(win)
        return not is_pad(win) and vim.api.nvim_win_get_config(win).relative == ""
    end, vim.api.nvim_tabpage_list_wins(tab))
end

-- the separator to the right of a window belongs to that window: blank it on the main window
local function hide_separator(win)
    local fillchars = vim.tbl_filter(function(item)
        return not item:match("^vert:")
    end, vim.split(vim.wo[win].fillchars, ",", { trimempty = true }))
    table.insert(fillchars, "vert: ")
    vim.api.nvim_set_option_value("fillchars", table.concat(fillchars, ","), { win = win, scope = "local" })
end

local function close_pads(tab)
    for _, win in ipairs(pads(tab)) do
        pcall(vim.api.nvim_win_close, win, true)
    end
    for _, win in ipairs(vim.api.nvim_tabpage_list_wins(tab)) do
        if is_pad(win) then
            -- the pad is the last window of nvim and cannot close: make it a normal empty window
            vim.w[win].markdown_center_pad = nil
            vim.api.nvim_win_call(win, function()
                vim.cmd("enew")
                vim.cmd("setlocal number< relativenumber< signcolumn< statuscolumn< foldcolumn< list< fillchars< winfixwidth< cursorline<")
            end)
        elseif vim.api.nvim_get_option_value("fillchars", { win = win, scope = "local" }):find("vert: ", 1, true) then
            -- the main window, and any split made from it, which copies its local options
            vim.api.nvim_win_call(win, function()
                vim.cmd("setlocal fillchars<")
            end)
        end
    end
end

local function open_pad(main, side)
    local buf = vim.api.nvim_create_buf(false, true)
    vim.bo[buf].bufhidden = "wipe"
    vim.bo[buf].modifiable = false
    vim.bo[buf].filetype = "markdown_center_pad"
    local win = vim.api.nvim_open_win(buf, false, { split = side, win = main, style = "minimal" })
    vim.w[win].markdown_center_pad = side
    vim.wo[win].winfixwidth = true
    vim.wo[win].statuscolumn = ""
    vim.wo[win].fillchars = "eob: ,vert: "
    return win
end

local function update()
    local tab = vim.api.nvim_get_current_tabpage()
    local wins = normal_wins(tab)
    local main = #wins == 1 and wins[1] or nil
    local buf = main and vim.api.nvim_win_get_buf(main)
    local markdown = buf and vim.bo[buf].filetype == "markdown" and vim.bo[buf].buftype == "" and not vim.wo[main].diff

    local width = main and TEXT_WIDTH + vim.fn.getwininfo(main)[1].textoff or 0
    local left = math.floor((vim.o.columns - width - 2) / 2) -- 2 separator columns
    local right = vim.o.columns - width - 2 - left
    if not markdown or left < MIN_PAD then
        if #pads(tab) > 0 then
            close_pads(tab)
        end
        return
    end

    local current = pads(tab)
    if #current ~= 2 then
        close_pads(tab)
        current = { open_pad(main, "left"), open_pad(main, "right") }
        hide_separator(main)
    end
    for _, win in ipairs(current) do
        vim.api.nvim_win_set_width(win, vim.w[win].markdown_center_pad == "left" and left or right)
    end
end

-- many events fire for one layout change (and update itself causes some): run once after them
local pending = false
local function schedule_update()
    if pending then
        return
    end
    pending = true
    vim.schedule(function()
        pending = false
        update()
    end)
end

function M.setup()
    local group = vim.api.nvim_create_augroup("markdown_center", { clear = true })
    vim.api.nvim_create_autocmd({ "BufWinEnter", "FileType", "WinNew", "WinClosed", "VimResized", "TabEnter" }, {
        group = group,
        callback = schedule_update,
    })
    -- pads never keep the focus
    vim.api.nvim_create_autocmd("WinEnter", {
        group = group,
        callback = function()
            if is_pad(vim.api.nvim_get_current_win()) then
                vim.schedule(function()
                    local main = normal_wins(0)[1]
                    if main then
                        vim.api.nvim_set_current_win(main)
                    end
                end)
            end
        end,
    })
    -- close the pads first, so :q on the main window quits instead of leaving the pads
    vim.api.nvim_create_autocmd("QuitPre", {
        group = group,
        callback = function()
            local wins = normal_wins(0)
            if #wins == 1 and wins[1] == vim.api.nvim_get_current_win() then
                close_pads(0)
            end
        end,
    })
end

return M
