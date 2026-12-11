// The closer: a Parent Pi's poll that closes its inspectors once they've Lingered after their
// run or child is Finished, or after their runner crashed, unless the focus rule postpones it.
// One the user left with Ctrl-C or Ctrl-D closes at once. Whether a target is Finished comes
// only from its run's `status.json`, whoever started the run; a run directory deleted with
// the binding in it counts as Finished too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import type { SessionView } from "../rex/view.ts";
import type { BindingState, InspectorBinding, InspectorBlock } from "./binding.ts";
import { applyFocusRule, isFocused, type Postponement } from "./focus-rule.ts";
import { inspectorOf, type StateEntry } from "./parent-state.ts";

/** How often the closer checks its Parent Pi's inspectors. */
export const CLOSER_POLL_MS = 2_000;

/** The run states pi-subagents counts as Finished (its `isTerminalState`). */
const FINISHED_RUN_STATES = ["complete", "failed", "partial", "paused", "stopped", "rejected"];
/** The `steps[N].status` values of a Finished child. */
const FINISHED_CHILD_STATUSES = ["complete", "completed", ...FINISHED_RUN_STATES.slice(1)];

/**
 * Whether a binding's target is Finished, from its run's `status.json`, and since when if the
 * file says. A run that's gone is Finished from when the closer noticed. An unparseable file is unreadable.
 */
type TargetFinish = { state: "unfinished" } | { state: "finished"; finishedAt?: number } | { state: "unreadable" };

const timeOf = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;

