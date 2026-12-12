// A minimal in-memory Rex behind the command-runner boundary: one server, a session (and a
// second one only once a test moves a block there), tabs (windows) holding tiled blocks and
// Floating windows (layers), each block with a runner pid and exit, and focus.
// It answers only the `rex` calls the plugin makes, and refuses any call without
// `--autostart=false --timeout 3s` or addressed to a session it can't resolve.
import type { CommandResult, Runner } from "../rex/client.ts";

export const PARENT_BLOCK = "block:0190a0b1-0000-7000-8000-000000000001";
export const FAKE_REX_SERVER = "unix:///fake/rex/server.sock";
const SESSION = { id: "session:0190a0b1-0000-7000-8000-0000000000aa", label: "fake" };
const ANOTHER_SESSION = { id: "session:0190a0b1-0000-7000-8000-0000000000bb", label: "fake 2" };

type LayoutNode =
	| { block_id: string }
	| { split: { split_id: string; direction: string; ratio: number; before: LayoutNode; after: LayoutNode } };

interface FakeBlock {
	id: string;
	label: string;
	cwd?: string;
	keepOpen: boolean;
	/** Whether Rex starts its program through `/usr/bin/login`, as it does unless asked for `login: false`. */
	login: boolean;
	pid: number;
	/** How its program exited, once it has; the block stays open (keep-open). */
	lastExit?: { exit_code: number; error?: string };
}

interface FakeLayer {
	id: string;
	kind: "tiled" | "floating";
	bounds: number[];
	minimized: boolean;
	layout: LayoutNode;
}

interface FakeWindow {
	id: string;
	session: { id: string; label: string };
	label: string;
	/** The tiled layer first (gone once its last block has), then Floating windows back to front. */
	layers: FakeLayer[];
	focused: string;
}

/** What a user sees of a tab's panes: a block's label, or a split of two parts. */
export type PaneView = string | { direction: string; ratio: number; before: PaneView; after: PaneView };

const ok = (data: unknown = {}): CommandResult => ({ code: 0, stdout: JSON.stringify(data), stderr: "" });
const fail = (code: number, message: string): CommandResult => ({ code, stdout: "", stderr: `Error: ${message}\n` });

/** A call's kind: an API method such as `session.view`, `process`, `close` or `whoami`. */
function callOf(args: string[]): string | undefined {
	const [verb, ...more] = args.slice(args[3] === "-S" ? 5 : 3);
	if (verb === "api") return more[3];
	if (verb === "block") return more[0] === "call" ? more.at(-1) : more[0];
	return verb;
}

function leaves(node: LayoutNode): string[] {
	return "block_id" in node ? [node.block_id] : [...leaves(node.split.before), ...leaves(node.split.after)];
}

function without(node: LayoutNode, blockId: string): LayoutNode | undefined {
	if ("block_id" in node) return node.block_id === blockId ? undefined : node;
	const before = without(node.split.before, blockId);
	const after = without(node.split.after, blockId);
	if (!before || !after) return before ?? after;
	return { split: { ...node.split, before, after } };
}

