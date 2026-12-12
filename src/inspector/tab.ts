// The Tab Placement: each new inspector opens in its own tab, right after the Parent Pi's
// tab and the inspector tabs already next to it. Tabs keep no state beyond `others`: the
// inspector tabs next to the Parent Pi's are recognised by their blocks' labels.
import type { ViewWindow } from "../rex/view.ts";
import { type BottomPaneSpot, type InspectorOpening, parentWindow } from "./bottom-pane.ts";
import { isInspectorBlockLabel } from "./labels.ts";
import type { ParentState } from "./parent-state.ts";

const holdsInspector = (window: ViewWindow) => window.layers.some((layer) =>
	layer.blocks.some((block) => isInspectorBlockLabel(block.label)));

/**
 * Opens a new inspector block in a tab labelled `label`, then moves that tab right after the
 * Parent Pi's tab and any inspector tabs next to it. The inspector is tracked in `others`.
 */
export async function openInTab(spot: BottomPaneSpot, state: ParentState, open: InspectorOpening & { label: string }): Promise<{ blockId: string }> {
	const { rex, address, view } = spot;
	const parentTab = parentWindow(spot);
	const { windowId, blockId } = await rex.newWindow(address, { window_label: open.label, layout: open.layout, focus: open.focus });
	// New tabs open at the end, so a tab that already is right after the Parent Pi's stays put.
	const next = view.windows.slice(view.windows.indexOf(parentTab) + 1).find((window) => !holdsInspector(window));
	if (next) await rex.moveWindow(address, windowId, next.window_id);
	state.others.push({ blockId, binding: open.binding });
	return { blockId };
}
