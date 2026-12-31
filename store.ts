// The watches on the server: one row per watched terminal, kept so they survive a restart. It checks no caller.

import {
	bool,
	eq,
	type FacetHost,
	int,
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
	/** The agent is woken once for each. */
	toldQuiet: bool(),
	toldTimeout: bool(),
});

export type Watch = Static<typeof Watch>;

const Key = obj({ session: SessionId, id: str() });

export const WakeStore = wakePlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** A session's watches as its page lists them, oldest first. */
		shown: queries(WatchRow, { ofSession: obj({ session: SessionId }) }),
		/** The watches as the monitor reads them. */
		stored: queries(Watch, { all: obj({}) }),
		put: method(Watch),
		get: method(Key, nullable(Watch)),
		setQuiet: method(obj({ session: SessionId, id: str(), quietSince: int(), toldQuiet: bool() })),
		setToldTimeout: method(Key),
		remove: method(Key),
	},
});

const Watches = wakePlugin.table("watches", {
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
	},
	key: ["session", "id"],
	indexes: { by_started: ["session", "startedAt"] },
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WakeStore, (_params, self) => {
		const watches = self.table(Watches);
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
							.where((w) => eq(w.session, session))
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
			setQuiet: ({ session, id, quietSince, toldQuiet }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(watches, { session, id })) !== undefined) {
						tx.update(watches, { session, id }, { quietSince, toldQuiet });
					}
					return null;
				}, ctx),
			setToldTimeout: (key, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(watches, key)) !== undefined) tx.update(watches, key, { toldTimeout: true });
					return null;
				}, ctx),
			remove: (key, ctx) =>
				self.tx(async (tx) => {
					tx.delete(watches, key);
					return null;
				}, ctx),
		};
	});
}
