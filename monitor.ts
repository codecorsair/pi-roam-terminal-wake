// The server's one monitor: it follows every stored watch for as long as it lives and wakes the session's agent.
// A restart or a plugin apply starts a new one, which follows the stored watches again.

import {
	BACKGROUND_CONTEXT,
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
			for (const row of page.items) this.#follow(row);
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
		};
		await this.#store.put(row, ctx);
		this.#follow(row);
	}

	async stop(session: SessionId, id: string, ctx: Ctx): Promise<void> {
		const row = await this.#store.get({ session, id }, ctx);
		if (row === null) return;
		const terminals = await this.#terminals(session, row.machine, ctx);
		this.#drop(id);
		await terminals.close(await this.#scope(ctx), id);
		await this.#store.remove({ session, id }, ctx);
		await this.#wake(row, "a person stopped it", "", "stopped");
	}

	async #terminals(session: SessionId, machine: Watch["machine"], ctx: Ctx): Promise<KeptTerminals> {
		const at = await reachMachine(this.#things, this.#keep.value, session, machine, ctx);
		if (at?.terminals === undefined) throw invalid("args", "terminal wake: no terminals on this machine");
		return at.terminals;
	}

	async #scope(ctx: Ctx): Promise<string> {
		return `${TERMINALS_SCOPE}:${await this.#things.pi({}, ctx)}`;
	}

	#drop(id: string): void {
		this.#followed.get(id)?.stop();
		this.#followed.delete(id);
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
		this.#attach(row, life, current).then(
			(stop) => {
				if (current()) followed.stop = stop;
				else stop();
			},
			(error: { code?: string }) => {
				// The kept terminal is gone: it ended and was closed while nothing followed it.
				if (error.code === "ENOENT") this.#background(this.#ended(row, { kind: "closed" }, ""));
				else retry();
			},
		);
	}

	async #attach(row: Watch, life: Ctx, current: () => boolean): Promise<() => void> {
		const { session, id, idle, timeout, startedAt } = row;
		let { toldQuiet, toldTimeout } = row;
		const terminals = await this.#terminals(session, row.machine, life);
		return followTerminal(
			terminals,
			{
				scope: await this.#scope(life),
				id,
				idleSeconds: idle,
				deadline: timeout === 0 || toldTimeout ? undefined : startedAt + timeout * 1000,
			},
			{
				quiet: (quietSince, tail) => {
					const tell = quietSince !== 0 && !toldQuiet;
					toldQuiet ||= tell;
					this.#background(
						(async () => {
							await this.#store.setQuiet({ session, id, quietSince, toldQuiet }, life);
							if (tell) await this.#wake(row, `it has printed nothing for ${idle} s`, tail, "quiet");
						})(),
					);
				},
				timedOut: (tail) => {
					toldTimeout = true;
					this.#background(
						(async () => {
							await this.#store.setToldTimeout({ session, id }, life);
							await this.#wake(row, `it is still running after ${timeout} s`, tail, "timeout");
						})(),
					);
				},
				ended: (end, tail) => {
					if (!current()) return;
					if (end.kind === "lost") this.#follow({ ...row, toldQuiet, toldTimeout });
					else this.#background(this.#ended(row, end, tail));
				},
			},
		);
	}

	async #ended(row: Watch, end: Exclude<End, { kind: "lost" }>, tail: string): Promise<void> {
		const life = this.#life;
		if (life === undefined) return;
		this.#drop(row.id);
		const reason =
			end.kind === "prompt"
				? "the command finished"
				: end.kind === "exited"
					? `the terminal exited with code ${end.code}`
					: "the terminal was closed";
		// Woken before the row goes: a restart in between sends it again, and the request id places it once.
		await this.#wake(row, reason, tail, "ended");
		await this.#store.remove({ session: row.session, id: row.id }, life);
	}

	async #wake({ session, id, number, command, startedAt }: Watch, reason: string, tail: string, event: string) {
		const output = tail === "" ? "" : `\n\nLast output:\n\`\`\`\n${tail}\n\`\`\``;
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
			stop: async ({ session, id }, ctx) => {
				await watching.stop(session, id, ctx);
				return null;
			},
		};
	});
	// Held from the start, so stored watches are followed again without anyone calling.
	contribute(host, wakePlugin.id("monitor-held"), (self) => void self.get(Monitor, {}));
}
