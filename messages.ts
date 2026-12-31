import { formatNumber } from "@earendil-works/pi-roam/v1";
import { wakePlugin } from "./plugin.ts";

export const messages = wakePlugin.messages({
	en: {
		chip: (count: number) => `Watching ${formatNumber(count)}`,
		title: "Watched commands",
		open: (command: string) => `Open the terminal of ${command}`,
		stop: (command: string) => `Stop ${command}`,
		quiet: (time: string) => `quiet ${time}`,
		cardWatched: (command: string) => `Watched ${command}`,
		cardWatching: (command: string) => `Watching ${command}`,
		cardSummary: (count: number, place: "first" | "later") =>
			`${place === "first" ? "Watched" : "watched"} ${formatNumber(count)} ${count === 1 ? "command" : "commands"}`,
		cardTitle: (window: number) => `Terminal ${formatNumber(window)}`,
		cardStarted: "Running in the background",
		cardOpen: (title: string) => `Open ${title}`,
		toolsTitle: "Terminal Wake",
		toolsNote: "Agents can be woken when a command in a terminal finishes. This switch controls the agent tool.",
		toolsHidden: "Agents here and below can't watch terminals.",
		toolWatch: "Watch a terminal",
	},
});
