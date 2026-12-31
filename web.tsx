// The chip by the composer: the session's watched commands, each opening its terminal or stopping it.

import { Chip, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, formatNumber, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	CloseIcon,
	Popover,
	TerminalIcon,
	useAction,
	useHeld,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { TerminalsPane } from "@earendil-works/pi-roam/v1/web/terminals";
import { type ComposerButtonProps, composerPart, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { SessionWatches, SWITCHES, WakeToolsKind, type WatchRow, wakePlugin } from "./contract.ts";
import styles from "./web.module.css";

const READ_WATCHES = ["watches"] as const;

const messages = wakePlugin.messages({
	en: {
		chip: (count: number) => `Watching ${formatNumber(count)}`,
		title: "Watched commands",
		open: (command: string) => `Open the terminal of ${command}`,
		stop: (command: string) => `Stop ${command}`,
		quiet: (time: string) => `quiet ${time}`,
		toolsTitle: "Terminal Wake",
		toolsNote: "Agents can be woken when a command in a terminal finishes. This switch controls the agent tool.",
		toolsHidden: "Agents here and below can't watch terminals.",
		toolWatch: "Watch a terminal",
	},
});

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, { slot: "below", part: wakePlugin.id("chip"), component: WatchChip });
	switchesPage(self, WakeToolsKind, {
		makeRow: CheckRow,
		title: messages.message("toolsTitle"),
		icon: TerminalIcon,
		switches: SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: { watch: { label: messages.message("toolWatch") } },
	});
});

function WatchChip({ where: { session } }: ComposerButtonProps) {
	return session === undefined ? null : <SessionWatchChip key={session} session={session} />;
}

function SessionWatchChip({ session }: { readonly session: SessionId }) {
	const state = useHeld(SessionWatches, { session }, READ_WATCHES);
	const held = state.kind === "ready" ? state.held : undefined;
	const action = useAction(held);
	const rows = held?.data.watches.rows;
	// Mounted only while something is watched, so its popover starts closed each time.
	if (held === undefined || rows === undefined || rows.length === 0) return null;
	return (
		<WatchPopover
			rows={rows}
			error={action.error}
			stop={(id) => void action.overlap((ctx) => held.plain.stop({ id }, ctx))}
		/>
	);
}

function WatchPopover(props: WatchesProps) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const { rows } = props;
	const quiet = rows.some((row) => row.quietSince !== 0);
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				render={
					<Chip.Root
						className={styles.chip}
						data-quiet={quiet ? "" : undefined}
						data-wake-chip=""
						render={<button type="button" />}
						variant="soft"
					/>
				}
			>
				<span className={styles.dot} />
				<Chip.Label>{t("chip", rows.length)}</Chip.Label>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" side="top" sideOffset={6}>
					<Popover.Popup className={styles.popup} onMouseDown={(event) => event.stopPropagation()}>
						<Popover.Title className={styles.title}>{t("title")}</Popover.Title>
						<Watches {...props} />
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

type WatchesProps = {
	readonly rows: readonly WatchRow[];
	readonly stop: (id: string) => void;
	readonly error: string | undefined;
};

/** The open list. It ticks once a second only while it is shown. */
function Watches({ rows, stop, error }: WatchesProps) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	return (
		<>
			<ul className={styles.list}>
				{rows.map(({ id, terminal, command, startedAt, quietSince }) => (
					<li key={id} className={styles.row} data-quiet={quietSince === 0 ? undefined : ""}>
						<button
							type="button"
							className={styles.open}
							aria-label={t("open", command)}
							onClick={() => side?.open(TerminalsPane, terminal)}
						>
							<span className={styles.dot} />
							<code className={styles.command}>{command}</code>
							{quietSince === 0 ? null : (
								<span className={styles.quiet}>{t("quiet", duration(now - quietSince))}</span>
							)}
							<span className={styles.elapsed}>{duration(now - startedAt)}</span>
						</button>
						<IconButton
							aria-label={t("stop", command)}
							density="compact"
							hierarchy="tertiary"
							onClick={() => stop(id)}
						>
							<CloseIcon />
						</IconButton>
					</li>
				))}
			</ul>
			{error === undefined ? null : (
				<p className={styles.error} role="alert">
					{error}
				</p>
			)}
		</>
	);
}

/** `ms` as 0:07, 12:30 or 1:02:03. */
function duration(ms: number) {
	const total = Math.max(0, Math.floor(ms / 1000));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor(total / 60) % 60;
	const seconds = String(total % 60).padStart(2, "0");
	return hours === 0 ? `${minutes}:${seconds}` : `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`;
}
