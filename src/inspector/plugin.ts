import type { Clock } from "../clock.ts";
import { createRexClient, type RexClient, RexError, type Runner } from "../rex/client.ts";
import { findRex } from "../rex/lookup.ts";
import { locateBlock } from "../rex/view.ts";
import { bindingPath, deleteBindingFor, type InspectorBinding, readBinding, readBindingFile, writeBinding } from "./binding.ts";
import { openInBottomPane } from "./bottom-pane.ts";
import { readParentState, type StateEntry, stateFilePath, withoutBlock, writeParentState } from "./parent-state.ts";
import type { InspectorSettings } from "./settings.ts";
import type { InspectorContext, InspectorLaunch, InspectorPlugin, InspectorResult } from "./types.ts";

export interface InspectorDeps {
	runner: Runner;
	clock: Clock;
	/** Directory holding each Parent Pi's state file. */
	stateRoot: string;
	/** The current settings, read on each use. */
	settings(): InspectorSettings;
}

type Target = InspectorContext["target"];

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

const blockLabel = (target: Target) =>
	`pi-inspector-${target.runId}${target.index === undefined ? "" : `-child-${target.index}`}`;

/** The block layout every inspector opens with: pi-subagents' inspector runner, kept open after it exits. */
const inspectorLayout = (ctx: InspectorContext, launch: InspectorLaunch) => ({
	block: { flavor: "com.superlogical.terminal.shell", label: blockLabel(ctx.target), options: {
		shell: "none", command: [launch.executable, ...launch.argv], cwd: ctx.target.status.cwd ?? ctx.cwd,
		exit: { on_completion: false },
	} },
});

function controls(target: Target, launch: InspectorLaunch): string {
	const names = [
		...(target.index === undefined ? [] : ["type guidance"]),
		...(launch.allowSteer ? ["steer <message>"] : []),
		...(launch.allowStop ? ["stop"] : []),
		"status",
	];
	return `Controls inside the inspector: ${names.join(", ")}.`;
}

