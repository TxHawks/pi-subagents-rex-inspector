import { spawn } from "node:child_process";
import type { SessionView } from "./view.ts";

export interface CommandResult {
	code: number | null;
	stdout: string;
	stderr: string;
}

export type Runner = (binary: string, args: string[], options?: { signal?: AbortSignal }) => Promise<CommandResult>;

export type RexErrorCode = "REX_UNAVAILABLE" | "TIMEOUT" | "NOT_FOUND" | "VALIDATION_ERROR";

export class RexError extends Error {
	/** `rex`'s exit code, when it ran: 3 means a target wasn't found, 4 that the server wasn't reachable. */
	constructor(readonly code: RexErrorCode, message: string, readonly exitCode?: number | null) {
		super(message);
	}
}

/**
 * Where a Rex call goes: `session` is anything Rex accepts as a session, such as a block id
 * in it. Without `server`, the call goes to the server the Pi process's env names.
 */
export interface RexAddress {
	server?: string;
	session: string;
}

/** A new block's layout, as Rex's `session.new_split`, `new_layer` and `new_window` take it. */
export interface BlockLayout {
	block: { flavor: string; label: string; options: Record<string, unknown> };
}

export interface BlockProcess {
	pid?: number;
	/**
	 * Set once the block's program has exited; a keep-open block stays open after that. A
	 * program killed by a signal exits with -1 and an `error` such as `signal: interrupt`.
	 */
	lastExit?: { exitCode: number; error?: string };
}

function failure(result: CommandResult): RexError {
	const message = result.stderr.trim().replace(/^Error: /, "") || `rex exited with code ${result.code}`;
	const code: RexErrorCode = /timed out|deadline exceeded/.test(message) ? "TIMEOUT"
		: result.code === 4 ? "REX_UNAVAILABLE"
		: result.code === 3 ? "NOT_FOUND"
		: "VALIDATION_ERROR";
	return new RexError(code, message, result.code);
}

