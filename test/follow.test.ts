import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { KeptTerminals } from "@earendil-works/pi-roam/v1/server/environments";

type OnData = Parameters<KeptTerminals["attach"]>[0]["onData"];

import { followTerminal } from "../follow.ts";

/** A kept terminal the test drives: what is in front of its shell, what it prints and how it ends. */
async function followed(deadline?: number) {
	let front: "job" | "program" = "program";
	let print = (_text: string) => {};
	let exit = (_code: number) => {};
	let fail = (_error: { code: string }) => {};
	const seen: string[] = [];
	const terminals = {
		attach: async ({ onData }: { onData: OnData }) => {
			print = (text) => onData(new TextEncoder().encode(text), 0);
			return {
				foreground: async () => ({ kind: front }),
				detach: () => seen.push("detached"),
				exited: new Promise<number>((resolve, reject) => {
					exit = resolve;
					fail = reject;
				}),
			};
		},
	} as unknown as KeptTerminals;
	await followTerminal(
		terminals,
		{ scope: "s", id: "t", idleSeconds: 10, deadline },
		{
			quiet: (since) => seen.push(since === 0 ? "resumed" : "quiet"),
			timedOut: () => seen.push("timed out"),
			ended: (end, tail) => seen.push(`${end.kind}${"code" in end ? ` ${end.code}` : ""}: ${tail}`),
		},
	);
	/** Lets `seconds` pass, one poll at a time. */
	const pass = async (seconds: number) => {
		for (let i = 0; i < seconds; i++) {
			mock.timers.tick(1000);
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
	};
	return {
		seen,
		pass,
		run: (next: "job" | "program") => {
			front = next;
		},
		print: (text: string) => print(text),
		exit: async (code: number) => {
			exit(code);
			await pass(0);
			await new Promise<void>((resolve) => setImmediate(resolve));
		},
		fail: async (code: string) => {
			fail({ code });
			await new Promise<void>((resolve) => setImmediate(resolve));
		},
	};
}

beforeEach(() => mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

describe("following a terminal", () => {
	it("ends when the prompt returns after a job, with the output stripped of escapes", async () => {
		const terminal = await followed();
		terminal.run("job");
		await terminal.pass(1);
		terminal.print("\x1b[32mok\x1b[0m\r\n");
		terminal.run("program");
		await terminal.pass(1);
		assert.deepEqual(terminal.seen, []);
		await terminal.pass(1);
		assert.deepEqual(terminal.seen, ["detached", "prompt: ok\n"]);
	});

	it("reports only the last 30 lines", async () => {
		const terminal = await followed();
		terminal.print(Array.from({ length: 100 }, (_, i) => `line ${i + 1}\n`).join(""));
		await terminal.exit(0);
		const expected = Array.from({ length: 30 }, (_, i) => `line ${i + 71}\n`).join("");
		assert.equal(terminal.seen.at(-1), `exited 0: ${expected}`);
	});

	it("counts a command it never saw as finished only after a grace period", async () => {
		const terminal = await followed();
		await terminal.pass(3);
		assert.deepEqual(terminal.seen, []);
		await terminal.pass(1);
		assert.deepEqual(terminal.seen, ["detached", "prompt: "]);
	});

	it("reports silence and the timeout once each, and keeps following", async () => {
		const terminal = await followed(1_000_000 + 15_000);
		terminal.run("job");
		await terminal.pass(30);
		assert.deepEqual(terminal.seen, ["quiet", "timed out"]);
		terminal.print("more\n");
		terminal.run("program");
		await terminal.pass(2);
		assert.deepEqual(terminal.seen.slice(2), ["resumed", "detached", "prompt: more\n"]);
	});

	it("tells an exit, a closed terminal and a lost connection apart", async () => {
		const exited = await followed();
		await exited.exit(3);
		assert.equal(exited.seen.at(-1), "exited 3: ");
		const closed = await followed();
		await closed.fail("ECONNRESET");
		assert.equal(closed.seen.at(-1), "closed: ");
		const lost = await followed();
		await lost.fail("EPIPE");
		assert.equal(lost.seen.at(-1), "lost: ");
	});
});
