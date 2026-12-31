// The path with real terminals: an agent opens one and watches it until the session is woken. It also fails when Pi Roam changes
// how its terminals plugin names kept terminals, which the watch relies on.

import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type FolderPath } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BUILT_IN = ["terminals", "environments", "tools"].map((name) =>
	join(ROOT, "node_modules/@earendil-works/pi-roam/plugins", name),
);

let plugin: string;
let server: TestServer;
let harness: TestHarness;

before(async () => {
	// This device keeps terminals only through pi-env's daemon.
	process.env.PI_ROAM_LOCAL_PI_ENV = "1";
	// A plugin folder may not hold Pi Roam's own plugins, as this one's node_modules does: a copy links to them instead.
	plugin = await mkdtemp(join(tmpdir(), "terminal-wake-"));
	for (const name of await readdir(ROOT)) {
		if (/\.(ts|tsx|css|json)$/.test(name)) await cp(join(ROOT, name), join(plugin, name));
	}
	await symlink(join(ROOT, "node_modules"), join(plugin, "node_modules"));
	server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	// An agent needs a machine to open a terminal on: this device, whose id a first agent looks up.
	const options = { plugins: [plugin, ...BUILT_IN] };
	const scout = await testHarness(server, options, context);
	scout.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code:
						'const rows = await tools.pi__things__workspace__things({ kind: "pi__environments__machine" }); ' +
						"return rows[0].thing;",
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Found.")]),
	]);
	await scout.ask("Which machine is this?", context);
	const machine = scout.results()[0]?.text.match(/[0-9a-f-]{36}/)?.[0];
	assert.ok(machine, scout.results()[0]?.text);
	await scout.close(context);
	const location = { machine: machine as MachineId, folder: plugin as FolderPath };
	harness = await testHarness(server, { ...options, location }, context);
});
after(async () => {
	try {
		await harness?.close(context);
	} finally {
		await server?.close(context);
		await rm(plugin, { recursive: true, force: true });
	}
});

it("finds a real terminal and wakes the session once its command finishes", { timeout: 60_000 }, async () => {
	harness.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code:
						'const { window } = await tools.pi__terminals__tools__open({ command: "sleep 5; echo WOKEN-$((6 * 7))" }); ' +
						'await tools.jbcode__terminal_wake__tools__watch({ window, command: "sleep 5" }); ' +
						'return "watching";',
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Waiting.")]),
	]);
	assert.equal((await harness.ask("Run it and tell me when it is done.", context)).status, "done");
	assert.match(harness.results()[0]?.text ?? "", /watching/);

	// A watch goes only once the session has taken its wake message. This harness runs its own worker, which messages
	// from server code don't reach, so the store is what shows it.
	const { WakeStore } = (await import(join(plugin, "store.ts"))) as typeof import("../store.ts");
	const watches = () =>
		server.host.root(async (ctx) => {
			const store = await ctx.get(WakeStore, {});
			return (await store.shown.ofSession.page({ session: harness.session }, 10, ctx)).items;
		}, context);
	assert.equal((await watches()).length, 1);
	while ((await watches()).length > 0) await setTimeout(500);
});
