// The Inspector binding: the on-disk record, next to the run, that an inspector is open.
import { readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { writeJsonAtomic } from "../atomic-json.ts";
import type { InspectorContext } from "./types.ts";

export interface InspectorBinding {
	schemaVersion: 1;
	kind: "rex-inspector";
	runId: string;
	asyncDir: string;
	childIndex?: number;
	missionId?: string;
	missionPath?: string;
	command: string;
	blockId: string;
	/** `$REX_BLOCK` at open: the Parent Pi. */
	parentBlockId: string;
	server: string;
	rexVersion: string;
	/** The inspector runner's pid, from `process` right after the block opened; left out if that call failed. */
	runnerPid?: number;
	openedAt: string;
	lastFocusedAt?: string;
	lastRequestedAt: string;
}

/**
 * An inspector's block, as Rex is asked about it: its id, its server (the caller's when not
 * given), and the runner pid it opened with, which tells it apart from a pane Rex restarted.
 */
export type InspectorBlock = Pick<InspectorBinding, "blockId" | "runnerPid"> & { server?: string };

/**
 * What a binding's block is doing. An Exited one's `error` is Rex's, e.g. `signal: interrupt`.
 * A binding whose state Rex can't tell is Unknown: the check throws.
 */
export type BindingState =
	| { state: "alive" }
	| { state: "exited"; exitCode: number; error?: string }
	| { state: "gone" }
	| { state: "stale" };

export function bindingPath(asyncDir: string, index: number | undefined): string {
	return join(asyncDir, "inspectors", index === undefined ? "rex.json" : `rex-${index}.json`);
}

/** The run directory and child index a binding file's path names: the inverse of `bindingPath`. */
export function targetOfBindingPath(path: string): { asyncDir: string; index?: number } {
	const index = /^rex-(\d+)\.json$/.exec(basename(path))?.[1];
	return { asyncDir: dirname(dirname(path)), ...(index === undefined ? {} : { index: Number(index) }) };
}

function parse(value: unknown): InspectorBinding | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const binding = value as Partial<InspectorBinding>;
	const isString = (field: unknown) => typeof field === "string" && field !== "";
	if (binding.schemaVersion !== 1 || binding.kind !== "rex-inspector") return undefined;
	if (binding.childIndex !== undefined && (!Number.isInteger(binding.childIndex) || binding.childIndex < 0)) return undefined;
	const required = [binding.runId, binding.asyncDir, binding.command, binding.blockId, binding.parentBlockId,
		binding.server, binding.rexVersion, binding.openedAt, binding.lastRequestedAt];
	return required.every(isString) ? binding as InspectorBinding : undefined;
}

export function readBindingFile(path: string): InspectorBinding | undefined {
	try {
		return parse(JSON.parse(readFileSync(path, "utf8")));
	} catch {
		return undefined;
	}
}

/** The target's binding, if it parses and names this run, child and run directory. */
export function readBinding(target: InspectorContext["target"]): InspectorBinding | undefined {
	const binding = readBindingFile(bindingPath(target.asyncDir, target.index));
	if (!binding || binding.runId !== target.runId || binding.childIndex !== target.index) return undefined;
	try {
		return realpathSync(binding.asyncDir) === realpathSync(target.asyncDir) ? binding : undefined;
	} catch {
		return undefined;
	}
}

export function writeBinding(path: string, binding: InspectorBinding): void {
	writeJsonAtomic(path, binding);
}

/** Deletes the binding only if it still names `blockId`. */
export function deleteBindingFor(path: string, blockId: string): void {
	if (readBindingFile(path)?.blockId === blockId) rmSync(path, { force: true });
}
