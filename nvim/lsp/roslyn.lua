local dotnet_env
for _, prefix in ipairs({ '/opt/homebrew', '/usr/local' }) do
    local root = prefix .. '/opt/dotnet/libexec'
    if vim.fn.executable(root .. '/dotnet') == 1 then
        -- Use Homebrew's SDK even when a GUI app inherits an older dotnet PATH.
        dotnet_env = {
            DOTNET_ROOT = root,
            PATH = root .. ':' .. vim.env.PATH,
        }
        break
    end
end

return {
    cmd_env = dotnet_env,
    capabilities = require('blink.cmp').get_lsp_capabilities(),
}
