import { setTimeout as delay } from "node:timers/promises";
import {
	agentTool,
	type Ctx,
	contribute,
	defineFacet,
	forbidden,
	int,
	invalid,
	obj,
	opt,
	type SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { AgentTools, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { TerminalToolsKind } from "@earendil-works/pi-roam/v1/terminals";
import { chord, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	type InterfaceHeld,
	SessionHarness,
	switchedTools,
	switchesTools,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { COMMAND_LABEL_CHARS, SWITCHES, WakeToolsKind, Watcher, WatchInput, wakePlugin } from "./contract.ts";
import { TerminalTools } from "./terminals.ts";

/** How long to wait for Pi Roam's terminals before taking its contract to have changed. */
const CONNECT_MS = 10_000;

/** The longest command a terminal takes. */
const COMMAND_CHARS = 64 * 1024;

/** `command`, cut to what is kept of it. */
const label = (command: string) =>
	command.length <= COMMAND_LABEL_CHARS ? command : `${command.slice(0, COMMAND_LABEL_CHARS - 1)}…`;

/** What a tool switches thing's reference holds that is read here. */
type SwitchesRef = {
	readonly state: { readonly value: { readonly kind: string } };
	readonly disabled?: { readonly value: readonly string[] };
};

/** The reference to the terminals plugin's tools; fails, rather than waiting forever, when its contract changed. */
async function terminalTools(session: SessionId, ctx: Ctx) {
	const connected = new AbortController();
	try {
		return await Promise.race([
			ctx.get(TerminalTools, { session }),
			delay(CONNECT_MS, undefined, { signal: connected.signal }).then(() => {
				throw invalid(
					"args",
					"terminal wake: can't start a terminal on this version of Pi Roam. Open one with the terminal tools, then watch its window.",
				);
			}),
		]);
	} finally {
		connected.abort();
	}
}

export default defineFacet((host, self) => {
	// Starting a terminal here goes past the terminal tools, so their `open` switch is honoured by hand. Read through
	// the interface, as only the terminals plugin may register its kind.
	let terminalSwitches: InterfaceHeld<typeof AgentTools> | undefined;
	thingHarness(self, AgentTools, (things) => {
		terminalSwitches = things.findLast((held) => held.kind === TerminalToolsKind.name);
		return {};
	});
	const mayOpenTerminals = () => {
		const ref = terminalSwitches?.ref as SwitchesRef | undefined;
		return ref?.state.value.kind === "live" && ref.disabled?.value.includes("open") === false;
	};

	switchesTools(self, WakeToolsKind, {
		names: SWITCHES,
		seed: "Terminal Wake",
		description: "Be woken when a command in a terminal finishes, goes silent or times out.",
		instructions:
			"To start a long command, call watch with the command and no window, then end your turn: it runs in a new " +
			"terminal without opening its pane. To watch a command already typed into a terminal, give its window. " +
			"Never poll or sleep; a message reaches the main agent when there is something to see.",
	});
	contribute(host, wakePlugin.id("agent"), (self) => {
		const session = self.registry(WorkerRuntime).value.session;
		const harness = self.registry(SessionHarness);
		const watch = defineTool({
			name: agentTool(WakeToolsKind.name, "watch"),
			description:
				"Watches `command` in a terminal and wakes the main agent when it finishes (the prompt returns or the " +
				"terminal exits), is closed or stopped, and once each when it has printed nothing for `idle` seconds " +
				"(default 300) or still runs after `timeout` seconds. Without `window`, first runs `command` in a new " +
				"terminal without showing its pane to people. Leave that terminal open, so they can read its output; close " +
				"it only when asked, or to stay within the limit of running terminals. " +
				"With `window`, watches what already runs there, `command` shown to people. A command the shell runs " +
				"itself (a builtin such as `read` or `wait`, a sourced script) looks finished: run it through `bash -c`. " +
				"On Windows only an exit ends it.",
			parameters: obj({
				...WatchInput,
				window: opt(WatchInput.window),
				command: str({ min: 1, max: COMMAND_CHARS }),
			}),
			structuredOutputSchema: obj({ window: int() }),
			replay: "unsafe",
			// The card's link to the terminal, for a call inside a script, which keeps no details.
			subject: (_args, outcome) => (outcome?.details ?? {}) as Record<string, string | number>,
			execute: async (input, api, context) => {
				const location = await harness.value?.location(conversationKey(api.conversationId), context);
				if (location === undefined) throw invalid("args", "terminal wake: no machine here");
				const watchWindow = (window: number) =>
					chord(
						async (ctx) =>
							(await ctx.get(Watcher, { session })).watch(
								{ ...input, command: label(input.command), window, machine: location.machine },
								ctx,
							),
						context,
					);
				const { window } = input;
				if (window !== undefined) {
					await watchWindow(window);
					return answered({ window });
				}
				if (!mayOpenTerminals()) throw forbidden("terminal wake: opening terminals is switched off here");
				const opened = await chord(
					async (ctx) =>
						(await terminalTools(session, ctx)).open(
							{
								key: `wake:${api.taskId}`,
								location,
								command: input.command,
								// Watched only once the command is in front of the shell, not at the prompt before it.
								wait: { until: "quiet", timeoutMs: 10_000 },
							},
							ctx,
						),
					context,
				);
				await watchWindow(opened.window);
				return {
					...answered({ window: opened.window }),
					details: { terminal: opened.terminal, window: opened.window },
				};
			},
		});
		switchedTools(self, WakeToolsKind, [watch]);
	});
});