export function createInspector(deps: InspectorDeps): InspectorPlugin {
	const now = () => new Date(deps.clock.now()).toISOString();
	const rexFor = (ctx: InspectorContext): RexClient => {
		const binary = findRex(ctx.env);
		if (!binary) throw new RexError("REX_UNAVAILABLE", "rex was not found in $REX_BIN_DIR or on PATH");
		return createRexClient(binary, deps.runner);
	};
	const parentStatePath = (parentBlockId: string) => stateFilePath(deps.stateRoot, parentBlockId);

	/** True while the binding's block exists; false once Rex says it's gone. */
	const isAlive = async (rex: RexClient, binding: InspectorBinding): Promise<boolean> => {
		try {
			await rex.blockProcess({ server: binding.server, session: binding.blockId }, binding.blockId);
			return true;
		} catch (error) {
			const gone = error instanceof RexError
				&& (error.code === "NOT_FOUND" || (error.code === "REX_UNAVAILABLE" && error.exitCode === 4));
			if (gone) return false;
			throw error;
		}
	};

	/** Deletes the binding if it still names its block, and drops the block from its Parent Pi's state. */
	const forget = (binding: InspectorBinding, path: string) => {
		deleteBindingFor(path, binding.blockId);
		const statePath = parentStatePath(binding.parentBlockId);
		writeParentState(statePath, withoutBlock(readParentState(statePath), binding.blockId));
	};

	/** Where the inspector is now, read live from Rex. */
	const describeWhere = async (rex: RexClient, binding: InspectorBinding): Promise<string> => {
		const view = await rex.view({ server: binding.server, session: binding.blockId });
		const spot = locateBlock(view, binding.blockId);
		if (!spot) throw new RexError("NOT_FOUND", `block ${binding.blockId} is not in any window`);
		const parentWindow = locateBlock(view, binding.parentBlockId)?.window;
		if (spot.window !== parentWindow) {
			return `in tab "${spot.window.label || `Window ${spot.window.window_id.replace(/^window:/, "").slice(0, 8)}`}"`;
		}
		if (spot.layer.kind !== "tiled") {
			return spot.layer.state === "minimized" ? "waiting in a minimized Floating window" : "in a Floating window";
		}
		const bottom = readParentState(parentStatePath(binding.parentBlockId)).bottom;
		return bottom?.blockId === binding.blockId ? "in the Bottom pane" : "in the Parent Pi's tab";
	};

	return {
		name: "rex",
		available: (ctx) => Boolean(ctx.env.REX_BLOCK),
		owns: (ctx) => readBinding(ctx.target) !== undefined,

		async open(ctx, launch, params) {
			const { target } = ctx;
			const focus = params.focus === true;
			try {
				const rex = rexFor(ctx);
				const probe = await rex.whoami().catch((error: unknown) => {
					throw new RexError("REX_UNAVAILABLE", error instanceof Error ? error.message : String(error));
				});
				const parent = ctx.env.REX_BLOCK;
				if (!parent) throw new RexError("REX_UNAVAILABLE", "REX_BLOCK is not set, so this Pi is not in a Rex pane");
				const path = bindingPath(target.asyncDir, target.index);
				const requestedAt = now();

				const existing = readBinding(target);
				if (existing) {
					if (await isAlive(rex, existing)) {
						if (focus) await rex.focusBlock({ server: existing.server, session: existing.blockId }, existing.blockId);
						writeBinding(path, { ...existing, lastRequestedAt: requestedAt, ...(focus ? { lastFocusedAt: requestedAt } : {}) });
						const where = await describeWhere(rex, existing);
						return result(`Rex inspector ${existing.blockId} for ${targetName(target)} is already open, ${where}${focus ? "; focused it" : ""}.`);
					}
					forget(existing, path);
				}

				const address = { session: parent };
				const statePath = parentStatePath(parent);
				const state = readParentState(statePath);
				const { blockId, nowWaiting } = await openInBottomPane(
					{ rex, address, view: await rex.view(address), parentBlockId: parent },
					state,
					{ binding: path, layout: inspectorLayout(ctx, launch), ratio: (100 - deps.settings().bottomPanePercent) / 100, focus },
				);
				writeBinding(path, {
					schemaVersion: 1,
					kind: "rex-inspector",
					runId: target.runId,
					asyncDir: target.asyncDir,
					...(target.index === undefined ? {} : { childIndex: target.index }),
					...(launch.mission ? { missionId: launch.mission.id, missionPath: launch.mission.path } : {}),
					command: launch.displayCommand,
					blockId,
					parentBlockId: parent,
					server: probe.server,
					rexVersion: probe.rexVersion,
					openedAt: requestedAt,
					...(focus ? { lastFocusedAt: requestedAt } : {}),
					lastRequestedAt: requestedAt,
				});
				writeParentState(statePath, state);
				return result(`Opened read-only Rex inspector ${blockId} for ${targetName(target)} in the Bottom pane. `
					+ (nowWaiting ? `${inspectorName(nowWaiting)} is now waiting in a minimized Floating window. ` : "")
					+ `Closing it does not stop the run.\n${controls(target, launch)}`);
			} catch (error) {
				return errorResult(error);
			}
		},

		async status(ctx) {
			const { target } = ctx;
			const binding = readBinding(target);
			if (!binding) return result(`No Rex inspector binding exists for ${targetName(target)}.`);
			const path = bindingPath(target.asyncDir, target.index);
			try {
				const rex = rexFor(ctx);
				const line = await isAlive(rex, binding)
					? `Rex inspector ${binding.blockId} is open for ${targetName(target)}, ${await describeWhere(rex, binding)}.`
					: `Rex inspector ${binding.blockId} for ${targetName(target)} no longer exists.`;
				return result(`${line}\nRun state: ${target.status.state}\nBinding: ${path}`);
			} catch (error) {
				return errorResult(error);
			}
		},

		async close(ctx) {
			const { target } = ctx;
			const binding = readBinding(target);
			if (!binding) return result(`No Rex inspector binding exists for ${targetName(target)}.`);
			const path = bindingPath(target.asyncDir, target.index);
			try {
				const rex = rexFor(ctx);
				if (!(await isAlive(rex, binding))) {
					forget(binding, path);
					return result(`Rex inspector ${binding.blockId} for ${targetName(target)} was already closed; removed its binding.`);
				}
				const wasBottom = readParentState(parentStatePath(binding.parentBlockId)).bottom?.blockId === binding.blockId;
				await rex.closeBlock({ server: binding.server, session: binding.blockId }, binding.blockId);
				forget(binding, path);
				return result(`Closed Rex inspector ${binding.blockId} for ${targetName(target)}. The run continues.`
					+ (wasBottom ? " The Bottom pane closed." : ""));
			} catch (error) {
				return errorResult(error);
			}
		},
	};
}
