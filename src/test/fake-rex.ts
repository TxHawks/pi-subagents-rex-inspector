// A minimal in-memory Rex behind the command-runner boundary: one server, one session,
// tabs (windows) holding tiled blocks, each block with a runner pid, and focus.
// It answers only the `rex` calls the plugin makes, and refuses any call without
// `--autostart=false --timeout 3s` or addressed to a session it can't resolve.
import type { CommandResult, Runner } from "../rex/client.ts";

export const PARENT_BLOCK = "block:0190a0b1-0000-7000-8000-000000000001";
export const FAKE_REX_SERVER = "unix:///fake/rex/server.sock";
const SESSION_ID = "session:0190a0b1-0000-7000-8000-0000000000aa";

type LayoutNode =
	| { block_id: string }
	| { split: { split_id: string; direction: string; ratio: number; before: LayoutNode; after: LayoutNode } };

interface FakeBlock {
	id: string;
	label: string;
	command: string[];
	cwd?: string;
	keepOpen: boolean;
	pid: number;
}

interface FakeWindow {
	id: string;
	label: string;
	layerId: string;
	layout: LayoutNode;
	focused: string;
}

/** What a user sees of a tab's panes: a block's label, or a split of two parts. */
export type PaneView = string | { direction: string; ratio: number; before: PaneView; after: PaneView };

const ok = (data: unknown = {}): CommandResult => ({ code: 0, stdout: JSON.stringify(data), stderr: "" });
const fail = (code: number, message: string): CommandResult => ({ code, stdout: "", stderr: `Error: ${message}\n` });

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
		[PARENT_BLOCK, { id: PARENT_BLOCK, label: "pi", command: ["pi"], keepOpen: false, pid: 1000 }],
	]);
	const windows: FakeWindow[] = [{
		id: id("window"), label: "pi", layerId: id("layer"), layout: { block_id: PARENT_BLOCK }, focused: PARENT_BLOCK,
	}];
	let activeWindow = windows[0]!.id;

	const windowOf = (blockId: string) => windows.find((window) => leaves(window.layout).includes(blockId));

	const closeBlock = (blockId: string) => {
		const window = windowOf(blockId);
		if (!window) return false;
		blocks.delete(blockId);
		const layout = without(window.layout, blockId);
		if (!layout) windows.splice(windows.indexOf(window), 1);
		else {
			window.layout = layout;
			if (window.focused === blockId) window.focused = leaves(layout)[0]!;
		}
		revision++;
		return true;
	};

	// The shape of a recorded Rex 1.0.2-preview.1 `session.view`, without rects and host fields.
	const view = () => ({
		revision,
		session_id: SESSION_ID,
		label: "fake",
		active_window_id: activeWindow,
		windows: windows.map((window) => ({
			window_id: window.id,
			label: window.label,
			focused_block_id: window.focused,
			layers: [{
				layer_id: window.layerId,
				kind: "tiled",
				bounds: [0, 0, 1, 1],
				layout: window.layout,
				blocks: leaves(window.layout).map((blockId) => ({
					block_id: blockId, label: blocks.get(blockId)!.label, flavor: "com.superlogical.terminal.shell",
				})),
			}],
		})),
	});

	const newSplit = (params: Record<string, any>) => {
		const window = windowOf(params.anchor_id);
		if (!window) return fail(3, `block ${params.anchor_id} not found in any window (status=404 code=not_found)`);
		const { label, options } = params.layout.block;
		const block: FakeBlock = {
			id: id("block"), label, command: options.command, cwd: options.cwd,
			keepOpen: options.exit?.on_completion === false, pid: 4000 + nextId,
		};
		blocks.set(block.id, block);
		const splitId = id("split");
		const replace = (node: LayoutNode): LayoutNode => {
			if ("block_id" in node) {
				if (node.block_id !== params.anchor_id) return node;
				const created = { block_id: block.id };
				const [before, after] = params.side === "after" ? [node, created] : [created, node];
				return { split: { split_id: splitId, direction: params.direction, ratio: params.ratio, before, after } };
			}
			return { split: { ...node.split, before: replace(node.split.before), after: replace(node.split.after) } };
		};
		window.layout = replace(window.layout);
		if (params.focus === true) {
			window.focused = block.id;
			activeWindow = window.id;
		}
		revision++;
		return ok({ anchor_id: params.anchor_id, block_ids: [block.id], split_ids: [splitId], revision });
	};

	const focusBlock = (params: Record<string, any>) => {
		const window = windowOf(params.block_id);
		if (!window) return fail(3, `block ${params.block_id} not found in any window (status=404 code=not_found)`);
		window.focused = params.block_id;
		activeWindow = window.id;
		revision++;
		return ok({ revision });
	};

	const api = (method: string, params: Record<string, any>) => {
		if (method === "session.view") return ok(view());
		if (method === "session.new_split") return newSplit(params);
		if (method === "session.focus_block") return focusBlock(params);
		throw new Error(`The fake Rex does not implement ${method}`);
	};

	const runner: Runner = async (_binary, args) => {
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
			return ok({ endpoint: FAKE_REX_SERVER, rex_version: "1.0.2-preview.1", api_revision: 37 });
		}
		const session = more[more.indexOf("-s") + 1];
		if (!more.includes("-s") || !session || !blocks.has(session)) return fail(3, `block target "${session}" not found`);
		if (verb === "api" && more[0] === "call") {
			const [method, json] = more.slice(3);
			return api(method!, json ? JSON.parse(json) : {});
		}
		if (verb === "block" && more[0] === "call" && more.at(-1) === "process") {
			const block = blocks.get(more[more.indexOf("-b") + 1]!);
			if (!block) return fail(3, `block target "${more[more.indexOf("-b") + 1]}" not found`);
			return ok({ last_exit: null, child: { pid: block.pid, name: "node" } });
		}
		if (verb === "block" && more[0] === "close") {
			return closeBlock(more[1]!) ? ok() : fail(3, `block target "${more[1]}" not found`);
		}
		throw new Error(`The fake Rex does not implement: rex ${args.join(" ")}`);
	};

	const labelled = (label: string) => {
		const block = [...blocks.values()].find((candidate) => candidate.label === label);
		if (!block) throw new Error(`The fake Rex has no block labelled ${label}`);
		return block;
	};
	const describe = (node: LayoutNode): PaneView => "block_id" in node
		? blocks.get(node.block_id)!.label
		: { direction: node.split.direction, ratio: node.split.ratio, before: describe(node.split.before), after: describe(node.split.after) };

	return {
		runner,
		/** The panes of the Parent Pi's tab, by block label. */
		parentTab(): PaneView | undefined {
			const window = windowOf(PARENT_BLOCK);
			return window && describe(window.layout);
		},
		/** The label of the block that receives typing: the active tab's focused block. */
		focused(): string | undefined {
			const window = windows.find((candidate) => candidate.id === activeWindow);
			return window ? blocks.get(window.focused)?.label : undefined;
		},
		blockId: (label: string) => labelled(label).id,
		/** What a labelled block runs, and whether it stays open after its program exits. */
		block(label: string) {
			const { command, cwd, keepOpen } = labelled(label);
			return { command, cwd, keepOpen };
		},
		/** The user closes a block. */
		closeBlock(blockId: string) {
			if (!closeBlock(blockId)) throw new Error(`The fake Rex has no block ${blockId}`);
		},
	};
}

export type FakeRex = ReturnType<typeof createFakeRex>;
