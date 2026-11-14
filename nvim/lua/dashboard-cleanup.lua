local M = {}

function M.setup()
    local group = vim.api.nvim_create_augroup('snacks_dashboard_cleanup', { clear = true })
    vim.api.nvim_create_autocmd('User', {
        group = group,
        pattern = 'SnacksDashboardOpened',
        callback = function(event)
            -- Snacks can run its ungrouped cleanup on both BufDelete and BufWipeout.
            -- Keep it one-shot until https://github.com/folke/snacks.nvim/pull/2917 lands.
            for _, autocmd in ipairs(vim.api.nvim_get_autocmds({ buffer = event.buf, event = 'BufDelete' })) do
                local callback = autocmd.callback
                local source = type(callback) == 'function' and debug.getinfo(callback, 'S').source or ''
                if source:match('/snacks/dashboard%.lua$') then
                    vim.api.nvim_del_autocmd(autocmd.id)
                    vim.api.nvim_create_autocmd({ 'BufDelete', 'BufWipeout' }, {
                        group = group,
                        buffer = event.buf,
                        once = true,
                        callback = function(args)
                            local ok, err = pcall(callback, args)
                            -- Separate dashboard instances can also share the deleted group.
                            if not ok and not tostring(err):find('E367: No such group', 1, true) then
                                error(err)
                            end
                        end,
                    })
                end
            end
        end,
    })
end

return M
