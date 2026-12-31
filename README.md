# Terminal Wake

Start a long command and let your agent stop working until there is something to see. Terminal Wake runs the command in a terminal without opening the Terminals pane, and wakes the session's agent when it finishes, goes silent or times out. A chip below the composer lists what is being watched: open a command's terminal, or stop it.

## Install

Requires Pi Roam 1.10 or later in the 1.x series. On the Roam host:

```sh
pi-roam plugin install npm:@jbcode/pi-roam-terminal-wake
```

You can also paste `npm:@jbcode/pi-roam-terminal-wake` into **Add plugin** on Roam's Plugins page.

## Try it

> Run the tests in the background and tell me when they are done.

## How it works

The agent calls `watch` in one of two ways:

- **With a command:** it runs in a new terminal in the background. The pane stays closed, and a card in the chat opens the terminal, also after the command finished.
- **With a command and a terminal window:** it watches what the agent already typed there with Pi Roam's terminal tools.

Then the agent ends its turn, and is woken on these events:

- **Finished:** the shell prompt returned, or the terminal exited (with its exit code).
- **Silent:** nothing printed for 5 minutes, or the time the agent asked for. Said once.
- **Timed out:** still running after a time the agent asked for. Said once.
- **Closed or stopped:** the terminal was closed, or a person pressed Stop.

A wake carries the last 30 lines of output. Watches survive a server restart.

## Access

Manage agent access under **Settings → Agent tools → Terminal Wake**. Running in the background also needs **Terminal tools → open** to be on, and the agents' Work on the machine. Pi Roam's limit of 8 running agent terminals per session applies.

## Limits

- Only the session's main agent is woken.
- A command the shell runs itself (`read`, `wait`, a sourced script) looks finished; run it through `bash -c`.
- On Windows only a terminal's exit is seen.
- It relies on internals of Pi Roam's terminals plugin that are not a public API, so a Pi Roam update can break it:
  - Watching depends on how terminals are named.
  - Running in the background depends on a copy of the plugin's contract, tested with Pi Roam 1.12 (1.11 has the same one). Where it differs, `watch` without a window fails with a message, and watching a window still works.

## Develop

```sh
npm install --ignore-scripts
npm test
bash scripts/check.sh /tmp/terminal-wake-pack
```

Decisions: [docs/adr/terminal-wake-31DEC2026.md](docs/adr/terminal-wake-31DEC2026.md), [docs/adr/background-watch-31DEC2026.md](docs/adr/background-watch-31DEC2026.md). Releases: [docs/releasing.md](docs/releasing.md).
