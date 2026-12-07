// The Parent Pi state file: which inspectors a Parent Pi (a Rex pane running Pi) placed.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../atomic-json.ts";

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

/** Saves the state atomically, in a mode-0700 directory, or deletes the file once it's empty. */
export function writeParentState(path: string, state: ParentState): void {
	if (!state.bottom && state.waiting.length === 0 && state.others.length === 0) {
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
