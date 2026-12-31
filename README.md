# Terminal Wake

Wakes a Pi Roam session's agent when a command in a terminal finishes, goes silent or times out. A chip by the composer lists the watched commands.

The agent starts a command with the terminal tools, then calls `watch` on its window. Only the main agent is woken.

Decisions: [docs/adr/terminal-wake-31DEC2026.md](docs/adr/terminal-wake-31DEC2026.md).

## Develop

```sh
npm install --ignore-scripts
npm run check
npm test
```
