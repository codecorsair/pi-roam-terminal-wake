// The path with real terminals: an agent opens one and watches it until the session is woken. It also fails when Pi Roam changes
// how its terminals plugin names kept terminals, which the watch relies on.

import assert from "node:assert/strict";
import { appendFile, cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { after, before, it } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type FolderPath, type ThingId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { TerminalToolsKind } from "@earendil-works/pi-roam/v1/terminals";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
// Pi Roam may be installed inside the plugin's folder or beside it (the release check).
const ENTRY = fileURLToPath(import.meta.resolve("@earendil-works/pi-roam/v1"));
const MODULES = ENTRY.slice(0, ENTRY.lastIndexOf(`${sep}@earendil-works${sep}`));
const BUILT_IN = ["terminals", "environments", "tools"].map((name) =>
	join(MODULES, "@earendil-works/pi-roam/plugins", name),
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
	await symlink(MODULES, join(plugin, "node_modules"));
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

/** Has the agent open a terminal running `command` and watch it. */
async function watched(command: string) {
	harness.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code:
						`const { window } = await tools.pi__terminals__tools__open({ command: "${command}" }); ` +
						`await tools.jbcode__terminal_wake__tools__watch({ window, command: "${command}" }); ` +
						'return "watching " + window;',
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Waiting.")]),
	]);
	assert.equal((await harness.ask(`Run ${command}.`, context)).status, "done");
	const window = harness
		.results()
		.at(-1)
		?.text.match(/watching (\d+)/)?.[1];
	assert.ok(window, harness.results().at(-1)?.text);
	return Number(window);
}

/** The session's terminal `window`, as the agent's list shows it. */
async function listed(window: number) {
	harness.respond([
		fauxAssistantMessage(
			[fauxToolCall("codemode", { code: "return JSON.stringify(await tools.pi__terminals__tools__list({}));" })],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Listed.")]),
	]);
	await harness.ask("Which terminals are there?", context);
	const text = harness.results().at(-1)?.text ?? "";
	const { windows } = JSON.parse(text.slice(text.indexOf("{"))) as { windows: { window: number; running: boolean }[] };
	return windows.find((each) => each.window === window);
}

// A watch goes only once the session has taken its wake message. This harness runs its own worker, which messages from
// server code don't reach, so the store is what shows it.
async function running() {
	const { WakeStore } = (await import(join(plugin, "store.ts"))) as typeof import("../store.ts");
	return server.host.root(async (ctx) => {
		const store = await ctx.get(WakeStore, {});
		return (await store.shown.ofSession.page({ session: harness.session }, 10, ctx)).items;
	}, context);
}

async function cleared() {
	while ((await running()).length > 0) await setTimeout(500);
}

it("follows a real terminal across a restart until its command finishes", { timeout: 60_000 }, async () => {
	await watched("sleep 8");
	assert.equal((await running()).length, 1);
	// An edit of the server code, applied, starts a new monitor.
	await appendFile(join(plugin, "monitor.ts"), "\n// restarted\n");
	await server.apply(context);
	assert.equal((await running()).length, 1);
	await cleared();
});

it("runs a command in the background and watches it", { timeout: 60_000 }, async () => {
	harness.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code: 'return await tools.jbcode__terminal_wake__tools__watch({ command: "sleep 8" });',
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Waiting.")]),
	]);
	await harness.ask("Run sleep 8 in the background.", context);
	assert.equal((await running()).length, 1, harness.results().at(-1)?.text);
	await cleared();
});

/** Has the agent run `code` in one script, and answers what it said. */
async function script(code: string) {
	harness.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	await harness.ask("Do it.", context);
	return harness.results().at(-1)?.text ?? "";
}

const RUN_IN_BACKGROUND = 'return await tools.jbcode__terminal_wake__tools__watch({ command: "sleep 2" });';

it("runs a command longer than its label, which is cut", { timeout: 60_000 }, async () => {
	// What it prints comes past the label's end, and differs from the typed line.
	const command = `: ${"x".repeat(300)}; sleep 3; echo ran-$((6*7))`;
	const said = await script(
		`return await tools.jbcode__terminal_wake__tools__watch({ command: ${JSON.stringify(command)} });`,
	);
	const [row] = await running();
	assert.ok(row, said);
	assert.equal(row.command, `${command.slice(0, 199)}…`);
	await cleared();
	const window = said.match(/"window":\s*(\d+)/)?.[1];
	assert.match(await script(`return await tools.pi__terminals__tools__capture({ window: ${window} });`), /ran-42/);
});

it("starts no terminal while opening terminals is switched off", { timeout: 60_000 }, async () => {
	const found = await script('return await tools.pi__things__workspace__things({ kind: "pi__terminals__tools" });');
	const thing = found.match(/"thing":\s*"([^"]+)"/)?.[1];
	assert.ok(thing, found);
	const setOpen = (on: boolean) =>
		server.host.root(async (ctx) => {
			await (
				await ctx.get(TerminalToolsKind.contract, { thing: thing as ThingId, workspace: harness.workspace })
			).switchTool?.({ tool: "open", on }, ctx);
		}, context);
	await setOpen(false);
	try {
		// The worker hears of the switch a moment later.
		await setTimeout(2000);
		assert.match(await script(RUN_IN_BACKGROUND), /switched off/);
		assert.deepEqual(await running(), []);
	} finally {
		await setOpen(true);
	}
});

it("stops a watched command for a person", { timeout: 60_000 }, async () => {
	const window = await watched("sleep 600");
	const [row] = await running();
	assert.ok(row);
	const { Monitor } = (await import(join(plugin, "monitor.ts"))) as typeof import("../monitor.ts");
	await server.host.root(
		async (ctx) => (await ctx.get(Monitor, {})).stop({ session: harness.session, id: row.id }, ctx),
		context,
	);
	await cleared();
	while ((await listed(window))?.running) await setTimeout(500);
});

it("fails instead of hanging when Pi Roam's terminals contract differs", { timeout: 60_000 }, async () => {
	const contract = join(plugin, "terminals.ts");
	await writeFile(contract, (await readFile(contract, "utf8")).replace("version: 1", "version: 2"));
	await server.apply(context);
	await harness.reload(context);
	assert.match(await script(RUN_IN_BACKGROUND), /can't start a terminal on this version/);
});
