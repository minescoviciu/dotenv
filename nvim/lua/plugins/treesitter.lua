return {
    -- Neovim 0.12 requires the rewritten Treesitter plugins.
    'nvim-treesitter/nvim-treesitter',
    branch = 'main',
    lazy = false,
    dependencies = {
        { 'nvim-treesitter/nvim-treesitter-textobjects', branch = 'main' },
    },
    build = ':TSUpdate',
    config = function()
        local textobject_maps = {}
        local function textobject_map(modes, key, callback, opts)
            textobject_maps[#textobject_maps + 1] = { modes, key, callback, opts }
        end
        local treesitter = require('nvim-treesitter')
        treesitter.setup({})
        treesitter.install({
            'c', 'cpp', 'c_sharp', 'go', 'python', 'rust', 'lua', 'tsx',
            'javascript', 'typescript', 'vimdoc', 'vim', 'bash', 'css', 'groovy',
            'markdown', 'markdown_inline',
        })

        local function attach(args)
            local buffer = args.buf
            local lang = vim.treesitter.language.get_lang(vim.bo[buffer].filetype)
            if not lang or #vim.api.nvim_get_runtime_file('parser/' .. lang .. '.*', false) == 0 then
                return
            end
            vim.treesitter.start(buffer, lang)
            if vim.treesitter.query.get(lang, 'indents') then
                vim.bo[buffer].indentexpr = "v:lua.require'nvim-treesitter'.indentexpr()"
            end
            -- Neovim now provides node selection directly.
            vim.keymap.set({ 'n', 'x' }, '<C-space>', function()
                vim.treesitter.select('parent')
            end, { buffer = buffer, desc = 'Expand node selection' })
            vim.keymap.set('x', '<C-s>', function()
                vim.treesitter.select('parent')
            end, { buffer = buffer, desc = 'Expand node selection' })
            vim.keymap.set('x', '<M-space>', function()
                vim.treesitter.select('child')
            end, { buffer = buffer, desc = 'Shrink node selection' })
            -- Buffer mappings take priority over built-in filetype navigation keys.
            for _, mapping in ipairs(textobject_maps) do
                vim.keymap.set(mapping[1], mapping[2], mapping[3],
                    vim.tbl_extend('force', mapping[4], { buffer = buffer }))
            end
        end
        vim.api.nvim_create_autocmd('FileType', {
            group = vim.api.nvim_create_augroup('treesitter_attach', { clear = true }),
            callback = attach,
        })

        require('nvim-treesitter-textobjects').setup({
            select = { lookahead = true },
            move = { set_jumps = true },
        })
        for key, query in pairs({
            aa = '@parameter.outer', ia = '@parameter.inner',
            af = '@function.outer', ['if'] = '@function.inner',
            ac = '@class.outer', ic = '@class.inner',
        }) do
            textobject_map({ 'x', 'o' }, key, function()
                require('nvim-treesitter-textobjects.select').select_textobject(query, 'textobjects')
            end, { desc = 'Select ' .. query })
        end
        for method, mappings in pairs({
            goto_next_start = { [']m'] = '@function.outer', [']]'] = '@class.outer' },
            goto_next_end = { [']M'] = '@function.outer', [']['] = '@class.outer' },
            goto_previous_start = { ['[m'] = '@function.outer', ['[['] = '@class.outer' },
            goto_previous_end = { ['[M'] = '@function.outer', ['[]'] = '@class.outer' },
        }) do
            for key, query in pairs(mappings) do
                textobject_map({ 'n', 'x', 'o' }, key, function()
                    require('nvim-treesitter-textobjects.move')[method](query, 'textobjects')
                end, { desc = method .. ' ' .. query })
            end
        end
        textobject_map('n', '<leader>p', function()
            require('nvim-treesitter-textobjects.swap').swap_next('@parameter.inner')
        end, { desc = 'Swap with next parameter' })
        textobject_map('n', '<leader>P', function()
            require('nvim-treesitter-textobjects.swap').swap_previous('@parameter.inner')
        end, { desc = 'Swap with previous parameter' })

        vim.opt.foldmethod = 'expr'
        vim.opt.foldexpr = 'v:lua.vim.treesitter.foldexpr()'
        vim.opt.foldenable = false
        vim.keymap.set('n', '[d', vim.diagnostic.goto_prev, { desc = 'Go to previous diagnostic message' })
        vim.keymap.set('n', ']d', vim.diagnostic.goto_next, { desc = 'Go to next diagnostic message' })
        vim.keymap.set('n', '<leader>e', vim.diagnostic.open_float, { desc = 'Open floating diagnostic message' })
    end,
}

