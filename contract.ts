// The plugin's names: its tool switches, the watcher a session's worker calls, and the watches a page shows.

import {
	int,
	listOf,
	method,
	obj,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	ThingId,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { wakePlugin } from "./plugin.ts";

export { wakePlugin } from "./plugin.ts";
export const SWITCHES = ["watch"] as const;
export const WakeToolsKind = wakePlugin.thing("tools", toolSwitches(SWITCHES, "Terminal Wake"));

/** How much of a command is kept to show people and to name it in the wake message. */
export const COMMAND_LABEL_CHARS = 200;

/** `command`, cut to what is kept of it. */
export const commandLabel = (command: string) =>
	command.length <= COMMAND_LABEL_CHARS ? command : `${command.slice(0, COMMAND_LABEL_CHARS - 1)}…`;

/** What the agent says about a watch. */
export const WatchInput = {
	window: int({ min: 1 }),
	command: str({ min: 1, max: COMMAND_LABEL_CHARS }),
	idle: opt(int({ min: 5, max: 86_400 })),
	timeout: opt(int({ min: 5, max: 86_400 })),
};

export const Watcher = wakePlugin.remote("watcher", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { watch: method(obj({ ...WatchInput, machine: ThingId }), obj({})) },
});

/** A watched command as the page lists it. `id` is the machine's id of its terminal. */
export const WatchRow = obj({
	id: str(),
	terminal: TerminalId,
	command: str(),
	startedAt: int(),
	/** When its output stopped, while it counts as quiet; 0 while it isn't. */
	quietSince: int(),
});

export type WatchRow = Static<typeof WatchRow>;

export const SessionWatches = wakePlugin.remote("session-watches", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { watches: listOf(WatchRow) },
	methods: {
		/** Kills the watched terminal and its command, and tells the agent a person did. */
		stop: method(obj({ id: str() })),
	},
});
