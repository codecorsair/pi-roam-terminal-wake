// The transcript card of `watch`: a command it started in the background gets its terminal as a card, the pane never
// having opened by itself.

import { FileCard, IconButton, Text } from "@earendil-works/elanor-react";
import { agentTool, type FacetSelf } from "@earendil-works/pi-roam/v1";
import type { TerminalSubject } from "@earendil-works/pi-roam/v1/terminals";
import { OpenInFullIcon, TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TerminalsPane } from "@earendil-works/pi-roam/v1/web/terminals";
import { type CardCall, type ItemCall, toolCard, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { commandLabel, WakeToolsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./web.module.css";

/** The terminal `call` started: in its details, or, once its script settled, its subject. */
function started(call: ItemCall): TerminalSubject | undefined {
	const found = (call.details ?? call.subject) as Partial<TerminalSubject> | null | undefined;
	return found?.terminal === undefined ? undefined : (found as TerminalSubject);
}

function TerminalCard({ call }: { readonly call: ItemCall }) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const used = started(call);
	if (side === undefined || used === undefined) return null;
	const title = t("cardTitle", used.window);
	const open = () => side.open(TerminalsPane, used.terminal);
	return (
		<FileCard.Root className={styles.card} data-wake-card="">
			<FileCard.Icon>
				<TerminalIcon />
			</FileCard.Icon>
			<FileCard.Title render={<button onClick={open} type="button" />}>{title}</FileCard.Title>
			<FileCard.Description>{t("cardStarted")}</FileCard.Description>
			<FileCard.Actions>
				<IconButton aria-label={t("cardOpen", title)} hierarchy="tertiary" onClick={open}>
					<OpenInFullIcon />
				</IconButton>
			</FileCard.Actions>
		</FileCard.Root>
	);
}

/** `call`'s command as its label, from its subject once long arguments are kept only cut. */
function commandOf(call: CardCall) {
	const given = call.args.kind === "object" ? call.args.value.command : undefined;
	return commandLabel(String(call.subject?.command ?? given ?? ""));
}

/** A done call's own row: its terminal's card, or, for one that started none, its line. */
function WatchRow({ call }: { readonly call: ItemCall }) {
	const { t } = useMessages(messages);
	return started(call) === undefined ? <Text>{t("cardWatched", commandOf(call))}</Text> : <TerminalCard call={call} />;
}

export function watchToolCard(self: FacetSelf): void {
	const label = (verb: "cardWatched" | "cardWatching") => (call: CardCall) => {
		const command = commandOf(call);
		return { kind: "command" as const, verb: messages.message(verb, command), object: command };
	};
	toolCard(self, agentTool(WakeToolsKind.name, "watch"), {
		describe: label("cardWatched"),
		running: label("cardWatching"),
		summary: (count, place) => ({ message: messages.message("cardSummary", count, place), count }),
		hasResult: (call) => started(call) !== undefined,
		result: TerminalCard,
		// A row of its own, as wide as the column, when it starts a terminal. Cut arguments may have lost `window`, so
		// they get one too: in place at its script, a card would be held narrow.
		standalone: (args) => args.kind === "cut" || args.value.window === undefined,
		item: WatchRow,
	});
}
