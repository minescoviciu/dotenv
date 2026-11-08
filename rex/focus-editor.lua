local session = assert(os.getenv('REX_SESSION'), 'Neovim was not started in a Rex session.')
local block = assert(os.getenv('REX_BLOCK'), 'Neovim was not started in a Rex pane.')
local target = { session_id = session, block_id = block }
local description = assert(rex.call('session.describe_block', target)).block
assert(description.window_id, 'The Neovim pane is no longer in a Rex tab.')

-- Select the app's session and tab before focusing the exact pane on the server.
-- A Remote Control refusal stops here, before changing focus or activating Rex.
rex.client.queue('session.select', {
    session_id = session,
    window_id = description.window_id,
})
assert(rex.call('session.focus_block', target))

if rex.args.activate then
    local result = assert(rex.exec({ '/usr/bin/open', '-b', 'com.superlogical.rex' }))
    assert(result.code == 0, 'Could not bring the Rex app to the front.')
end
