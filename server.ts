import {
	type Admission,
	type AdmitSelf,
	allow,
	type Caller,
	constant,
	defineFacet,
	deny,
	forbidden,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, givesTo, Things } from "@earendil-works/pi-roam/v1/server";
import { machineAccess, machineAnswer } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionWatches, SWITCHES, WakeToolsKind, Watcher, wakePlugin } from "./contract.ts";
import { Monitor, serveMonitor } from "./monitor.ts";
import { serveStore, WakeStore } from "./store.ts";

const Switches = wakePlugin.thingValue(WakeToolsKind, "switches", switchesValue(SWITCHES));

/** A watch reports silence after this long unless the agent says otherwise. */
const IDLE_SECONDS = 300;

export default defineFacet((host) => {
	serveToolSwitches(host, WakeToolsKind, SWITCHES, Switches);
	serveStore(host);
	serveMonitor(host);
	host.serve(
		Watcher,
		({ session }, _principal, _admitted, self) => {
			const monitor = self.get(Monitor, {});
			return {
				watch: ({ idle, timeout, ...asked }, ctx) =>
					monitor.watch({ session, idle: idle ?? IDLE_SECONDS, timeout: timeout ?? 0, ...asked }, ctx),
			};
		},
		{ admit: admitOwnWorker },
	);
	host.serve(
		SessionWatches,
		({ session }, principal, _admitted, self) => {
			const caller: Caller = callerOfPrincipal(principal);
			const store = self.get(WakeStore, {});
			const monitor = self.get(Monitor, {});
			const things = self.get(Things, {});
			return {
				watches: self.list("watches", [[store.shown.ofSession, { session }]]).value,
				stop: async ({ id }, ctx) => {
					const row = await store.get({ session, id }, ctx);
					if (row === null) return null;
					// The rule for typing in its terminal: Use on its machine.
					const answer = await machineAnswer(things, session, row.machine, caller, ctx);
					if (machineAccess(caller, answer) !== "use") throw forbidden("terminal wake: you may not stop this");
					return monitor.stop({ session, id }, ctx);
				},
			};
		},
		{ admit: admitPresent },
	);
});

const REFUSED: Admission<never> = deny("terminal wake: not for this caller");
const ADMITTED: Admission<Record<string, never>> = allow({});

/** Whoever is present in the session. */
function admitPresent({ session }: { readonly session: SessionId }, principal: PiRoamPrincipal, self: AdmitSelf) {
	const answers = givesTo(self, session, callerOfPrincipal(principal));
	return self.derive([answers], ([given]) => (Object.hasOwn(given, session) ? ADMITTED : REFUSED));
}

/** The session's own worker, while its agents are present there. */
function admitOwnWorker({ session }: { readonly session: SessionId }, principal: PiRoamPrincipal, self: AdmitSelf) {
	if (principal.kind !== "worker" || principal.session !== session) return constant(REFUSED);
	const answers = givesTo(self, session, { kind: "agent", session });
	return self.derive([answers], ([given]) => (Object.hasOwn(given, session) ? ADMITTED : REFUSED));
}
