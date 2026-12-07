// The focus rule: an inspector the user is looking at never closes under them. At its
// deadline, a focused inspector is postponed until it has been unfocused for 30 s in a row.
import { type SessionView } from "../rex/view.ts";

/** How long a postponed inspector must stay unfocused, in a row, before it closes. */
const UNFOCUSED_CLOSE_MS = 30_000;
/** How often a postponed inspector's focus is re-checked. */
const FOCUS_RECHECK_MS = 5_000;

/** A due inspector the focus rule kept open: when its focus was last checked, and since when it has been unfocused. */
export interface Postponement {
	checkedAt: number;
	unfocusedSince?: number;
}

/** Whether a block is the one receiving typing: the active window's focused block. Visible but unfocused doesn't count. */
export function isFocused(view: SessionView, blockId: string): boolean {
	return view.windows.find((window) => window.window_id === view.active_window_id)?.focused_block_id === blockId;
}

/**
 * The focus rule for an inspector at or past its deadline: whether it closes now or, if
 * not, the postponement to keep for the next check. One unfocused at its deadline closes.
 */
export function applyFocusRule(
	postponement: Postponement | undefined,
	focused: boolean,
	now: number,
): { close: true } | { close: false; postponement: Postponement } {
	if (!postponement) return focused ? { close: false, postponement: { checkedAt: now } } : { close: true };
	if (now - postponement.checkedAt < FOCUS_RECHECK_MS) return { close: false, postponement };
	if (focused) return { close: false, postponement: { checkedAt: now } };
	const unfocusedSince = postponement.unfocusedSince ?? now;
	if (now - unfocusedSince >= UNFOCUSED_CLOSE_MS) return { close: true };
	return { close: false, postponement: { checkedAt: now, unfocusedSince } };
}
