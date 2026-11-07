#!/bin/bash

set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
nvim_bin=/opt/homebrew/bin/nvim
if [[ ! -x "$nvim_bin" ]]; then
    nvim_bin=$(command -v nvim)
fi

# Unity arguments: $(ProjectPath) $(File) $(Line) $(Column)
# Run only an RPC client. Never start an editor or load the user's config here.
exec "$nvim_bin" --headless -u NONE -i NONE -n -l \
    "$script_dir/nvim/lua/unity-client.lua" "$@"
