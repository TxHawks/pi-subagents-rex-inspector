// The Parent Pi state file: which inspectors a Parent Pi (a Rex pane running Pi) placed.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../atomic-json.ts";
import { locateBlock, type SessionView } from "../rex/view.ts";
import { type InspectorBinding, readBindingFile } from "./binding.ts";

export interface StateEntry {
	blockId: string;
	/** The entry's binding file path. */
	binding: string;
}

export interface ParentState {
	bottom?: StateEntry;
	/** Most recently swapped out last. */
	waiting: StateEntry[];
	others: StateEntry[];
}

export function stateFilePath(stateRoot: string, parentBlockId: string): string {
	return join(stateRoot, `${parentBlockId.replace(/^block:/, "")}.json`);
}

/** The lock directory, next to the state file, that serializes changes to it across processes. */
export function stateLockPath(stateRoot: string, parentBlockId: string): string {
	return join(stateRoot, `${parentBlockId.replace(/^block:/, "")}.lock`);
}

const isEntry = (value: unknown): value is StateEntry =>
	typeof value === "object" && value !== null
	&& typeof (value as StateEntry).blockId === "string" && typeof (value as StateEntry).binding === "string";

export function readParentState(path: string): ParentState {
	try {
		const data = JSON.parse(readFileSync(path, "utf8"));
		return {
			bottom: isEntry(data?.bottom) ? data.bottom : undefined,
			waiting: Array.isArray(data?.waiting) ? data.waiting.filter(isEntry) : [],
			others: Array.isArray(data?.others) ? data.others.filter(isEntry) : [],
		};
	} catch {
		return { waiting: [], others: [] };
	}
}

/** Every entry: the Bottom pane's, then the Waiting ones, then the others. */
export function entriesOf(state: ParentState): StateEntry[] {
	return [...(state.bottom ? [state.bottom] : []), ...state.waiting, ...state.others];
}

/** Saves the state atomically, in a mode-0700 directory, or deletes the file once it's empty. */
export function writeParentState(path: string, state: ParentState): void {
	if (entriesOf(state).length === 0) {
		rmSync(path, { force: true });
		return;
	}
	writeJsonAtomic(path, state, 0o700);
}

/** The state without `blockId` in any of its lists. */
export function withoutBlock(state: ParentState, blockId: string): ParentState {
	const keep = (entry: StateEntry) => entry.blockId !== blockId;
	return {
		bottom: state.bottom && keep(state.bottom) ? state.bottom : undefined,
		waiting: state.waiting.filter(keep),
		others: state.others.filter(keep),
	};
}

/**
 * The state as Rex shows it now, from `view`, a view of the Parent Pi's session. `bottom`
 * counts only while it's tiled in the Parent Pi's tab, and a `waiting` entry only while it's
 * in a Floating window there. One anywhere else goes to `others`, and so does one the view
 * doesn't show, such as a block moved to another Rex session. An entry is dropped only when
 * its binding names another block, or `isGone` says its block is gone.
 */
export async function checkParentState(
	state: ParentState,
	view: SessionView,
	parentBlockId: string,
	isGone: (binding: InspectorBinding) => Promise<boolean>,
): Promise<ParentState> {
	const parentWindow = locateBlock(view, parentBlockId)?.window;
	/** Where the entry's block is: tiled or floating in the Parent Pi's tab, elsewhere, or undefined once the entry is dropped. */
	const spotOf = async (entry: StateEntry): Promise<"tiled" | "floating" | "elsewhere" | undefined> => {
		const binding = readBindingFile(entry.binding);
		if (binding?.blockId !== entry.blockId) return undefined;
		const spot = locateBlock(view, entry.blockId);
		if (!spot) return await isGone(binding) ? undefined : "elsewhere";
		if (spot.window !== parentWindow) return "elsewhere";
		return spot.layer.kind === "tiled" ? "tiled" : "floating";
	};
	const checked: ParentState = { waiting: [], others: [] };
	for (const entry of state.others) {
		if (await spotOf(entry)) checked.others.push(entry);
	}
	if (state.bottom) {
		const spot = await spotOf(state.bottom);
		if (spot === "tiled") checked.bottom = state.bottom;
		else if (spot) checked.others.push(state.bottom);
	}
	for (const entry of state.waiting) {
		const spot = await spotOf(entry);
		if (spot === "floating") checked.waiting.push(entry);
		else if (spot) checked.others.push(entry);
	}
	return checked;
}
