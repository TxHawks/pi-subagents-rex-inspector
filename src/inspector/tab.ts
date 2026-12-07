// The Tab Placement: each new inspector opens in its own tab, right after the Parent Pi's
// tab and the inspector tabs already next to it. Tabs keep no state beyond `others`: the
// inspector tabs next to the Parent Pi's are recognised by their blocks' labels.
import { RexError } from "../rex/client.ts";
import { locateBlock, type ViewWindow } from "../rex/view.ts";
import type { BottomPaneSpot } from "./bottom-pane.ts";
import type { ParentState } from "./parent-state.ts";
import type { InspectorContext } from "./types.ts";

/** Every inspector block's label starts with this. */
export const INSPECTOR_BLOCK_LABEL_PREFIX = "pi-inspector-";

/** `<agent> · <label>` of a Child inspector's step, falling back to `child` and `child <N>`; `run <runId's first 8>` for a Run inspector. */
export function tabLabel(target: InspectorContext["target"]): string {
	if (target.index === undefined) return `run ${target.runId.slice(0, 8)}`;
	const step = target.status.steps?.[target.index] as { agent?: unknown; label?: unknown } | undefined;
	const agent = typeof step?.agent === "string" && step.agent ? step.agent : "child";
	const label = typeof step?.label === "string" && step.label ? step.label : `child ${target.index}`;
	return `${agent} · ${label}`;
}

const holdsInspector = (window: ViewWindow) => window.layers.some((layer) =>
	layer.blocks.some((block) => block.label?.startsWith(INSPECTOR_BLOCK_LABEL_PREFIX)));

/**
 * Opens a new inspector block in a tab labelled `label`, then moves that tab right after the
 * Parent Pi's tab and any inspector tabs next to it. The inspector is tracked in `others`.
 */
export async function openInTab(spot: BottomPaneSpot, state: ParentState, open: {
	binding: string;
	label: string;
	layout: object;
	focus: boolean;
}): Promise<{ blockId: string }> {
	const { rex, address, view, parentBlockId } = spot;
	const parentWindow = locateBlock(view, parentBlockId)?.window;
	if (!parentWindow) throw new RexError("NOT_FOUND", `the Parent Pi's block ${parentBlockId} is not in any window`);
	const { windowId, blockId } = await rex.newWindow(address, { window_label: open.label, layout: open.layout, focus: open.focus });
	// New tabs open at the end, so a tab that already is right after the Parent Pi's stays put.
	const next = view.windows.slice(view.windows.indexOf(parentWindow) + 1).find((window) => !holdsInspector(window));
	if (next) await rex.moveWindow(address, windowId, next.window_id);
	state.others.push({ blockId, binding: open.binding });
	return { blockId };
}
