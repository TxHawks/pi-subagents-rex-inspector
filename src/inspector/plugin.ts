import { mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import { createKeyedQueue } from "../keyed-queue.ts";
import { acquireLock } from "../lock-directory.ts";
import { type BlockLayout, type BlockProcess, createRexClient, type RexAddress, type RexClient, RexError, type Runner } from "../rex/client.ts";
import { findRex } from "../rex/lookup.ts";
import { locateBlock, type SessionView, type ViewLayer, type ViewWindow } from "../rex/view.ts";
import {
	bindingPath, type BindingState, deleteBindingFor, type InspectorBinding, type InspectorBlock, readBinding, readBindingFile,
	targetOfBindingPath, writeBinding,
} from "./binding.ts";
import { type BottomPaneSpot, closeInspectorBlock, type InspectorOpening, openInBottomPane, replaceInBottomPane, swapBackIntoBottomPane } from "./bottom-pane.ts";
import { type Closer, startCloser } from "./closer.ts";
import { checkParentState, entriesOf, inspectorOf, type ParentState, readParentState, type StateEntry, stateFilePath, stateLockPath, withoutBlock, writeParentState } from "./parent-state.ts";
import type { InspectorSettings } from "./settings.ts";
import { INSPECTOR_BLOCK_LABEL_PREFIX, openInTab, tabLabel } from "./tab.ts";
import type { InspectorContext, InspectorLaunch, InspectorParams, InspectorPlugin, InspectorResult } from "./types.ts";

export interface InspectorDeps {
	runner: Runner;
	clock: Clock;
	/** Directory holding each Parent Pi's state file. */
	stateRoot: string;
	/** The current settings, read on each use. */
	settings(): InspectorSettings;
}

type Target = InspectorContext["target"];

/** The Pi asking: its pane (`REX_BLOCK`, none outside Rex) and, from `whoami`, its Rex server and session. */
interface Caller {
	blockId?: string;
	probe?: { server: string; sessionId?: string };
}

/** How long a change waits for another process to release a Parent Pi's lock. */
const PARENT_LOCK_WAIT_MS = 10_000;

function result(text: string): InspectorResult {
	return { content: [{ type: "text", text }], details: { mode: "management", results: [] } };
}

function errorResult(error: unknown): InspectorResult {
	const text = error instanceof RexError
		? `Rex inspector error (${error.code}): ${error.message}`
		: `Rex inspector error: ${error instanceof Error ? error.message : String(error)}`;
	return { ...result(text), isError: true };
}

const targetName = (target: Target) =>
	`async run ${target.runId}${target.index === undefined ? "" : ` child ${target.index}`}`;

/** `Run inspector <runId>` or `Child inspector <runId> child <N>`, from the entry's binding. */
function inspectorName(entry: StateEntry): string {
	const binding = readBindingFile(entry.binding);
	if (!binding) return `Rex inspector ${entry.blockId}`;
	return binding.childIndex === undefined
		? `Run inspector ${binding.runId}`
		: `Child inspector ${binding.runId} child ${binding.childIndex}`;
}

/** One queue per target: its run directory's realpath and child index. */
function targetKey(target: Pick<Target, "asyncDir" | "index">): string {
	let asyncDir = target.asyncDir;
	try {
		asyncDir = realpathSync(asyncDir);
	} catch {
		// A missing run directory still has one queue, by its path as given.
	}
	return `${asyncDir}#${target.index ?? "run"}`;
}

const blockLabel = (target: Target) =>
	`${INSPECTOR_BLOCK_LABEL_PREFIX}${target.runId}${target.index === undefined ? "" : `-child-${target.index}`}`;

/**
 * The block layout every inspector opens with: pi-subagents' inspector runner, kept open after it
 * exits. Without `login: false`, Rex starts it through `/usr/bin/login`, which exits 0 whatever
 * the runner did, so a crash would look like Ctrl-D, and the block's pid would be `login`'s.
 */
const inspectorLayout = (ctx: InspectorContext, launch: InspectorLaunch): BlockLayout => ({
	block: { flavor: "com.superlogical.terminal.shell", label: blockLabel(ctx.target), options: {
		shell: "none", login: false, command: [launch.executable, ...launch.argv], cwd: ctx.target.status.cwd ?? ctx.cwd,
		exit: { on_completion: false },
	} },
});

/** A tab's name in results: its label, or `Window` and its id's first 8 characters. */
const tabName = (window: ViewWindow) => window.label || `Window ${window.window_id.replace(/^window:/, "").slice(0, 8)}`;

/**
 * What a result says of focusing an inspector outside the caller's tab: the Rex app doesn't
 * follow focus to another tab or session, so the user may still be looking at their own.
 */
const askedRexToFocus = (tab: string) => `asked Rex to focus it in tab "${tab}" (the Rex app may stay on the current tab)`;

/**
 * Whether the run's `status.json` says it's single-agent, as `ctx.target.status` doesn't carry
 * its `mode`. One that can't be read, has no `mode` or is another run's doesn't.
 */
function isSingleAgentRun(target: Target): boolean {
	try {
		const status = JSON.parse(readFileSync(join(target.asyncDir, "status.json"), "utf8"));
		return status?.runId === target.runId && status.mode === "single";
	} catch {
		return false;
	}
}

/**
 * The controls the inspector runner accepts. Plain guidance is a steer, so it needs `allowSteer`
 * too, and it steers one child: a Child inspector's, or a single-agent run's only one.
 */
function controls(target: Target, launch: InspectorLaunch): string {
	const plainGuidance = launch.allowSteer && (target.index !== undefined || isSingleAgentRun(target));
	const names = [
		...(plainGuidance ? ["type guidance"] : []),
		...(launch.allowSteer ? ["steer <message>"] : []),
		...(launch.allowStop ? ["stop"] : []),
		"status",
	];
	return `Controls inside the inspector: ${names.join(", ")}.`;
}

/** A Rex inspector instance: the plugin pi-subagents calls, and the Parent Pi's own duties. */
export interface Inspector {
	plugin: InspectorPlugin;
	/**
	 * On quit: closes every inspector in this Parent Pi's state, wherever it is now, with no
	 * swap-back, deletes their bindings and then the state file. A Stale pane is left open,
	 * and an inspector Rex can't check is left alone. Each inspector is addressed by its own
	 * block, so this works after the Parent Pi's pane is gone.
	 *
	 * When Rex hangs up the Parent Pi's pane, it kills Pi about 0.9 s after SIGHUP, so this makes
	 * only the Rex calls it must, each round at once: every `process` check, then every close.
	 * Files go last, so a Pi killed sooner leaves every inspector it didn't close still bound.
	 */
	closeParentPiInspectors(env: NodeJS.ProcessEnv, parentBlockId: string): Promise<void>;
	/**
	 * Starts this Parent Pi's closer, replacing any earlier one. It polls while the Parent Pi's
	 * state file has entries, and wakes again after each open.
	 */
	startCloser(env: NodeJS.ProcessEnv, parentBlockId: string): void;
	/** Stops the closer and its timer. */
	stopCloser(): void;
}

export function createInspector(deps: InspectorDeps): Inspector {
	const now = () => new Date(deps.clock.now()).toISOString();
	/** A client for the `rex` that `env` finds: in `$REX_BIN_DIR`, then on `PATH`. */
	const rexClient = (env: NodeJS.ProcessEnv): RexClient => {
		const binary = findRex(env);
		if (!binary) throw new RexError("REX_UNAVAILABLE", "rex was not found in $REX_BIN_DIR or on PATH");
		return createRexClient(binary, deps.runner);
	};
	/** A new Bottom pane's split ratio, from the current settings: the Parent Pi's share. */
	const bottomPaneRatio = () => (100 - deps.settings().bottomPanePercent) / 100;
	const targetQueue = createKeyedQueue();
	const parentQueue = createKeyedQueue();
	const parentStatePath = (parentBlockId: string) => stateFilePath(deps.stateRoot, parentBlockId);

	/**
	 * Runs `action` holding the Parent Pi's queue in this process and its lock across
	 * processes, so its state changes one at a time. The state file is written only in here.
	 */
	const withParentLock = <T>(parentBlockId: string, action: (statePath: string) => Promise<T>): Promise<T> =>
		parentQueue.run(parentBlockId, async () => {
			mkdirSync(deps.stateRoot, { recursive: true, mode: 0o700 });
			const release = await acquireLock(stateLockPath(deps.stateRoot, parentBlockId), deps.clock, PARENT_LOCK_WAIT_MS);
			if (!release) {
				throw new Error(`another Pi kept the Parent Pi ${parentBlockId}'s inspectors locked for ${PARENT_LOCK_WAIT_MS / 1000} s; try again.`);
			}
			try {
				return await action(stateFilePath(deps.stateRoot, parentBlockId));
			} finally {
				release();
			}
		});

	/**
	 * What an inspector's block, such as a binding's, is doing, from one `process` call.
	 * Throws when Rex can't answer: the block's state is then unknown.
	 */
	const checkBlock = async (rex: RexClient, block: InspectorBlock): Promise<BindingState> => {
		let process: BlockProcess;
		try {
			process = await rex.blockProcess({ server: block.server, session: block.blockId }, block.blockId);
		} catch (error) {
			const gone = error instanceof RexError
				&& (error.code === "NOT_FOUND" || (error.code === "REX_UNAVAILABLE" && error.exitCode === 4));
			if (gone) return { state: "gone" };
			throw error;
		}
		if (block.runnerPid !== undefined && process.pid !== undefined && process.pid !== block.runnerPid) return { state: "stale" };
		if (process.lastExit) return { state: "exited", ...process.lastExit };
		return { state: "alive" };
	};

	/** Whether Rex says an inspector's block is gone. One Rex can't check isn't. */
	const isGone = (rex: RexClient, block: InspectorBlock): Promise<boolean> =>
		checkBlock(rex, block).then((found) => found.state === "gone", () => false);

	/**
	 * A view of the Parent Pi's session, on `address`'s server. Once the Parent Pi's pane is
	 * gone there's no such session, so it's a view of the session `address` reaches instead.
	 */
	const parentPiView = async (rex: RexClient, parentBlockId: string, address: RexAddress): Promise<SessionView> => {
		try {
			return await rex.view({ server: address.server, session: parentBlockId });
		} catch (error) {
			if (error instanceof RexError && error.code === "NOT_FOUND") return rex.view(address);
			throw error;
		}
	};

	/**
	 * Runs `change` on a Parent Pi's state, checked live against a view of the Parent Pi's
	 * session, then saves what `change` left in it. `change` acts in Rex through `address`.
	 */
	const changeParentState = <T>(
		parentBlockId: string,
		rex: RexClient,
		address: RexAddress,
		change: (state: ParentState, spot: BottomPaneSpot) => Promise<T>,
	): Promise<T> => withParentLock(parentBlockId, async (statePath) => {
		const view = await parentPiView(rex, parentBlockId, address);
		const state = await checkParentState(readParentState(statePath), view, parentBlockId,
			(block) => isGone(rex, { server: address.server, ...block }));
		const value = await change(state, { rex, address, view, parentBlockId });
		writeParentState(statePath, state);
		return value;
	});

	/**
	 * Deletes the binding at `path` if it still names the block, and drops the block from its
	 * Parent Pi's state, leaving the block alone: Rex says it's gone or no longer runs the inspector.
	 */
	const forget = async (inspector: Pick<InspectorBinding, "parentBlockId" | "blockId">, path: string) => {
		deleteBindingFor(path, inspector.blockId);
		await withParentLock(inspector.parentBlockId, async (statePath) => {
			writeParentState(statePath, withoutBlock(readParentState(statePath), inspector.blockId));
		});
	};

	/**
	 * Where the inspector is now, read live from Rex, as the caller sees it: another Parent
	 * Pi's spots read "another Pi's", and a session or server other than the caller's is named.
	 * Also its tab's name, when that isn't the tab of the caller's pane.
	 */
	const locateForCaller = async (rex: RexClient, binding: InspectorBinding, caller: Caller): Promise<{ where: string; otherTab?: string }> => {
		const view = await rex.view({ server: binding.server, session: binding.blockId });
		const spot = locateBlock(view, binding.blockId);
		if (!spot) throw new RexError("NOT_FOUND", `block ${binding.blockId} is not in any window`);
		// A caller in another session, or on another server, has no pane in this view.
		const inCallerTab = caller.blockId !== undefined && locateBlock(view, caller.blockId)?.window === spot.window;
		const otherTab = inCallerTab ? undefined : tabName(spot.window);
		const where = spotPhrase(view, spot, binding, caller.blockId);
		if (!caller.probe) return { where, otherTab };
		if (caller.probe.server !== binding.server) return { where: `${where} on Rex server ${binding.server}`, otherTab };
		const otherSession = caller.probe.sessionId !== undefined && view.session_id !== undefined && view.session_id !== caller.probe.sessionId;
		return { where: otherSession ? `${where} in Rex session "${view.label || view.session_id}"` : where, otherTab };
	};

	/** Where the inspector is now, as the caller sees it: see `locateForCaller`. */
	const describeWhere = async (rex: RexClient, binding: InspectorBinding, caller: Caller): Promise<string> =>
		(await locateForCaller(rex, binding, caller)).where;

	/**
	 * Where the inspector's block is, relative to its Parent Pi: see `describeWhere`. Every
	 * inspector whose Parent Pi isn't the caller, an Orphan's too, reads "another Pi's".
	 */
	const spotPhrase = (view: SessionView, spot: { window: ViewWindow; layer: ViewLayer }, binding: InspectorBinding, callerBlockId: string | undefined): string => {
		const own = binding.parentBlockId === callerBlockId;
		const tab = tabName(spot.window);
		const inTab = own ? `in tab "${tab}"` : `in another Pi's tab "${tab}"`;
		if (spot.window !== locateBlock(view, binding.parentBlockId)?.window) return inTab;
		if (spot.layer.kind !== "tiled") {
			const window = own ? "a" : "another Pi's";
			return spot.layer.state === "minimized" ? `waiting in ${window} minimized Floating window` : `in ${window} Floating window`;
		}
		const bottom = readParentState(parentStatePath(binding.parentBlockId)).bottom;
		if (bottom?.blockId === binding.blockId) return own ? "in the Bottom pane" : "in another Pi's Bottom pane";
		return own ? "in the Parent Pi's tab" : inTab;
	};

	/** The Pi asking, for `describeWhere`: its pane and, inside Rex, its server and session. A failed probe names neither. */
	const callerOf = async (rex: RexClient, ctx: InspectorContext): Promise<Caller> => {
		const blockId = ctx.env.REX_BLOCK || undefined;
		return { blockId, probe: blockId ? await rex.whoami().catch(() => undefined) : undefined };
	};

	/** Opens or reuses the target's inspector. Callers hold the target's queue. */
	const openInspector = async (ctx: InspectorContext, launch: InspectorLaunch, params: InspectorParams): Promise<InspectorResult> => {
		const { target } = ctx;
		const focus = params.focus === true;
		try {
			const rex = rexClient(ctx.env);
			const probe = await rex.whoami().catch((error: unknown) => {
				throw new RexError("REX_UNAVAILABLE", error instanceof Error ? error.message : String(error));
			});
			const parent = ctx.env.REX_BLOCK;
			if (!parent) throw new RexError("REX_UNAVAILABLE", "REX_BLOCK is not set, so this Pi is not in a Rex pane");
			const path = bindingPath(target.asyncDir, target.index);
			const requestedAt = now();

			const existing = readBinding(target);
			const found = existing && await checkBlock(rex, existing);
			if (existing) {
				if (found?.state === "alive") {
					const address = { server: existing.server, session: existing.blockId };
					const swapped = existing.parentBlockId !== parent ? undefined : await changeParentState(parent, rex, address, async (state, spot) => {
						const waiting = state.waiting.find((entry) => entry.blockId === existing.blockId);
						return waiting && swapBackIntoBottomPane(spot, state, waiting, bottomPaneRatio());
					});
					if (focus) await rex.focusBlock(address, existing.blockId);
					writeBinding(path, { ...existing, lastRequestedAt: requestedAt, ...(focus ? { lastFocusedAt: requestedAt } : {}) });
					if (swapped) {
						return result(`Rex inspector ${existing.blockId} for ${targetName(target)} was waiting; swapped it back into the Bottom pane${focus ? "; focused it" : ""}.`
							+ (swapped.nowWaiting ? ` ${inspectorName(swapped.nowWaiting)} is now waiting.` : ""));
					}
					const { where, otherTab } = await locateForCaller(rex, existing, { blockId: parent, probe });
					const focusPhrase = !focus ? "" : otherTab === undefined ? "; focused it" : `; ${askedRexToFocus(otherTab)}`;
					const staysThere = existing.parentBlockId === parent ? "" : "; it stays there";
					return result(`Rex inspector ${existing.blockId} for ${targetName(target)} is already open, ${where}${focusPhrase}${staysThere}.`);
				}
				// Gone or Stale: forget the binding. An exited inspector of this Parent Pi closes, or is replaced in place, under the lock below.
				if (found?.state !== "exited") await forget(existing, path);
			}
			const exited = found?.state === "exited" ? existing : undefined;
			const exitedHere = exited?.parentBlockId === parent ? exited : undefined;
			if (exited && !exitedHere) {
				// Another Pi's: close it first under that Pi's lock, so its previous inspector swaps back. Never hold two Parent Pi locks.
				await changeParentState(exited.parentBlockId, rex, { server: exited.server, session: exited.blockId },
					(state, spot) => closeInspectorBlock(spot, state, exited.blockId));
			}

			const address = { session: parent };
			const tab = deps.settings().placement === "tab" ? tabLabel(target) : undefined;
			const { blockId, nowWaiting, inPlace } = await changeParentState(parent, rex, address, async (state, spot) => {
				const opening: InspectorOpening = { binding: path, layout: inspectorLayout(ctx, launch), focus };
				// An exited inspector in this Pi's Bottom pane is replaced there, whatever the Placement.
				const inPlace = exitedHere !== undefined && state.bottom?.blockId === exitedHere.blockId;
				if (exitedHere && !inPlace) await closeInspectorBlock(spot, state, exitedHere.blockId);
				const placed: { blockId: string; nowWaiting?: StateEntry } = inPlace
					? await replaceInBottomPane(spot, state, exitedHere.blockId, opening)
					: tab === undefined
						? await openInBottomPane(spot, state, { ...opening, ratio: bottomPaneRatio() })
						: await openInTab(spot, state, { ...opening, label: tab });
				const runnerPid = await rex.blockProcess(address, placed.blockId).then((process) => process.pid, () => undefined);
				// The state entry keeps the runner pid too, as it outlives a binding deleted with its run directory.
				const entry = entriesOf(state).find((candidate) => candidate.blockId === placed.blockId);
				if (entry && runnerPid !== undefined) entry.runnerPid = runnerPid;
				writeBinding(path, {
					schemaVersion: 1,
					kind: "rex-inspector",
					runId: target.runId,
					asyncDir: target.asyncDir,
					...(target.index === undefined ? {} : { childIndex: target.index }),
					...(launch.mission ? { missionId: launch.mission.id, missionPath: launch.mission.path } : {}),
					command: launch.displayCommand,
					blockId: placed.blockId,
					parentBlockId: parent,
					server: probe.server,
					rexVersion: probe.rexVersion,
					...(runnerPid === undefined ? {} : { runnerPid }),
					openedAt: requestedAt,
					...(focus ? { lastFocusedAt: requestedAt } : {}),
					lastRequestedAt: requestedAt,
				});
				return { ...placed, inPlace };
			});
			// A new tab is never the caller's, so focus there is only asked of Rex.
			const where = inPlace || tab === undefined ? "in the Bottom pane"
				: focus ? `and ${askedRexToFocus(tab)}` : `in background tab "${tab}"`;
			// Without steer or stop, the runner only shows the run: nothing typed in it can change the run.
			const readOnly = !launch.allowSteer && !launch.allowStop ? "read-only " : "";
			return result(`Opened ${readOnly}Rex inspector ${blockId} for ${targetName(target)} ${where}. `
				+ (nowWaiting ? `${inspectorName(nowWaiting)} is now waiting in a minimized Floating window. ` : "")
				+ (exited ? "Replaced an inspector that had exited. " : "")
				+ (found?.state === "stale" ? "The old pane no longer ran the inspector and was left open. " : "")
				+ `Closing it does not stop the run.\n${controls(target, launch)}`);
		} catch (error) {
			return errorResult(error);
		}
	};

	/** Closes the target's inspector. Callers hold the target's queue. */
	const closeInspector = async (ctx: InspectorContext): Promise<InspectorResult> => {
		const { target } = ctx;
		const binding = readBinding(target);
		if (!binding) return result(`No Rex inspector binding exists for ${targetName(target)}.`);
		const path = bindingPath(target.asyncDir, target.index);
		try {
			const rex = rexClient(ctx.env);
			const found = await checkBlock(rex, binding);
			if (found.state === "gone") {
				await forget(binding, path);
				return result(`Rex inspector ${binding.blockId} for ${targetName(target)} was already closed; removed its binding.`);
			}
			if (found.state === "stale") {
				await forget(binding, path);
				return result(`Rex pane ${binding.blockId} no longer runs the inspector for ${targetName(target)}; removed the stale binding and left the pane open.`);
			}
			const address = { server: binding.server, session: binding.blockId };
			const closed = await changeParentState(binding.parentBlockId, rex, address,
				(state, spot) => closeInspectorBlock(spot, state, binding.blockId));
			deleteBindingFor(path, binding.blockId);
			return result(`Closed Rex inspector ${binding.blockId} for ${targetName(target)}. The run continues.`
				+ (closed.swappedBack ? ` ${inspectorName(closed.swappedBack)} swapped back into the Bottom pane.`
					: closed.fromBottomPane ? " The Bottom pane closed." : ""));
		} catch (error) {
			return errorResult(error);
		}
	};

	const closeParentPiInspectors = async (env: NodeJS.ProcessEnv, parentBlockId: string) => {
		let rex: RexClient;
		try {
			rex = rexClient(env);
		} catch {
			return; // Without rex there's nothing this Pi can close.
		}
		const entries = entriesOf(readParentState(parentStatePath(parentBlockId)));
		await targetQueue.runAll(entries.map((entry) => targetKey(targetOfBindingPath(entry.binding))), async () => {
			const checked = await Promise.all(entries.flatMap((entry) => {
				const inspector = inspectorOf(entry);
				return inspector ? [checkBlock(rex, inspector.block).then(({ state }) => ({ entry, block: inspector.block, state }), () => undefined)] : [];
			}));
			// An entry's binding can go once its block is closed, gone or Stale; not when Rex couldn't check or close it.
			const done = await Promise.all(checked.map(async (inspector) => {
				if (!inspector) return undefined;
				const { entry, block, state } = inspector;
				if (state === "alive" || state === "exited") {
					try {
						await rex.closeBlock({ server: block.server, session: entry.blockId }, entry.blockId);
					} catch {
						return undefined;
					}
				}
				return entry;
			}));
			for (const entry of done) {
				if (entry) deleteBindingFor(entry.binding, entry.blockId);
			}
		});
		await withParentLock(parentBlockId, async (statePath) => rmSync(statePath, { force: true }));
	};

	let closer: Closer | undefined;
	const stopCloser = () => {
		closer?.stop();
		closer = undefined;
	};
	const startParentPiCloser = (env: NodeJS.ProcessEnv, parentBlockId: string) => {
		stopCloser();
		const statePath = parentStatePath(parentBlockId);
		closer = startCloser({
			clock: deps.clock,
			lingerSeconds: () => deps.settings().lingerSeconds,
			checkBlock: (block) => checkBlock(rexClient(env), block),
			hasEntries: () => entriesOf(readParentState(statePath)).length > 0,
			async liveEntries() {
				const rex = rexClient(env);
				const view = await rex.view({ session: parentBlockId });
				const state = await checkParentState(readParentState(statePath), view, parentBlockId, (block) => isGone(rex, block));
				return { view, entries: entriesOf(state) };
			},
			closeEntry: (entry, due) => targetQueue.run(targetKey(targetOfBindingPath(entry.binding)), async () => {
				const inspector = inspectorOf(entry);
				if (!inspector || !due(inspector.binding)) return;
				const rex = rexClient(env);
				const found = await checkBlock(rex, inspector.block);
				if (found.state === "gone" || found.state === "stale") {
					await forget({ parentBlockId, blockId: entry.blockId }, entry.binding);
					return;
				}
				await changeParentState(parentBlockId, rex, { server: inspector.block.server, session: entry.blockId },
					(state, spot) => closeInspectorBlock(spot, state, entry.blockId));
				deleteBindingFor(entry.binding, entry.blockId);
			}),
		});
	};

	const plugin: InspectorPlugin = {
		name: "rex",
		available: (ctx) => Boolean(ctx.env.REX_BLOCK),
		owns: (ctx) => readBinding(ctx.target) !== undefined,

		open: async (ctx, launch, params) => {
			const opened = await targetQueue.run(targetKey(ctx.target), () => openInspector(ctx, launch, params));
			closer?.wake();
			return opened;
		},

		async status(ctx) {
			const { target } = ctx;
			const binding = readBinding(target);
			if (!binding) return result(`No Rex inspector binding exists for ${targetName(target)}.`);
			const path = bindingPath(target.asyncDir, target.index);
			try {
				const rex = rexClient(ctx.env);
				const found = await checkBlock(rex, binding);
				const name = targetName(target);
				let line: string;
				switch (found.state) {
					case "alive":
						line = `Rex inspector ${binding.blockId} is open for ${name}, ${await describeWhere(rex, binding, await callerOf(rex, ctx))}.`;
						break;
					case "exited":
						line = `Rex inspector ${binding.blockId} for ${name} has exited (code ${found.exitCode}); its pane is still open, ${await describeWhere(rex, binding, await callerOf(rex, ctx))}.`;
						break;
					case "gone":
						line = `Rex inspector ${binding.blockId} for ${name} no longer exists.`;
						break;
					case "stale":
						line = `Rex pane ${binding.blockId} for ${name} no longer runs the inspector (Rex probably restarted); the binding is stale.`;
						break;
				}
				return result(`${line}\nRun state: ${target.status.state}\nBinding: ${path}`);
			} catch (error) {
				return errorResult(error);
			}
		},

		close: (ctx) => targetQueue.run(targetKey(ctx.target), () => closeInspector(ctx)),
	};
	return { plugin, closeParentPiInspectors, startCloser: startParentPiCloser, stopCloser };
}