function readTargetFinish(binding: InspectorBinding): TargetFinish {
	let text: string;
	try {
		text = readFileSync(join(binding.asyncDir, "status.json"), "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? { state: "finished" } : { state: "unreadable" };
	}
	let status: Record<string, any>;
	try {
		status = JSON.parse(text);
	} catch {
		return { state: "unreadable" };
	}
	if (typeof status !== "object" || status === null) return { state: "unreadable" };
	if (status.runId !== binding.runId) return { state: "finished" };
	const runFinished = FINISHED_RUN_STATES.includes(status.state);
	const step = binding.childIndex === undefined || !Array.isArray(status.steps) ? undefined : status.steps[binding.childIndex];
	const childFinished = binding.childIndex !== undefined && FINISHED_CHILD_STATUSES.includes(step?.status);
	if (!runFinished && !childFinished) return { state: "unfinished" };
	// The child's or run's `endedAt`, then the run's `lastUpdate`.
	const endedAt = timeOf(step?.endedAt) ?? (runFinished ? timeOf(status.endedAt) : undefined);
	return { state: "finished", finishedAt: endedAt ?? timeOf(status.lastUpdate) };
}

/**
 * Whether the user left the inspector runner: Ctrl-D exits it with 0, and Ctrl-C kills it with
 * SIGINT (-1, `signal: interrupt`). Any other exit, other signals included, is a crash.
 */
const leftByUser = (exit: { exitCode: number; error?: string }) =>
	exit.exitCode === 0 || (exit.exitCode === -1 && exit.error === "signal: interrupt");

export interface CloserDeps {
	clock: Clock;
	/** The Parent Pi's current `lingerSeconds`, read at every check. */
	lingerSeconds(): number | "never";
	/** What an inspector's block is doing, from one `process` call. Throws when Rex can't tell. */
	checkBlock(block: InspectorBlock): Promise<BindingState>;
	/** Whether the Parent Pi's state file has entries (an unlocked read). */
	hasEntries(): boolean;
	/** The Parent Pi's entries that count now, and the `session.view` they were checked against. Throws when Rex can't answer. */
	liveEntries(): Promise<{ view: SessionView; entries: StateEntry[] }>;
	/**
	 * Closes an entry's inspector, holding its target's queue and the Parent Pi's lock, if
	 * `due` still holds for its binding as re-read there, undefined once it's gone with its run directory.
	 */
	closeEntry(entry: StateEntry, due: (binding: InspectorBinding | undefined) => boolean): Promise<void>;
}

export interface Closer {
	/** Polls again, if it isn't already, while the state file has entries. */
	wake(): void;
	/** Stops polling for good: no timer stays, and a poll under way closes nothing more. */
	stop(): void;
}

/** Starts a Parent Pi's closer: it polls every `CLOSER_POLL_MS` while the state file has entries. */
export function startCloser(deps: CloserDeps): Closer {
	const { clock } = deps;
	let timer: unknown;
	let polling = false;
	let stopped = false;
	/** When the closer first saw each entry's target Finished, by entry. Kept in memory only, so a reload restarts them. */
	let firstSeenFinished = new Map<string, number>();
	/** When the closer noticed each entry's runner had crashed, by entry. Kept in memory only, so a reload restarts them. */
	let crashNoticed = new Map<string, number>();
	/** Due inspectors the focus rule kept open, by entry. Kept in memory only, so a reload restarts them. */
	let postponements = new Map<string, Postponement>();

	const poll = async () => {
		const live = await deps.liveEntries().catch(() => undefined);
		if (!live) return;
		const { view, entries } = live;
		const lingerSeconds = deps.lingerSeconds();
		const seen = new Map<string, number>();
		const crashed = new Map<string, number>();
		const postponed = new Map<string, Postponement>();
		const closes: { entry: StateEntry; due(binding: InspectorBinding | undefined): boolean }[] = [];
		const carry = <T>(from: Map<string, T>, to: Map<string, T>, key: string) => {
			const value = from.get(key);
			if (value !== undefined) to.set(key, value);
		};
		for (const entry of entries) {
			const inspector = inspectorOf(entry);
			if (!inspector) continue;
			const { binding, block } = inspector;
			const key = `${entry.binding}#${entry.blockId}`;
			// A binding gone with its run directory: the run is gone, so it's Finished.
			const finish: TargetFinish = binding ? readTargetFinish(binding) : { state: "finished" };
			let finishedAt: number | undefined;
			// An unreadable status.json changes nothing, not even when it was first seen Finished.
			if (finish.state === "unreadable") carry(firstSeenFinished, seen, key);
			// A target that's no longer Finished drops its countdown: it isn't carried into `seen`.
			if (finish.state === "finished") {
				const firstSeen = firstSeenFinished.get(key) ?? clock.now();
				seen.set(key, firstSeen);
				finishedAt = finish.finishedAt ?? firstSeen;
			}
			const runner = await deps.checkBlock(block).catch(() => undefined);
			if (!runner) {
				// Rex can't tell: nothing closes this time, and nothing is forgotten.
				carry(crashNoticed, crashed, key);
				carry(postponements, postponed, key);
				continue;
			}
			if (runner.state === "exited" && leftByUser(runner)) {
				closes.push({ entry, due: () => true });
				continue;
			}
			let crashedAt: number | undefined;
			if (runner.state === "exited") {
				crashedAt = crashNoticed.get(key) ?? clock.now();
				crashed.set(key, crashedAt);
			}
			if (lingerSeconds === "never") continue;
			const lingerMs = lingerSeconds * 1000;
			// Finished: counted from whichever is later, the finish or the last request for the inspector.
			// Crashed: counted from when the closer noticed. Whichever deadline comes first applies.
			const due = (current: InspectorBinding | undefined) => {
				const now = clock.now();
				const requestedAt = current ? Date.parse(current.lastRequestedAt) : -Infinity;
				return (finishedAt !== undefined && now >= Math.max(finishedAt, requestedAt) + lingerMs)
					|| (crashedAt !== undefined && now >= crashedAt + lingerMs);
			};
			if (!due(binding)) continue;
			const focusRule = applyFocusRule(postponements.get(key), isFocused(view, entry.blockId), clock.now());
			if (focusRule.close) closes.push({ entry, due });
			else postponed.set(key, focusRule.postponement);
		}
		firstSeenFinished = seen;
		crashNoticed = crashed;
		postponements = postponed;
		for (const { entry, due } of closes) {
			if (stopped) return;
			await deps.closeEntry(entry, due).catch(() => {});
		}
	};

	const wake = () => {
		if (stopped || polling || timer !== undefined || !deps.hasEntries()) return;
		timer = clock.setTimeout(() => {
			timer = undefined;
			polling = true;
			void poll().finally(() => {
				polling = false;
				wake();
			});
		}, CLOSER_POLL_MS);
	};

	wake();
	return {
		wake,
		stop() {
			stopped = true;
			if (timer !== undefined) clock.clearTimeout(timer);
			timer = undefined;
		},
	};
}
