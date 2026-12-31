// Follows one kept terminal as an extra reader: tells when its output goes quiet, when its timeout passes and when its
// command is done. It stores nothing and wakes nobody; its owner does.

import type { KeptTerminals } from "@earendil-works/pi-roam/v1/server/environments";

const POLL_MS = 1000;
/** How long a shell may sit at its prompt before a command that was never seen counts as finished. */
const START_GRACE_MS = 3000;
/** How much output a report carries: the agent can read the terminal for more. */
const TAIL_LINES = 30;
/** A bound on those lines, and on output with none. */
const TAIL_CHARS = 4000;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
const ESCAPES = /\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b.|\r/g;

/** How a watched command ended. `lost`: the connection dropped, so the terminal may well still run. */
export type End =
	| { readonly kind: "prompt" }
	| { readonly kind: "exited"; readonly code: number }
	| { readonly kind: "closed" }
	| { readonly kind: "lost" };

export type Following = {
	readonly scope: string;
	readonly id: string;
	readonly idleSeconds: number;
	/** When to report a timeout, in ms since the epoch; none when there is none to report. */
	readonly deadline: number | undefined;
};

export type Events = {
	/** The output stopped (`since`: when) or started again (`since`: 0). */
	readonly quiet: (since: number, tail: string) => void;
	readonly timedOut: (tail: string) => void;
	/** Called once, last. */
	readonly ended: (end: End, tail: string) => void;
};

/** Attaches to the terminal and reports on it until it ends or the answered function is called. */
export async function followTerminal(
	terminals: KeptTerminals,
	{ scope, id, idleSeconds, deadline }: Following,
	events: Events,
): Promise<() => void> {
	const decoder = new TextDecoder();
	const attached = Date.now();
	let output = "";
	let lastOutput = attached;
	let quiet = false;
	let timedOut = false;
	let sawJob = false;
	let prompts = 0;
	let polling = false;
	let stopped = false;
	const tail = () => {
		const lines = output.replace(ESCAPES, "").split("\n");
		// A final newline leaves an empty last piece, which is no line.
		const count = lines.at(-1) === "" ? TAIL_LINES + 1 : TAIL_LINES;
		return lines.slice(-count).join("\n").slice(-TAIL_CHARS);
	};
	const terminal = await terminals.attach({
		scope,
		id,
		onData: (bytes) => {
			output = (output + decoder.decode(bytes, { stream: true })).slice(-TAIL_CHARS * 4);
			lastOutput = Date.now();
			if (quiet && !stopped) {
				quiet = false;
				events.quiet(0, tail());
			}
		},
	});

	const stop = () => {
		if (stopped) return;
		stopped = true;
		clearInterval(timer);
		terminal.detach();
	};
	const end = (how: End) => {
		if (stopped) return;
		stop();
		events.ended(how, tail());
	};

	const poll = async () => {
		if (polling) return;
		polling = true;
		// Rejects once the terminal has ended: `exited` reports that.
		const front = await terminal.foreground().catch(() => undefined);
		polling = false;
		if (stopped) return;
		const now = Date.now();
		if (front?.kind === "job") sawJob = true;
		// Twice in a row, so the moment between two commands of a loop doesn't count.
		prompts = front?.kind === "program" && (sawJob || now - attached >= START_GRACE_MS) ? prompts + 1 : 0;
		if (prompts === 2) return end({ kind: "prompt" });
		if (deadline !== undefined && !timedOut && now >= deadline) {
			timedOut = true;
			events.timedOut(tail());
		}
		if (!quiet && now - lastOutput >= idleSeconds * 1000) {
			quiet = true;
			events.quiet(lastOutput, tail());
		}
	};
	const timer = setInterval(poll, POLL_MS);

	terminal.exited.then(
		(code) => end({ kind: "exited", code }),
		// pi-env's code for a kept terminal that is gone; anything else is the connection.
		(error: { code?: string }) => end({ kind: error.code === "ECONNRESET" ? "closed" : "lost" }),
	);
	return stop;
}
