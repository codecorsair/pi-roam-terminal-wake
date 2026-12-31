# Terminal Wake

Status: accepted, 31 December 2026. Built. Extended by [background-watch](background-watch-31DEC2026.md): `watch` can also start the command.

## Problem

Pi Roam's agents can run commands in terminals, but nothing wakes an agent when a command finishes. It has to block or poll.

## Decisions

- **A plugin that only adds the wake.** Terminals stay Pi Roam's own. The plugin follows one as an extra reader and sends the session's agent a message.
- **Not a skill.** A skill could have a subagent wait on the terminal and report. That costs model calls per wait, depends on agents following instructions, and relies on long waits that were never tested.
- **One `watch` tool** on a terminal window, called after starting the command. The agent passes the command's text so people can see what is watched.
- **Done** means the shell prompt returned or the terminal exited. An exit code is reported only when the terminal exits.
- **Pass or fail is the agent's call**, read from the last output. No markers are added to commands.
- **Silence and timeout** wake the agent once each, and the watch continues until the command is done.
- **Stop** kills the terminal and its command at once and tells the agent a person did, so it does not wait forever. It needs the same machine access as typing in the terminal. While its machine can't be connected to, Stop fails and the watch stays; a removed machine's watch is cleared without killing.
- **A wake is retried until the session takes it.** A watch is removed only after that.
- **Archived or removed sessions drop their watches.**
- **The machine rule holds.** Watching needs the agents' Work on the machine, and output is left out once that is withdrawn.
- **Only the main agent is woken.** Subagents come later.
- **A chip by the composer** lists watched commands with elapsed time. It opens the terminal and can stop it.
- **Watches survive** a server restart and a plugin apply.

## Consequences

The prompt counts as back when the shell is in front of the terminal. A command the shell runs itself (a builtin, a sourced script) looks finished, and on Windows only an exit is seen.

The plugin finds terminals through names internal to Pi Roam's terminals plugin: the kept terminals' scope `pi.terminals.kept:<pi>` and the `owner` and `number` fields of their tag. A Pi Roam update can break this, so `test/e2e.test.ts` covers it.

The end-to-end test cannot see the wake message itself: the test harness runs its own worker, which messages from server code do not reach. It checks that the watch is cleared, which happens only after the message was accepted.
