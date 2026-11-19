---@brief
---
--- https://github.com/Feel-ix-343/markdown-oxide
---
--- `markdown-oxide`, a PKM language server for Obsidian-style vaults.
--- Follows [[wikilinks]] with go-to-definition and lists backlinks with references.

return {
  cmd = { 'markdown-oxide' },
  filetypes = { 'markdown' },
  root_markers = { '.obsidian', '.moxide.toml', '.git' },
  -- markdown-oxide needs file watching to see notes created or renamed outside nvim
  capabilities = {
    workspace = {
      didChangeWatchedFiles = {
        dynamicRegistration = true,
      },
    },
  },
}
