// The Parent Pi state file: which inspectors a Parent Pi (a Rex pane running Pi) placed.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../atomic-json.ts";
import { locateBlock, type SessionView } from "../rex/view.ts";
import { readBindingFile } from "./binding.ts";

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
 * The state as Rex shows it now. `bottom` counts only while it's tiled in the Parent Pi's tab,
 * and a `waiting` entry only while it's in a Floating window there; one moved anywhere else
 * goes to `others`. Any entry whose block is gone, or whose binding names another block, is dropped.
 */
export function checkParentState(state: ParentState, view: SessionView, parentBlockId: string): ParentState {
	const parentWindow = locateBlock(view, parentBlockId)?.window;
	const spotOf = (entry: StateEntry) =>
		readBindingFile(entry.binding)?.blockId === entry.blockId ? locateBlock(view, entry.blockId) : undefined;
	const checked: ParentState = { waiting: [], others: state.others.filter((entry) => spotOf(entry)) };
	const keepIf = (entry: StateEntry, inPlace: (layerKind: string) => boolean): boolean => {
		const spot = spotOf(entry);
		if (!spot) return false;
		if (spot.window === parentWindow && inPlace(spot.layer.kind)) return true;
		checked.others.push(entry);
		return false;
	};
	if (state.bottom && keepIf(state.bottom, (kind) => kind === "tiled")) checked.bottom = state.bottom;
	checked.waiting = state.waiting.filter((entry) => keepIf(entry, (kind) => kind !== "tiled"));
	return checked;
}