export function createRexClient(binary: string, runner: Runner) {
	const run = async (args: string[], server?: string): Promise<unknown> => {
		let result: CommandResult;
		try {
			result = await runner(binary, ["--autostart=false", "--timeout", "3s", ...(server ? ["-S", server] : []), ...args]);
		} catch (error) {
			throw new RexError("REX_UNAVAILABLE", `could not run ${binary}: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (result.code !== 0) throw failure(result);
		try {
			return result.stdout.trim() ? JSON.parse(result.stdout) : {};
		} catch {
			throw new RexError("VALIDATION_ERROR", `rex ${args.slice(0, 2).join(" ")} returned output that isn't JSON`);
		}
	};
	const api = (address: RexAddress, method: string, params: object = {}) =>
		run(["api", "call", "-s", address.session, method, JSON.stringify(params)], address.server) as Promise<Record<string, unknown>>;
	return {
		/** The probe: the server's endpoint, Rex's version, and the caller's session when it runs in a Rex pane. */
		async whoami(): Promise<{ server: string; rexVersion: string; sessionId?: string }> {
			const data = await run(["whoami", "--json"]) as Record<string, unknown>;
			if (typeof data.endpoint !== "string") throw new RexError("VALIDATION_ERROR", "rex whoami returned no endpoint");
			return {
				server: data.endpoint,
				rexVersion: typeof data.rex_version === "string" ? data.rex_version : "unknown",
				...(typeof data.session_id === "string" ? { sessionId: data.session_id } : {}),
			};
		},
		view: (address: RexAddress) => api(address, "session.view") as Promise<unknown> as Promise<SessionView>,
		/** Opens a split next to `anchor_id` and returns the new block's id. */
		async newSplit(address: RexAddress, params: {
			anchor_id: string;
			direction: "vertical";
			side: "after";
			ratio: number;
			layout: BlockLayout;
			focus: boolean;
		}): Promise<string> {
			const data = await api(address, "session.new_split", params);
			const blockId = Array.isArray(data.block_ids) ? data.block_ids[0] : undefined;
			if (typeof blockId !== "string") throw new RexError("VALIDATION_ERROR", "session.new_split returned no block id");
			return blockId;
		},
		/** Opens a Floating window over a tab and returns its layer and block ids. */
		async newLayer(address: RexAddress, params: {
			window_id: string;
			bounds: number[];
			layout: BlockLayout;
			focus: false;
		}): Promise<{ layerId: string; blockId: string }> {
			const data = await api(address, "session.new_layer", params);
			const blockId = Array.isArray(data.block_ids) ? data.block_ids[0] : undefined;
			if (typeof data.layer_id !== "string" || typeof blockId !== "string") {
				throw new RexError("VALIDATION_ERROR", "session.new_layer returned no layer or block id");
			}
			return { layerId: data.layer_id, blockId };
		},
		/** Opens a new tab, at the end of the tab order, and returns its window and block ids. */
		async newWindow(address: RexAddress, params: {
			window_label: string;
			layout: BlockLayout;
			focus: boolean;
		}): Promise<{ windowId: string; blockId: string }> {
			const data = await api(address, "session.new_window", params);
			const blockId = Array.isArray(data.block_ids) ? data.block_ids[0] : undefined;
			if (typeof data.window_id !== "string" || typeof blockId !== "string") {
				throw new RexError("VALIDATION_ERROR", "session.new_window returned no window or block id");
			}
			return { windowId: data.window_id, blockId };
		},
		/** Moves a tab to just before another tab in the tab order. */
		async moveWindow(address: RexAddress, windowId: string, beforeWindowId: string): Promise<void> {
			await api(address, "session.move_window", { window_id: windowId, before_window_id: beforeWindowId });
		},
		/** Swaps two blocks' places, keeping every split size. */
		async swapBlocks(address: RexAddress, blockId: string, otherBlockId: string): Promise<void> {
			await api(address, "session.swap_blocks", { block_id: blockId, other_block_id: otherBlockId });
		},
		/** Moves a block beside `anchor_block_id`, splitting the anchor's pane. A Floating window it empties goes away. */
		async moveBlock(address: RexAddress, params: {
			block_id: string;
			anchor_block_id: string;
			direction: "vertical";
			side: "after";
			ratio: number;
		}): Promise<void> {
			await api(address, "session.move_block", params);
		},
		async minimizeLayer(address: RexAddress, layerId: string): Promise<void> {
			await api(address, "session.set_layer_state", { layer_id: layerId, state: "minimized" });
		},
		async focusBlock(address: RexAddress, blockId: string): Promise<void> {
			await api(address, "session.focus_block", { block_id: blockId });
		},
		/** The block's program, or a NOT_FOUND error once the block is gone. */
		async blockProcess(address: RexAddress, blockId: string): Promise<BlockProcess> {
			const data = await run(["block", "call", "-s", address.session, "-b", blockId, "process"], address.server) as {
				child?: { pid?: unknown };
				last_exit?: { exit_code?: unknown; error?: unknown } | null;
			};
			const exitCode = data.last_exit?.exit_code;
			const error = data.last_exit?.error;
			return {
				pid: typeof data.child?.pid === "number" ? data.child.pid : undefined,
				...(typeof exitCode === "number" ? { lastExit: { exitCode, ...(typeof error === "string" ? { error } : {}) } } : {}),
			};
		},
		async closeBlock(address: RexAddress, blockId: string): Promise<void> {
			await run(["block", "close", blockId, "-s", address.session], address.server);
		},
	};
}

export type RexClient = ReturnType<typeof createRexClient>;

export const runCommand: Runner = (binary, args, options) => new Promise((resolve, reject) => {
	const proc = spawn(binary, args, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
	let stdout = "";
	let stderr = "";
	let killTimer: ReturnType<typeof setTimeout> | undefined;
	const abort = () => {
		proc.kill("SIGTERM");
		killTimer = setTimeout(() => proc.kill("SIGKILL"), 500);
	};
	const cleanup = () => {
		options?.signal?.removeEventListener("abort", abort);
		if (killTimer) clearTimeout(killTimer);
	};
	proc.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
	proc.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
	proc.on("error", (error) => { cleanup(); reject(error); });
	proc.on("close", (code) => { cleanup(); resolve({ code, stdout, stderr }); });
	if (options?.signal?.aborted) abort();
	else options?.signal?.addEventListener("abort", abort, { once: true });
});
