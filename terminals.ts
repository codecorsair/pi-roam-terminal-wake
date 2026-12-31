// A verbatim copy of the terminals plugin's own `terminal-tools` remote (its `own.ts`), which it does not
// export. It must match exactly, or the connection never comes (`worker.ts` gives up after a while).
// The built-in open tool also shows the pane; calling this alone does not.

import {
	arr,
	bool,
	int,
	lit,
	method,
	obj,
	oneOf,
	opt,
	plugin,
	Server,
	SessionId,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { Location, LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";

const TerminalName = str({ min: 1, max: 60, pattern: "^[^\\n\\r]+$" });

const TerminalWait = union([
	obj({ until: lit("quiet"), quietMs: opt(int({ min: 50, max: 60_000 })), timeoutMs: int({ min: 0, max: 120_000 }) }),
	obj({ until: lit("exit"), timeoutMs: int({ min: 0, max: 120_000 }) }),
	obj({
		until: lit("match"),
		pattern: str({ min: 1, max: 1000 }),
		ignoreCase: bool(),
		timeoutMs: int({ min: 0, max: 120_000 }),
	}),
]);

const Waited = oneOf("quiet", "exit", "match", "timeout", "closed");

const WINDOW = {
	window: int({ min: 1 }),
	terminal: TerminalId,
	running: bool(),
	foreground: opt(str()),
	foregroundUnknown: opt(lit(true)),
	exitCode: opt(int()),
};

const ToolRead = obj({
	...WINDOW,
	output: str(),
	screen: bool(),
	skipped: int({ min: 0 }),
	waited: opt(Waited),
});

const OutputOffset = int({ min: 0 });

const CallKey = str({ min: 1, max: 200 });

const WindowName = union([int({ min: 1 }), TerminalName]);

const WindowTarget = union([
	obj({ kind: lit("window"), window: WindowName }),
	obj({ kind: lit("terminal"), terminal: TerminalId }),
]);

export const TerminalTools = plugin("pi.terminals").remote("terminal-tools", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		list: method(
			obj({}),
			obj({ windows: arr(obj({ ...WINDOW, name: str(), location: Location, opener: oneOf("person", "agent") })) }),
		),
		open: method(
			obj({
				key: CallKey,
				location: LocationInput,
				name: opt(TerminalName),
				command: opt(str({ max: 64 * 1024 })),
				wait: opt(TerminalWait),
			}),
			ToolRead,
		),
		send: method(
			obj({
				key: CallKey,
				target: WindowTarget,
				keys: arr(str({ max: 64 * 1024 })),
				from: opt(OutputOffset),
				wait: opt(TerminalWait),
			}),
			ToolRead,
		),
		read: method(obj({ target: WindowTarget, from: opt(OutputOffset), wait: opt(TerminalWait) }), ToolRead),
		cursor: method(obj({ target: WindowTarget }), obj({ terminal: TerminalId, offset: OutputOffset })),
		capture: method(
			obj({ target: WindowTarget, scrollback: int({ min: 0, max: 100_000 }) }),
			obj({ ...WINDOW, output: str() }),
		),
		close: method(
			obj({ key: CallKey, target: WindowTarget }),
			obj({ window: int({ min: 1 }), terminal: TerminalId }),
		),
	},
});