export function createFakeRex() {
	let nextId = 0;
	let revision = 1;
	const id = (kind: string) => `${kind}:0190a0b1-0000-7000-8000-${String(++nextId).padStart(12, "0")}`;
	const blocks = new Map<string, FakeBlock>([
		[PARENT_BLOCK, { id: PARENT_BLOCK, label: "pi", keepOpen: false, login: true, pid: 1000 }],
	]);
	const tiledLayer = (layout: LayoutNode): FakeLayer => ({ id: id("layer"), kind: "tiled", bounds: [0, 0, 1, 1], minimized: false, layout });
	const windows: FakeWindow[] = [{ id: id("window"), session: SESSION, label: "pi", layers: [tiledLayer({ block_id: PARENT_BLOCK })], focused: PARENT_BLOCK }];
	let activeWindow = windows[0]!.id;
	/** A failure for the next call of one kind (see `callOf`), set by `failNext`. */
	let nextFailure: { call: string; message: string } | undefined;
	/** Once `hold()` is called: every call's kind, in the order made, and the answers still held back. */
	let held: { made: string[]; waiting: (() => void)[] } | undefined;

	const locate = (blockId: string) => {
		for (const window of windows) {
			const layer = window.layers.find((candidate) => leaves(candidate.layout).includes(blockId));
			if (layer) return { window, layer };
		}
		return undefined;
	};
	const windowOf = (blockId: string) => locate(blockId)?.window;
	const notFound = (blockId: string) => fail(3, `block ${blockId} not found in any window (status=404 code=not_found)`);

	const newBlock = (layout: Record<string, any>): FakeBlock => {
		const { label, options } = layout.block;
		const block: FakeBlock = {
			id: id("block"), label, cwd: options.cwd,
			keepOpen: options.exit?.on_completion === false, login: options.login !== false, pid: 4000 + nextId,
		};
		blocks.set(block.id, block);
		return block;
	};

	/** Moves focus off blocks that can't take it: gone, or in a minimized Floating window. */
	const refocus = (window: FakeWindow) => {
		const spot = locate(window.focused);
		if (spot?.window !== window || spot.layer.minimized) window.focused = leaves(window.layers[0]!.layout)[0]!;
	};

	/** Takes a block out of its layer. A layer left empty goes away, and a tab goes once its last block has. */
	const detach = (blockId: string) => {
		const spot = locate(blockId);
		if (!spot) return false;
		const { window, layer } = spot;
		const layout = without(layer.layout, blockId);
		if (layout) layer.layout = layout;
		else window.layers.splice(window.layers.indexOf(layer), 1);
		if (window.layers.length === 0) windows.splice(windows.indexOf(window), 1);
		else refocus(window);
		return true;
	};

	const closeBlock = (blockId: string) => {
		if (!detach(blockId)) return false;
		blocks.delete(blockId);
		revision++;
		return true;
	};

	/** Puts `blockId` beside `anchorId`, splitting the anchor's pane. */
	const insertBeside = (anchorId: string, blockId: string, params: Record<string, any>, splitId: string) => {
		const layer = locate(anchorId)!.layer;
		const insert = (node: LayoutNode): LayoutNode => {
			if ("block_id" in node) {
				if (node.block_id !== anchorId) return node;
				const created = { block_id: blockId };
				const [before, after] = params.side === "after" ? [node, created] : [created, node];
				return { split: { split_id: splitId, direction: params.direction, ratio: params.ratio, before, after } };
			}
			return { split: { ...node.split, before: insert(node.split.before), after: insert(node.split.after) } };
		};
		layer.layout = insert(layer.layout);
	};

	const focusBlock = (blockId: string) => {
		const spot = locate(blockId)!;
		spot.layer.minimized = false;
		spot.window.focused = blockId;
		activeWindow = spot.window.id;
	};

	// The shape of a recorded Rex 1.0.2-preview.1 `session.view`, without rects and host fields.
	const view = (session: FakeWindow["session"]) => ({
		revision,
		session_id: session.id,
		label: session.label,
		active_window_id: activeWindow,
		windows: windows.filter((window) => window.session === session).map((window) => ({
			window_id: window.id,
			label: window.label,
			focused_block_id: window.focused,
			layers: window.layers.map((layer) => ({
				layer_id: layer.id,
				kind: layer.kind,
				...(layer.minimized ? { state: "minimized" } : {}),
				bounds: layer.bounds,
				layout: layer.layout,
				blocks: leaves(layer.layout).map((blockId) => ({
					block_id: blockId, label: blocks.get(blockId)!.label, flavor: "com.superlogical.terminal.shell",
				})),
			})),
		})),
	});

	/** Answers an API call addressed to the session holding `sessionBlockId`. */
	const api = (sessionBlockId: string, method: string, params: Record<string, any>): CommandResult => {
		if (method === "session.view") return ok(view(windowOf(sessionBlockId)!.session));
		if (method === "session.new_split") {
			if (!locate(params.anchor_id)) return notFound(params.anchor_id);
			const block = newBlock(params.layout);
			const splitId = id("split");
			insertBeside(params.anchor_id, block.id, params, splitId);
			if (params.focus === true) focusBlock(block.id);
			revision++;
			return ok({ anchor_id: params.anchor_id, block_ids: [block.id], split_ids: [splitId], revision });
		}
		if (method === "session.new_layer") {
			const window = windows.find((candidate) => candidate.id === params.window_id);
			if (!window) return fail(3, `window ${params.window_id} not found (status=404 code=not_found)`);
			const block = newBlock(params.layout);
			const layer: FakeLayer = { id: id("layer"), kind: "floating", bounds: params.bounds, minimized: false, layout: { block_id: block.id } };
			window.layers.push(layer);
			if (params.focus === true) focusBlock(block.id);
			revision++;
			return ok({ layer_id: layer.id, block_ids: [block.id], revision });
		}
		if (method === "session.swap_blocks") {
			const first = locate(params.block_id);
			const second = locate(params.other_block_id);
			if (!first) return notFound(params.block_id);
			if (!second) return notFound(params.other_block_id);
			const swap = (node: LayoutNode): LayoutNode => "block_id" in node
				? { block_id: node.block_id === params.block_id ? params.other_block_id : node.block_id === params.other_block_id ? params.block_id : node.block_id }
				: { split: { ...node.split, before: swap(node.split.before), after: swap(node.split.after) } };
			first.layer.layout = swap(first.layer.layout);
			if (second.layer !== first.layer) second.layer.layout = swap(second.layer.layout);
			refocus(first.window);
			refocus(second.window);
			revision++;
			return ok({ revision });
		}
		if (method === "session.set_layer_state") {
			const window = windows.find((candidate) => candidate.layers.some((layer) => layer.id === params.layer_id));
			const layer = window?.layers.find((candidate) => candidate.id === params.layer_id);
			if (!window || !layer) return fail(3, `layer ${params.layer_id} not found (status=404 code=not_found)`);
			layer.minimized = params.state === "minimized";
			refocus(window);
			revision++;
			return ok({ revision });
		}
		if (method === "session.move_block") {
			if (!locate(params.block_id)) return notFound(params.block_id);
			if (!locate(params.anchor_block_id)) return notFound(params.anchor_block_id);
			detach(params.block_id);
			insertBeside(params.anchor_block_id, params.block_id, params, id("split"));
			revision++;
			return ok({ revision });
		}
		if (method === "session.new_window") {
			const block = newBlock(params.layout);
			const window: FakeWindow = { id: id("window"), session: windowOf(sessionBlockId)!.session, label: params.window_label ?? "", layers: [tiledLayer({ block_id: block.id })], focused: block.id };
			windows.push(window);
			if (params.focus === true) activeWindow = window.id;
			revision++;
			return ok({ window_id: window.id, block_ids: [block.id], revision });
		}
		if (method === "session.move_window") {
			const window = windows.find((candidate) => candidate.id === params.window_id);
			if (!window) return fail(3, `window ${params.window_id} not found (status=404 code=not_found)`);
			windows.splice(windows.indexOf(window), 1);
			const before = windows.findIndex((candidate) => candidate.id === params.before_window_id);
			windows.splice(before === -1 ? windows.length : before, 0, window);
			revision++;
			return ok({ revision });
		}
		if (method === "session.focus_block") {
			if (!locate(params.block_id)) return notFound(params.block_id);
			focusBlock(params.block_id);
			revision++;
			return ok({ revision });
		}
		throw new Error(`The fake Rex does not implement ${method}`);
	};

	const respond = async (args: string[]): Promise<CommandResult> => {
		const [autostart, timeoutFlag, timeout, ...rest] = args;
		if (autostart !== "--autostart=false" || timeoutFlag !== "--timeout" || timeout !== "3s") {
			throw new Error(`The fake Rex needs --autostart=false --timeout 3s first: rex ${args.join(" ")}`);
		}
		let command = rest;
		if (command[0] === "-S") {
			if (command[1] !== FAKE_REX_SERVER) return fail(4, `no Rex server is running at ${command[1]}, and autostart is disabled`);
			command = command.slice(2);
		}
		const [verb, ...more] = command;
		if (verb === "whoami" && more.join(" ") === "--json") {
			return ok({ endpoint: FAKE_REX_SERVER, rex_version: "1.0.2-preview.1", api_revision: 37, session_id: SESSION.id });
		}
		if (nextFailure && callOf(args) === nextFailure.call) {
			const { message } = nextFailure;
			nextFailure = undefined;
			return fail(1, message);
		}
		const session = more[more.indexOf("-s") + 1];
		if (!more.includes("-s") || !session || !blocks.has(session)) return fail(3, `block target "${session}" not found`);
		if (verb === "api" && more[0] === "call") {
			const [method, json] = more.slice(3);
			return api(session, method!, json ? JSON.parse(json) : {});
		}
		if (verb === "block" && more[0] === "call" && more.at(-1) === "process") {
			const block = blocks.get(more[more.indexOf("-b") + 1]!);
			if (!block) return fail(3, `block target "${more[more.indexOf("-b") + 1]}" not found`);
			return ok({ last_exit: block.lastExit ?? null, child: { pid: block.pid, name: "node" } });
		}
		if (verb === "block" && more[0] === "close") {
			return closeBlock(more[1]!) ? ok() : fail(3, `block target "${more[1]}" not found`);
		}
		throw new Error(`The fake Rex does not implement: rex ${args.join(" ")}`);
	};

	const runner: Runner = (_binary, args) => {
		if (!held) return respond(args);
		held.made.push(callOf(args) ?? args.join(" "));
		const { waiting } = held;
		return new Promise((resolve) => waiting.push(() => resolve(respond(args))));
	};

	const labelled = (label: string) => {
		const block = [...blocks.values()].find((candidate) => candidate.label === label);
		if (!block) throw new Error(`The fake Rex has no block labelled ${label}`);
		return block;
	};
	const describe = (node: LayoutNode): PaneView => "block_id" in node
		? blocks.get(node.block_id)!.label
		: { direction: node.split.direction, ratio: node.split.ratio, before: describe(node.split.before), after: describe(node.split.after) };
	const existing = (blockId: string) => {
		if (!locate(blockId)) throw new Error(`The fake Rex has no block ${blockId}`);
		return blockId;
	};

	return {
		runner,
		/** The panes of a Parent Pi's tab (by default the first Pi's), by block label. */
		parentTab(parentBlockId = PARENT_BLOCK): PaneView | undefined {
			const window = windowOf(parentBlockId);
			return window && describe(window.layers[0]!.layout);
		},
		/** The Floating windows over a Parent Pi's tab (by default the first Pi's), back to front, by block label. */
		floatingWindows(parentBlockId = PARENT_BLOCK): { pane: PaneView; minimized: boolean; bounds: number[] }[] {
			return (windowOf(parentBlockId)?.layers ?? []).filter((layer) => layer.kind === "floating")
				.map((layer) => ({ pane: describe(layer.layout), minimized: layer.minimized, bounds: layer.bounds }));
		},
		/** Every tab in tab order: its label and its panes, by block label. */
		tabs(): { label: string; panes: PaneView }[] {
			return windows.map((window) => ({ label: window.label, panes: describe(window.layers[0]!.layout) }));
		},
		/**
		 * The label of the block that receives typing, as Rex's server sees it: the active tab's focused
		 * block. The Rex app doesn't follow focus to another tab, so the user may still see their own.
		 */
		focused(): string | undefined {
			const window = windows.find((candidate) => candidate.id === activeWindow);
			return window ? blocks.get(window.focused)?.label : undefined;
		},
		blockId: (label: string) => labelled(label).id,
		/** Where a labelled block runs, and whether it stays open after its program exits. */
		block(label: string) {
			const { cwd, keepOpen } = labelled(label);
			return { cwd, keepOpen };
		},
		/** The pid of the program a labelled block runs. */
		runnerPid: (label: string) => labelled(label).pid,
		/** Another Pi starts in a background tab of its own, at the end; its block and tab are both labelled `label`. Returns its block id, its `REX_BLOCK`. */
		startPi(label: string): string {
			const block = newBlock({ block: { label, options: {} } });
			windows.push({ id: id("window"), session: SESSION, label, layers: [tiledLayer({ block_id: block.id })], focused: block.id });
			revision++;
			return block.id;
		},
		/** The user closes a block. */
		closeBlock(blockId: string) {
			if (!closeBlock(blockId)) throw new Error(`The fake Rex has no block ${blockId}`);
		},
		/** The user focuses a block, which restores its minimized Floating window. */
		focusBlock(blockId: string) {
			focusBlock(existing(blockId));
			revision++;
		},
		/** The next call of one kind (an API method such as `session.view`, `process` or `close`) fails with `message`. */
		failNext(call: string, message: string) {
			nextFailure = { call, message };
		},
		/** From now on, every call waits, in the order made, until `answer` answers it. */
		hold() {
			held = { made: [], waiting: [] };
		},
		/** The kind of every call made since `hold()`, such as `process` or `session.view`, in order. */
		heldCalls: () => [...held?.made ?? []],
		/** Answers the next `count` held calls, oldest first. */
		answer(count: number) {
			for (const answer of held?.waiting.splice(0, count) ?? []) answer();
		},
		/**
		 * A block's program exits with `exitCode`, and the block stays open. A program killed by a
		 * signal, as by Ctrl-C, exits with -1 and an `error` such as `signal: interrupt`. Under
		 * `/usr/bin/login`, Rex sees only `login`, which exits 0 whatever its child did.
		 */
		exitRunner(blockId: string, exitCode: number, error?: string) {
			const block = blocks.get(existing(blockId))!;
			block.lastExit = block.login ? { exit_code: 0 } : { exit_code: exitCode, ...(error === undefined ? {} : { error }) };
		},
		/** Rex restarts a block with a shell in it: the block stays, running another program. */
		restartWithShell(blockId: string) {
			blocks.get(existing(blockId))!.pid = 4000 + ++nextId;
		},
		/**
		 * A tab opens in the background, at the end: by default the user's own, whose block runs a shell,
		 * or one holding a block labelled `blockLabel`, such as an inspector an earlier build opened.
		 */
		openTab(label: string, blockLabel = "shell") {
			const block = newBlock({ block: { label: blockLabel, options: {} } });
			windows.push({ id: id("window"), session: SESSION, label, layers: [tiledLayer({ block_id: block.id })], focused: block.id });
			revision++;
		},
		/** The user drags a block under another block, splitting that block's pane in half. */
		moveBelow(blockId: string, anchorId: string) {
			detach(existing(blockId));
			insertBeside(existing(anchorId), blockId, { direction: "vertical", side: "after", ratio: 0.5 }, id("split"));
			revision++;
		},
		/** The user moves a block with Rex's Move Pane to New Tab. */
		moveToNewTab(blockId: string) {
			detach(existing(blockId));
			windows.push({ id: id("window"), session: SESSION, label: "", layers: [tiledLayer({ block_id: blockId })], focused: blockId });
			revision++;
		},
		/** The user moves a block to a new tab in another Rex session (`session.transfer_window`). */
		moveToAnotherSession(blockId: string) {
			detach(existing(blockId));
			windows.push({ id: id("window"), session: ANOTHER_SESSION, label: "", layers: [tiledLayer({ block_id: blockId })], focused: blockId });
			revision++;
		},
	};
}

export type FakeRex = ReturnType<typeof createFakeRex>;
