// The watches on the server: one row per watched terminal, kept so they survive a restart. It checks no caller.

import {
	and,
	bool,
	type Ctx,
	eq,
	type FacetHost,
	int,
	lit,
	method,
	nullable,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	type Static,
	str,
	ThingId,
	union,
} from "@earendil-works/pi-roam/v1";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { WatchRow } from "./contract.ts";
import { wakePlugin } from "./plugin.ts";

/** A watch as the monitor reads it. */
export const Watch = obj({
	session: SessionId,
	id: str(),
	terminal: TerminalId,
	number: int(),
	machine: ThingId,
	command: str(),
	startedAt: int(),
	idle: int(),
	/** Seconds after `startedAt` to report it as still running; 0: never. */
	timeout: int(),
	quietSince: int(),
	/** The agent has been woken once for each. */
	toldQuiet: bool(),
	toldTimeout: bool(),
	/** Why the watch ended, until the session has taken that message; "" while it runs. */
	ending: str(),
	/** The last output, for that message. */
	tail: str(),
});

export type Watch = Static<typeof Watch>;

const Key = obj({ session: SessionId, id: str() });
/** One watch and not a later one on the same terminal. */
const EXACT = { session: SessionId, id: str(), startedAt: int() };
const Exact = obj(EXACT);

export const WakeStore = wakePlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** A session's running watches as its page lists them, oldest first. */
		shown: queries(WatchRow, { ofSession: obj({ session: SessionId }) }),
		/** The watches as the monitor reads them. */
		stored: queries(Watch, { all: obj({}) }),
		put: method(Watch),
		get: method(Key, nullable(Watch)),
		setQuiet: method(obj({ ...EXACT, quietSince: int() })),
		setTold: method(obj({ ...EXACT, event: union([lit("quiet"), lit("timeout")]) })),
		/** Marks a running watch ended; answers it as it is now, or null when it was replaced or already ended. */
		end: method(obj({ ...EXACT, ending: str(), tail: str() }), nullable(Watch)),
		remove: method(Exact),
	},
});

// Not "watches": a Pi that ran the proof of concept has that table with other columns.
const Watches = wakePlugin.table("watched", {
	version: 1,
	columns: {
		session: SessionId,
		id: str(),
		terminal: str<TerminalId>(),
		number: int(),
		machine: str<ThingId>(),
		command: str(),
		startedAt: int(),
		idle: int(),
		timeout: int(),
		quietSince: int(),
		toldQuiet: bool(),
		toldTimeout: bool(),
		ending: str(),
		tail: str(),
	},
	key: ["session", "id"],
	indexes: { by_started: ["session", "ending", "startedAt"] },
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WakeStore, (_params, self) => {
		const watches = self.table(Watches);
		/** Changes `exact`'s row, unless it was removed or replaced meanwhile. */
		const change = (
			{ session, id, startedAt }: Static<typeof Exact>,
			changes: Partial<Pick<Watch, "quietSince" | "toldQuiet" | "toldTimeout">>,
			ctx: Ctx,
		) =>
			self.tx(async (tx) => {
				if ((await tx.get(watches, { session, id }))?.startedAt === startedAt) {
					tx.update(watches, { session, id }, changes);
				}
				return null;
			}, ctx);
		return {
			shown: self.queries(
				watches,
				{
					map: ({ id, terminal, command, startedAt, quietSince }) => ({
						id,
						terminal,
						command,
						startedAt,
						quietSince,
					}),
					reads: ["id", "terminal", "command", "startedAt", "quietSince"],
				},
				{
					ofSession: ({ session }: { session: SessionId }) =>
						query(Watches)
							.where((w) => and(eq(w.session, session), eq(w.ending, "")))
							.orderBy((w) => w.startedAt, "asc"),
				},
			),
			stored: self.queries(watches, { map: (row) => row }, { all: (_args: Record<never, never>) => query(Watches) }),
			put: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(watches, row);
					return null;
				}, ctx),
			get: (key, ctx) => self.tx(async (tx) => (await tx.get(watches, key)) ?? null, ctx),
			setQuiet: ({ quietSince, ...exact }, ctx) => change(exact, { quietSince }, ctx),
			setTold: ({ event, ...exact }, ctx) =>
				change(exact, event === "quiet" ? { toldQuiet: true } : { toldTimeout: true }, ctx),
			end: ({ session, id, startedAt, ending, tail }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(watches, { session, id });
					if (row?.startedAt !== startedAt || row.ending !== "") return null;
					tx.update(watches, { session, id }, { ending, tail });
					return { ...row, ending, tail };
				}, ctx),
			remove: ({ session, id, startedAt }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(watches, { session, id }))?.startedAt === startedAt) {
						tx.delete(watches, { session, id });
					}
					return null;
				}, ctx),
		};
	});
}
