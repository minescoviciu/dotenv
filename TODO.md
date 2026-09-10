# TODO

## Serve the HTML an agent writes, so a browser outside the SSH host can open it

The `show-me` skill (`AI/skills/show-me/SKILL.md`) writes a focused HTML file
for anything too dense for Mermaid. Its upstream version then ran
`Bash(open <file>)`, which is wrong twice here: `open` is macOS, and the session
usually runs on a remote host, so a viewer on that host shows nothing. The line
is removed; the skill now reports the path and stops.

What is needed instead: one command that serves the file and prints a URL that
works from the laptop.

Decide first:

- **Port forwarding or a bound port.** `ssh -L` from the laptop is the safe one
  and needs nothing on the host, but the tunnel has to exist before the URL is
  useful. Binding to `0.0.0.0` needs no tunnel and exposes the port to the
  network.
- **One file or a directory.** A single file per call is simplest. A directory
  under a fixed root (`/tmp/show-me/`, say) lets several pages stay reachable.
- **Lifetime.** A server per file that exits on its own, or one long-lived
  server that serves whatever the directory holds.
- **Who starts it.** A script in `scripts/` the user runs, a tmux popup, or a pi
  extension that starts it and returns the URL to the model.

Sketch of the smallest version:

```bash
# scripts/show-me-serve.sh <file>
# copies the file into /tmp/show-me/, starts `python3 -m http.server` on a fixed
# port if it is not already running, prints http://<host>:<port>/<name>
```

Then the skill's last step becomes "run `show-me-serve.sh <file>` and give the
user the URL", and the same script serves the decks from
`AI/skills/presentation-deck` and `presentation-document`, which have the same
problem.

Open question: whether the port should be reachable from the laptop directly, or
only through an `ssh -L` line kept in `~/.ssh/config`.

## tmux_bash, for long-running jobs only

A first attempt ran every command in a pane and was dropped: too much churn for
`cat` and `git status`, and a pane per call is noise. The idea worth keeping is
narrower.

Use it only for a process that outlives the tool call -- a dev server, a
watcher, a long build the agent starts and then wants to keep talking about.
For those, a pane is the right home: the process keeps running when the call
returns, and the output stays readable.

Shape to try:

- The pane opens beside the pi pane, placed by the rule in
  `scripts/pi-side-input.sh` (shape first, column floors as a guard), so a
  server sits next to the conversation about it.
- The tool returns at once with the pane id and the log path, rather than
  waiting for a process that never exits.
- A second tool, or an argument, reads the log since the last read, so the agent
  can check on the server without re-running it.
- Stopping it is explicit: a `stop` argument, or the user pressing Ctrl+C in the
  pane. Nothing kills a server behind the user's back.

Keep the plain `bash` tool for everything else. The mistake the first time was
routing all commands through tmux.
