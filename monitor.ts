// The server's one monitor: it follows every stored watch for as long as it lives and wakes the session's agent.
// A restart or a plugin apply starts a new one, which follows the stored watches again.

import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	type Caller,
	type Ctx,
	contribute,
	type FacetHost,
	int,
	invalid,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	type RegistryValue,
	SessionId,
	str,
	ThingId,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import {
	type KeptTerminals,
	MachineConnections,
	type MachineKeep,
	machineAccess,
	machineAnswer,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { type End, followTerminal } from "./follow.ts";
import { wakePlugin } from "./plugin.ts";
import { WakeStore, type Watch } from "./store.ts";

/** The terminals plugin's own names for its kept terminals: internal to Pi Roam, so an update may break them. */
const TERMINALS_SCOPE = "pi.terminals.kept";
type TerminalTag = { owner?: { session?: string }; terminal?: string; number?: number };

const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;

export const Monitor = wakePlugin.local("monitor", {
	version: 1,
	params: {},
	members: {
		/** Watches the session's terminal `window` on `machine`; a watch already on it is replaced. */
		watch: method(
			obj({
				session: SessionId,
				machine: ThingId,
				window: int(),
				command: str(),
				idle: int(),
				timeout: int(),
			}),
			obj({}),
		),
		/** A person's Stop: kills the terminal and tells the agent. */
		stop: method(obj({ session: SessionId, id: str() })),
	},
});

/** A watch being followed: `stop` ends the attachment, or the retry while there is none. */
type Followed = { stop: () => void };

class Watching {
	readonly #followed = new Map<string, Followed>();
	readonly #store: Reference<typeof WakeStore>;
	readonly #things: Reference<typeof Things>;
	readonly #keep: RegistryValue<MachineKeep>;
	readonly #runtime: RegistryValue<ServerRuntime>;
	/** The monitor's own life, which outlasts the calls that start a watch. */
	#life: Ctx | undefined;

	constructor(
		store: Reference<typeof WakeStore>,
		things: Reference<typeof Things>,
		keep: RegistryValue<MachineKeep>,
		runtime: RegistryValue<ServerRuntime>,
	) {
		this.#store = store;
		this.#things = things;
		this.#keep = keep;
		this.#runtime = runtime;
	}

	async start(ctx: Ctx): Promise<void> {
		this.#life = ctx;
		let after: string | undefined;
		do {
			const page = await this.#store.stored.all.page({}, 100, ctx, after === undefined ? {} : { after });
			for (const row of page.items) {
				if (row.ending === "") this.#follow(row);
				else this.#background(this.#finish(row));
			}
			after = page.next;
		} while (after !== undefined);
	}

	stopAll(): void {
		this.#life = undefined;
		for (const followed of this.#followed.values()) followed.stop();
		this.#followed.clear();
	}

	async watch(
		asked: Pick<Watch, "session" | "machine" | "command" | "idle" | "timeout"> & { window: number },
		ctx: Ctx,
	): Promise<void> {
		const { session, machine, window, command, idle, timeout } = asked;
		if (!(await this.#agentsMayWork(session, machine, ctx))) {
			throw invalid("args", "terminal wake: agents may not work on this machine");
		}
		const terminals = await this.#terminals(session, machine, ctx);
		const found = (await terminals.list(await this.#scope(ctx))).find(({ tag }) => {
			const { owner, number } = (tag ?? {}) as TerminalTag;
			return owner?.session === session && number === window;
		});
		if (found === undefined) throw invalid("args", `terminal wake: no terminal ${window}`);
		const row: Watch = {
			session,
			id: found.id,
			// Checked as this session's by its tag, which the terminals plugin wrote.
			terminal: (found.tag as TerminalTag).terminal as Watch["terminal"],
			number: window,
			machine,
			command,
			startedAt: Date.now(),
			idle,
			timeout,
			quietSince: 0,
			toldQuiet: false,
			toldTimeout: false,
			ending: "",
			tail: "",
		};
		await this.#store.put(row, ctx);
		this.#follow(row);
	}

	/** Runs under the monitor's life: a person leaving the page must not cut it off half done. */
	async stop(session: SessionId, id: string): Promise<void> {
		const life = this.#life;
		if (life === undefined) throw invalid("args", "terminal wake: restarting, try again");
		const row = await this.#store.get({ session, id }, life);
		if (row === null || row.ending !== "") return;
		// Not followed while it is killed, so its own end isn't reported.
		this.#drop(id);
		// A connection that fails throws here, to the person, and the watch stays. A removed machine answers nothing.
		const at = await reachMachine(this.#things, this.#keep.value, session, row.machine, life).catch(async (error) => {
			await this.#followAgain(row, life);
			throw error;
		});
		const terminals = at?.terminals;
		if (terminals === undefined) {
			return this.#end(row, "a person stopped watching it; its machine is gone, so it may still run", "");
		}
		try {
			await terminals.close(await this.#scope(life), id);
		} catch (error) {
			if ((error as { code?: string }).code !== "ENOENT") {
				await this.#followAgain(row, life);
				throw error;
			}
		}
		await this.#end(row, "a person stopped it", "");
	}

	async #terminals(session: SessionId, machine: Watch["machine"], ctx: Ctx): Promise<KeptTerminals> {
		const at = await reachMachine(this.#things, this.#keep.value, session, machine, ctx);
		if (at?.terminals === undefined) throw invalid("args", "terminal wake: no terminals on this machine");
		return at.terminals;
	}

	async #scope(ctx: Ctx): Promise<string> {
		return `${TERMINALS_SCOPE}:${await this.#things.pi({}, ctx)}`;
	}

	/** The machine rule for the session's agents (Work), as the terminal tools check it. */
	async #agentsMayWork(session: SessionId, machine: Watch["machine"], ctx: Ctx): Promise<boolean> {
		const agents: Caller = { kind: "agent", session };
		return machineAccess(agents, await machineAnswer(this.#things, session, machine, agents, ctx)) === "use";
	}

	/** Whether the session is archived or removed: nobody is there to wake. */
	async #gone(session: SessionId, ctx: Ctx): Promise<boolean> {
		const [line] = await this.#things.archivedOf({ workspaces: [session] }, ctx);
		return line === undefined || line.archived;
	}

	#drop(id: string): void {
		this.#followed.get(id)?.stop();
		this.#followed.delete(id);
	}

	/** Follows `row` again, unless it ended or a new watch replaced it meanwhile. */
	async #followAgain(row: Watch, ctx: Ctx): Promise<void> {
		if (await this.#stillRunning(row, ctx)) this.#follow(row);
	}

	/** Follows `row`, trying again with a growing wait while its machine can't be reached. */
	#follow(row: Watch, wait = RETRY_FIRST_MS): void {
		const life = this.#life;
		if (life === undefined) return;
		this.#drop(row.id);
		const followed: Followed = { stop: () => {} };
		this.#followed.set(row.id, followed);
		const current = () => this.#followed.get(row.id) === followed;
		const retry = () => {
			if (!current()) return;
			const timer = setTimeout(() => this.#follow(row, Math.min(wait * 2, RETRY_MAX_MS)), wait);
			followed.stop = () => clearTimeout(timer);
		};
		const start = async () => {
			if (await this.#gone(row.session, life)) {
				await this.#store.remove({ session: row.session, id: row.id, startedAt: row.startedAt }, life);
				return;
			}
			const terminals = await this.#terminals(row.session, row.machine, life);
			try {
				const stop = await this.#attach(terminals, row.session, row.id, row.startedAt, current);
				if (current()) followed.stop = stop;
				else stop();
			} catch (error) {
				// The kept terminal is gone: it ended and was closed while nothing followed it.
				if ((error as { code?: string }).code !== "ENOENT") throw error;
				if (current()) await this.#end(row, "the terminal was closed", "");
			}
		};
		start().catch(retry);
	}

	async #attach(
		terminals: KeptTerminals,
		session: SessionId,
		id: string,
		startedAt: number,
		current: () => boolean,
	): Promise<() => void> {
		const life = this.#life!;
		// Read anew: a follower started again must know what has been said since the first.
		const row = await this.#store.get({ session, id }, life);
		if (row === null || row.startedAt !== startedAt || row.ending !== "") return () => {};
		const exact = { session, id, startedAt };
		const { idle, timeout } = row;
		let { toldQuiet } = row;
		// A new follower sees output as new, so what it was is not known to still hold.
		if (row.quietSince !== 0) await this.#store.setQuiet({ ...exact, quietSince: 0 }, life);
		return followTerminal(
			terminals,
			{
				scope: await this.#scope(life),
				id,
				idleSeconds: idle,
				deadline: timeout === 0 || row.toldTimeout ? undefined : startedAt + timeout * 1000,
			},
			{
				quiet: (quietSince, tail) => {
					const tell = quietSince !== 0 && !toldQuiet;
					toldQuiet ||= tell;
					this.#background(
						(async () => {
							await this.#store.setQuiet({ ...exact, quietSince }, life);
							if (tell && (await this.#wake(row, `it has printed nothing for ${idle} s`, tail, "quiet"))) {
								await this.#store.setTold({ ...exact, event: "quiet" }, life);
							}
						})(),
					);
				},
				timedOut: (tail) => {
					this.#background(
						(async () => {
							if (await this.#wake(row, `it is still running after ${timeout} s`, tail, "timeout")) {
								await this.#store.setTold({ ...exact, event: "timeout" }, life);
							}
						})(),
					);
				},
				ended: (end, tail) => {
					if (!current()) return;
					if (end.kind === "lost") this.#follow(row);
					else this.#background(this.#ended(terminals, row, end, tail));
				},
			},
		);
	}

	async #ended(terminals: KeptTerminals, row: Watch, end: Exclude<End, { kind: "lost" }>, tail: string) {
		let reason = end.kind === "prompt" ? "the command finished" : "the terminal was closed";
		if (end.kind === "exited") {
			// A closed terminal also reports an exit code (its program is killed), but it is no longer listed.
			try {
				const listed = await terminals.list(await this.#scope(this.#life!));
				if (listed.some(({ id }) => id === row.id)) reason = `the terminal exited with code ${end.code}`;
			} catch {
				// The connection dropped just after the exit: attached again, it reports the end again.
				return this.#followAgain(row, this.#life!);
			}
		}
		await this.#end(row, reason, tail);
	}

	/** Stops following `row` and keeps what to tell until the session has taken it. */
	async #end({ session, id, startedAt }: Watch, ending: string, tail: string): Promise<void> {
		const life = this.#life;
		if (life === undefined) return;
		const ended = await this.#store.end({ session, id, startedAt, ending, tail }, life);
		if (ended === null) return;
		this.#drop(id);
		this.#background(this.#finish(ended));
	}

	async #finish(row: Watch): Promise<void> {
		const life = this.#life;
		if (life === undefined || !(await this.#wake(row, row.ending, row.tail, "ended"))) return;
		await this.#store.remove({ session: row.session, id: row.id, startedAt: row.startedAt }, life);
	}

	/**
	 * Wakes the session's agent, trying again while that fails. False when the message is out of date, or the monitor ended
	 * first: the next one sends it, and the request id places a message sent twice once.
	 */
	async #wake(row: Watch, reason: string, tail: string, event: string): Promise<boolean> {
		const { session, id, number, command, startedAt, machine } = row;
		for (let wait = RETRY_FIRST_MS; this.#life !== undefined; wait = Math.min(wait * 2, RETRY_MAX_MS)) {
			const life = this.#life;
			try {
				if (await this.#gone(session, life)) return true;
				// Said late, "still running" or "quiet" would contradict how it ended.
				if (event !== "ended" && !(await this.#stillRunning(row, life))) return false;
				// Output is only for agents that may still work on its machine.
				const shown = tail !== "" && (await this.#agentsMayWork(session, machine, life));
				const output = shown ? `\n\nLast output:\n\`\`\`\n${tail}\n\`\`\`` : "";
				await this.#runtime.value.host.root(async (root) => {
					await (await root.get(SessionControl, { session })).send(
						{
							text: `Terminal ${number} (\`${command}\`): ${reason}.${output}`,
							author: { kind: "plugin", plugin: wakePlugin.name, name: "Terminal Wake" },
							requestId: `${id}:${startedAt}:${event}`,
							whenBusy: "steer",
						},
						root,
					);
				}, BACKGROUND_CONTEXT);
				return true;
			} catch (error) {
				if (this.#life !== undefined) console.error("terminal wake: could not wake the agent", error);
				await delay(wait, undefined, { ref: false });
			}
		}
		return false;
	}

	async #stillRunning({ session, id, startedAt }: Watch, ctx: Ctx): Promise<boolean> {
		const row = await this.#store.get({ session, id }, ctx);
		return row?.startedAt === startedAt && row.ending === "";
	}

	#background(work: Promise<unknown>): void {
		work.catch((error: unknown) => {
			if (this.#life !== undefined) console.error("terminal wake: a watch failed", error);
		});
	}
}

export function serveMonitor(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Monitor, (_params, self) => {
		const watching = new Watching(
			self.get(WakeStore, {}),
			self.get(Things, {}),
			self.registry(MachineConnections),
			self.registry(ServerRuntime),
		);
		self.onLive(async (ctx) => {
			ctx.abortSignal?.addEventListener("abort", () => watching.stopAll(), { once: true });
			await watching.start(ctx);
			await new Promise<void>((resolve) => {
				if (ctx.abortSignal?.aborted) resolve();
				else ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
			});
		});
		return {
			watch: async (asked, ctx) => {
				await watching.watch(asked, ctx);
				return {};
			},
			stop: async ({ session, id }) => {
				await watching.stop(session, id);
				return null;
			},
		};
	});
	// Held from the start, so stored watches are followed again without anyone calling.
	contribute(host, wakePlugin.id("monitor-held"), (self) => void self.get(Monitor, {}));
}
