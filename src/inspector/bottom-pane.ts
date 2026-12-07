// The Bottom pane: the one pane under the Parent Pi's pane that shows the current inspector.
// Inspectors swapped out of it become Waiting inspectors in minimized Floating windows.
// Each function acts in Rex and updates the Parent Pi's state to match; the caller holds
// that state's lock and saves it.
import { type BlockLayout, type RexAddress, type RexClient, RexError } from "../rex/client.ts";
import { locateBlock, type SessionView, type ViewWindow } from "../rex/view.ts";
import type { ParentState, StateEntry } from "./parent-state.ts";

/** Where a Waiting inspector's Floating window sits when the user restores it: bottom-right. */
export const WAITING_BOUNDS = [0.55, 0.5, 0.42, 0.45];

/** Where the Bottom pane is: the Parent Pi's block, in a session `address` reaches, as `view` shows it. */
export interface BottomPaneSpot {
	rex: RexClient;
	address: RexAddress;
	view: SessionView;
	parentBlockId: string;
}

/** A new inspector block to open: its binding file, its layout, and whether it takes focus. */
export interface InspectorOpening {
	binding: string;
	layout: BlockLayout;
	focus: boolean;
}

/** The Parent Pi's tab, as the spot's view shows it. */
export function parentWindow(spot: BottomPaneSpot): ViewWindow {
	const window = locateBlock(spot.view, spot.parentBlockId)?.window;
	if (!window) throw new RexError("NOT_FOUND", `the Parent Pi's block ${spot.parentBlockId} is not in any window`);
	return window;
}

/**
 * Opens a new inspector block in the Bottom pane. Without a Bottom pane, a new split under
 * the Parent Pi's pane makes one. Otherwise the block opens in a Floating window, swaps
 * places with the Bottom pane's inspector, and that window is minimized with the old
 * inspector in it, so the Parent Pi never resizes.
 */
export async function openInBottomPane(spot: BottomPaneSpot, state: ParentState, open: InspectorOpening & {
	/** The new Bottom pane's split ratio: the Parent Pi's share. */
	ratio: number;
}): Promise<{ blockId: string; nowWaiting?: StateEntry }> {
	const { rex, address, parentBlockId } = spot;
	const old = state.bottom;
	if (!old) {
		const blockId = await rex.newSplit(address, {
			anchor_id: parentBlockId, direction: "vertical", side: "after", ratio: open.ratio, focus: open.focus, layout: open.layout,
		});
		state.bottom = { blockId, binding: open.binding };
		return { blockId };
	}
	const { layerId, blockId } = await rex.newLayer(address, {
		window_id: parentWindow(spot).window_id, bounds: WAITING_BOUNDS, layout: open.layout, focus: false,
	});
	await rex.swapBlocks(address, blockId, old.blockId);
	await rex.minimizeLayer(address, layerId);
	state.waiting.push(old);
	state.bottom = { blockId, binding: open.binding };
	if (open.focus) await rex.focusBlock(address, blockId);
	return { blockId, nowWaiting: old };
}

/**
 * Replaces the Bottom pane's inspector, whose runner exited, with a new inspector block:
 * it opens in a Floating window, swaps places with the exited one, and that window closes
 * with the exited inspector in it. Nothing waits, and the Parent Pi doesn't resize.
 */
export async function replaceInBottomPane(spot: BottomPaneSpot, state: ParentState, exitedBlockId: string, open: InspectorOpening): Promise<{ blockId: string }> {
	const { rex, address } = spot;
	const { blockId } = await rex.newLayer(address, {
		window_id: parentWindow(spot).window_id, bounds: WAITING_BOUNDS, layout: open.layout, focus: false,
	});
	await rex.swapBlocks(address, blockId, exitedBlockId);
	await rex.closeBlock(address, exitedBlockId);
	state.bottom = { blockId, binding: open.binding };
	if (open.focus) await rex.focusBlock(address, blockId);
	return { blockId };
}

/**
 * Brings a Waiting inspector, minimized or restored, back into the Bottom pane. It swaps
 * places with the Bottom pane's inspector, which then waits in its Floating window, minimized.
 * Without a Bottom pane, it moves into a new one, split with `ratio`.
 */
export async function swapBackIntoBottomPane(spot: BottomPaneSpot, state: ParentState, entry: StateEntry, ratio: number): Promise<{ nowWaiting?: StateEntry }> {
	const { rex, address, view, parentBlockId } = spot;
	const displaced = state.bottom;
	state.waiting = state.waiting.filter((waiting) => waiting.blockId !== entry.blockId);
	state.bottom = entry;
	if (!displaced) {
		await rex.moveBlock(address, { block_id: entry.blockId, anchor_block_id: parentBlockId, direction: "vertical", side: "after", ratio });
		return {};
	}
	const layer = locateBlock(view, entry.blockId)?.layer;
	if (!layer) throw new RexError("NOT_FOUND", `block ${entry.blockId} is not in any window`);
	await rex.swapBlocks(address, entry.blockId, displaced.blockId);
	await rex.minimizeLayer(address, layer.layer_id);
	state.waiting.push(displaced);
	return { nowWaiting: displaced };
}

/**
 * Closes an inspector's block. From the Bottom pane, the inspector that waited last swaps
 * back first, so the Parent Pi doesn't resize; with nothing waiting, the Bottom pane goes
 * away. Anywhere else only the block closes, and a Waiting inspector's Floating window with it.
 */
export async function closeInspectorBlock(spot: BottomPaneSpot, state: ParentState, blockId: string): Promise<{
	fromBottomPane: boolean;
	swappedBack?: StateEntry;
}> {
	const { rex, address } = spot;
	if (state.bottom?.blockId !== blockId) {
		await rex.closeBlock(address, blockId);
		state.waiting = state.waiting.filter((entry) => entry.blockId !== blockId);
		state.others = state.others.filter((entry) => entry.blockId !== blockId);
		return { fromBottomPane: false };
	}
	const swappedBack = state.waiting.pop();
	if (swappedBack) await rex.swapBlocks(address, swappedBack.blockId, blockId);
	await rex.closeBlock(address, blockId);
	state.bottom = swappedBack;
	return { fromBottomPane: true, swappedBack };
}
