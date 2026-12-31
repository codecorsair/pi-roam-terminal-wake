# Terminal Wake for Pi Roam

Start a long command and let your agent stop working until there is something to see. Terminal Wake wakes the session's agent when a command in a terminal finishes, goes silent or times out. A chip below the composer lists what is being watched: open a command's terminal, or stop it.

## Install

Requires Pi Roam 1.10 or later in the 1.x series. On the Roam host:

```sh
pi-roam plugin install npm:@jbcode/pi-roam-terminal-wake
```

You can also paste `npm:@jbcode/pi-roam-terminal-wake` into **Add plugin** on Roam's Plugins page.

## Try it

> Run the tests in a terminal, watch them, and tell me when they are done.

## How it works

The agent starts a command with Pi Roam's terminal tools, then calls `watch` on the terminal:

- **Finished:** the shell prompt returned, or the terminal exited (with its exit code).
- **Silent:** nothing printed for 5 minutes, or the time the agent asked for. Said once.
- **Timed out:** still running after a time the agent asked for. Said once.
- **Closed or stopped:** the terminal was closed, or a person pressed Stop.

A wake carries the last 30 lines of output. Watches survive a server restart.

## Limits

- Only the session's main agent is woken.
- A command the shell runs itself (`read`, `wait`, a sourced script) looks finished; run it through `bash -c`.
- On Windows only a terminal's exit is seen.
- It relies on how Pi Roam's terminals plugin names its terminals, which is not a public API: a Pi Roam update can break it.

Manage agent access under **Settings → Agent tools → Terminal Wake**.

## Develop

```sh
npm install --ignore-scripts
npm test
bash scripts/check.sh /tmp/terminal-wake-pack
```

Decisions: [docs/adr/terminal-wake-31DEC2026.md](docs/adr/terminal-wake-31DEC2026.md). Releases: [docs/releasing.md](docs/releasing.md).
