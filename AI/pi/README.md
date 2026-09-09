# pi

Config for the [pi coding agent](https://pi.dev), linked into `~/.pi/agent` by
`init.sh`.

## What is here

| Path | Linked to | Holds |
| --- | --- | --- |
| `settings.json` | `~/.pi/agent/settings.json` | models, theme, keybindings for cycling, packages |
| `keybindings.json` | `~/.pi/agent/keybindings.json` | fork, tree and resume, which ship unbound |
| `extensions/` | `~/.pi/agent/extensions` | our extensions, plus the vendored `subagent/` |
| `themes/mocha.json` | `~/.pi/agent/themes` | pi's dark theme with the code fence hidden |
| `agents/` | `~/.pi/agent/agents` | subagent definitions, one model each |
| `../AGENTS.md` | `~/.pi/agent/AGENTS.md` | the shared rules |

`auth.json`, `models-store.json` and `sessions/` stay in `~/.pi/agent` and are
never tracked. pi writes `lastChangelogVersion` and the startup model into
`settings.json`, so that file changes on its own from time to time.

## On a new clone

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
./init.sh                 # from the repo root, links every path above
pi                        # then /login
```

pi clones or installs any package listed in `settings.json` when it starts. To
do it now instead, or after an offline start:

```bash
pi update --extensions    # reconcile every package in settings
pi list                   # what is installed
```

Installed packages:

- `npm:pi-web-extension` -- the `websearch` and `webfetch` tools, keyless

`pi install <source>` adds a package to `settings.json`, which means the repo
records it. `pi remove <source>` takes it out again.

## Working on the extensions

The types are a devDependency, needed for the editor and for `tsc` only. pi
loads TypeScript through jiti, so nothing is built.

```bash
cd AI/pi && npm install   # once per clone
npx tsc --noEmit          # after every change
```

`/reload` in pi applies an extension, a keybinding or an agent change without
restarting. A `settings.json` change needs a new pi.

## Note on nvm

`pi` installs into the active node version's tree, and pi keeps itself updated
from there. After `nvm install --lts`, carry it over:

```bash
nvm install --lts --reinstall-packages-from=current
```
