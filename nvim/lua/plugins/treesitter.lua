return {
    -- Highlight, edit, and navigate code
    'nvim-treesitter/nvim-treesitter',
    branch = 'main',
    lazy = false,
    build = ':TSUpdate',
    dependencies = {
        { 'nvim-treesitter/nvim-treesitter-textobjects', branch = 'main' },
    },
    config = function ()
        require('nvim-treesitter').setup()

        -- Add languages to be installed here that you want installed for treesitter
        require('nvim-treesitter').install({
            'c', 'cpp', 'c_sharp', 'go', 'python', 'rust', 'lua', 'tsx', 'javascript', 'typescript',
            'vimdoc', 'vim', 'bash', 'css', 'groovy', 'markdown', 'markdown_inline',
        })

        -- Enable highlighting, indentation and folding per-buffer via core Neovim
        -- treesitter (the 'main' branch no longer configures this itself, see
        -- `:h treesitter-highlight`, `:h treesitter-indent`, `:h treesitter-folds`)
        vim.api.nvim_create_autocmd('FileType', {
            group = vim.api.nvim_create_augroup('treesitter_attach', { clear = true }),
            callback = function(args)
                if pcall(vim.treesitter.start) then
                    vim.bo[args.buf].indentexpr = "v:lua.require'nvim-treesitter'.indentexpr()"
                end
            end,
        })

        require('nvim-treesitter-textobjects').setup({
            select = {
                lookahead = true, -- Automatically jump forward to textobj, similar to targets.vim
            },
            move = {
                set_jumps = true, -- whether to set jumps in the jumplist
            },
        })

        local function select_textobject(query_string)
            return function()
                require('nvim-treesitter-textobjects.select').select_textobject(query_string, 'textobjects')
            end
        end
        local function move(method, query_string)
            return function()
                require('nvim-treesitter-textobjects.move')[method](query_string, 'textobjects')
            end
        end

        -- You can use the capture groups defined in textobjects.scm
        vim.keymap.set({ 'x', 'o' }, 'aa', select_textobject('@parameter.outer'))
        vim.keymap.set({ 'x', 'o' }, 'ia', select_textobject('@parameter.inner'))
        vim.keymap.set({ 'x', 'o' }, 'af', select_textobject('@function.outer'))
        vim.keymap.set({ 'x', 'o' }, 'if', select_textobject('@function.inner'))
        vim.keymap.set({ 'x', 'o' }, 'ac', select_textobject('@class.outer'))
        vim.keymap.set({ 'x', 'o' }, 'ic', select_textobject('@class.inner'))

        vim.keymap.set({ 'n', 'x', 'o' }, ']m', move('goto_next_start', '@function.outer'))
        vim.keymap.set({ 'n', 'x', 'o' }, ']]', move('goto_next_start', '@class.outer'))
        vim.keymap.set({ 'n', 'x', 'o' }, ']M', move('goto_next_end', '@function.outer'))
        vim.keymap.set({ 'n', 'x', 'o' }, '][', move('goto_next_end', '@class.outer'))
        vim.keymap.set({ 'n', 'x', 'o' }, '[m', move('goto_previous_start', '@function.outer'))
        vim.keymap.set({ 'n', 'x', 'o' }, '[[', move('goto_previous_start', '@class.outer'))
        vim.keymap.set({ 'n', 'x', 'o' }, '[M', move('goto_previous_end', '@function.outer'))
        vim.keymap.set({ 'n', 'x', 'o' }, '[]', move('goto_previous_end', '@class.outer'))

        vim.keymap.set('n', '<leader>p', function()
            require('nvim-treesitter-textobjects.swap').swap_next('@parameter.inner')
        end)
        vim.keymap.set('n', '<leader>P', function()
            require('nvim-treesitter-textobjects.swap').swap_previous('@parameter.inner')
        end)

        vim.opt.foldmethod = 'expr'
        vim.opt.foldexpr = 'v:lua.vim.treesitter.foldexpr()'
        vim.opt.foldenable = false
        -- Diagnostic keymaps
        vim.keymap.set('n', '[d', vim.diagnostic.goto_prev, { desc = 'Go to previous diagnostic message' })
        vim.keymap.set('n', ']d', vim.diagnostic.goto_next, { desc = 'Go to next diagnostic message' })
        vim.keymap.set('n', '<leader>e', vim.diagnostic.open_float, { desc = 'Open floating diagnostic message' })
    end
}
