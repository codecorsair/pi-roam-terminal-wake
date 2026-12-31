# Background watch

Status: accepted, 31 December 2026. Built. Extends [terminal-wake](terminal-wake-31DEC2026.md).

## Problem

Pi Roam's `open` tool shows the Terminals pane to everyone viewing the session, with no way to opt out. People who only want to be told about a long command have the pane pop up anyway.

## Decisions

- **`watch` without a window starts the command.** One call, and no new switch, which would change the stored switches' schema.
- **Start through the terminals plugin's `terminal-tools` contract**, copied into `terminals.ts`. Its `open` opens a terminal without showing it; showing is a separate step of the built-in tool.
- **Fail, don't hang.** A changed contract leaves the connection waiting forever, so it is given 10 s and then refused with a message.
- **The terminal tools' `open` switch still counts.** It is read through Pi Roam's agent tools interface, as a plugin may not register another's kind.
- **A card in the chat** opens the terminal, since the chip goes once the command is done.

## Consequences

The copy must match `own.ts` of the terminals plugin exactly. `test/e2e.test.ts` runs a background command and fails when a Pi Roam update changes it.
