return {
    'seblyng/roslyn.nvim',
    cond = not vim.g.vscode,
    lazy = false,
    init = function()
        -- dotnet global tools are not on the PATH of every terminal or GUI app.
        local tools = vim.fn.expand('~/.dotnet/tools')
        if vim.fn.isdirectory(tools) == 1 then
            local separator = vim.fn.has('win32') == 1 and ';' or ':'
            vim.env.PATH = tools .. separator .. vim.env.PATH
        end
    end,
    opts = {},
}
