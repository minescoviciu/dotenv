return {
    cond=not vim.g.vscode,
    'MeanderingProgrammer/render-markdown.nvim',
    dependencies = { 'nvim-treesitter/nvim-treesitter', 'nvim-tree/nvim-web-devicons' }, -- if you prefer nvim-web-devicons
    ---@module 'render-markdown'
    ---@type render.md.UserConfig
    opts = {
        file_types = { "markdown", "codecompanion"},
        heading = {
            sign = false,
            position = 'inline',
            width = 'block',
            left_pad = 1,
            right_pad = 2,
            border = true,
        },
        code = {
            sign = false,
            width = 'block',
            min_width = 60,
            left_pad = 2,
            right_pad = 2,
            border = 'thin',
        },
        pipe_table = { preset = 'round' },
        quote = { icon = '▋' },
        bullet = { icons = { '•', '◦', '▪', '▫' } },
        indent = { enabled = true, skip_heading = true },
    },
    ft = { "markdown", "codecompanion"}
}
