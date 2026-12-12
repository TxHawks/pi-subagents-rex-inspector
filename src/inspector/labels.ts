// What inspectors are labelled in Rex: a readable name for their tab, the same name followed
// by ` · pi-inspector` for their block, wherever it opens.
import type { InspectorContext } from "./types.ts";

type Target = InspectorContext["target"];

/** In every inspector block's label: at the end of this build's, at the start of an earlier build's `pi-inspector-<runId>`. */
const INSPECTOR_MARK = "pi-inspector";

/** `<agent> · <label>` of a Child inspector's step, falling back to `child` and `child <N>`; `run <runId's first 8>` for a Run inspector. */
export function readableName(target: Target): string {
	if (target.index === undefined) return `run ${target.runId.slice(0, 8)}`;
	const step = target.status.steps?.[target.index] as { agent?: unknown; label?: unknown } | undefined;
	const agent = typeof step?.agent === "string" && step.agent ? step.agent : "child";
	const label = typeof step?.label === "string" && step.label ? step.label : `child ${target.index}`;
	return `${agent} · ${label}`;
}

/** An inspector block's label: its readable name, then ` · pi-inspector`. */
export const blockLabel = (target: Target) => `${readableName(target)} · ${INSPECTOR_MARK}`;

/** Whether a block's label is an inspector's, this build's or an earlier one's: it has `pi-inspector` anywhere. */
export const isInspectorBlockLabel = (label: string | undefined) => label?.includes(INSPECTOR_MARK) === true;
