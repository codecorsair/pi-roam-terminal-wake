import { agentTool, contribute, defineFacet, invalid, obj } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	SessionHarness,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { SWITCHES, WakeToolsKind, Watcher, WatchInput, wakePlugin } from "./contract.ts";

export default defineFacet((host, self) => {
	switchesTools(self, WakeToolsKind, {
		names: SWITCHES,
		seed: "Terminal Wake",
		description: "Be woken when a command in a terminal finishes, goes silent or times out.",
		instructions:
			"After starting a long command with the terminal tools, call watch on its window and end your turn. " +
			"Never poll or sleep; a message reaches the main agent when there is something to see. Opening a terminal " +
			"shows its pane to people, so send the command to one you opened that is at its prompt, when there is one.",
	});
	contribute(host, wakePlugin.id("agent"), (self) => {
		const session = self.registry(WorkerRuntime).value.session;
		const harness = self.registry(SessionHarness);
		const watch = defineTool({
			name: agentTool(WakeToolsKind.name, "watch"),
			description:
				"Watches terminal `window` running `command` (shown to people) and wakes the main agent when the command " +
				"finishes (the prompt returns or the terminal exits), is closed or stopped, and once each when it has printed " +
				"nothing for `idle` seconds (default 300) or still runs after `timeout` seconds. A command the shell runs " +
				"itself (a builtin such as `read` or `wait`, a sourced script) looks finished: run it through `bash -c`. " +
				"On Windows only an exit ends it.",
			parameters: obj(WatchInput),
			structuredOutputSchema: obj({}),
			replay: "unsafe",
			execute: async (input, api, context) => {
				const location = await harness.value?.location(conversationKey(api.conversationId), context);
				if (location === undefined) throw invalid("args", "terminal wake: no machine here");
				return answered(
					await chord(
						async (ctx) =>
							(await ctx.get(Watcher, { session })).watch({ ...input, machine: location.machine }, ctx),
						context,
					),
				);
			},
		});
		switchedTools(self, WakeToolsKind, [watch]);
	});
});
