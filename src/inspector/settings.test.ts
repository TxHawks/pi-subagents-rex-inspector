import { expect, test } from "bun:test";
import { resolveSettings } from "./settings.ts";

test("env values are trimmed, empty counts as unset, and matching is case-sensitive", () => {
	const { settings, problems } = resolveSettings({
		PI_SUBAGENTS_REX_INSPECTOR_PLACEMENT: "Tab",
		PI_SUBAGENTS_REX_INSPECTOR_BOTTOM_PANE_PERCENT: "  ",
		PI_SUBAGENTS_REX_INSPECTOR_LINGER_SECONDS: " never ",
	}, { bottomPanePercent: 25 });
	expect(settings).toEqual({ placement: "bottom-pane", bottomPanePercent: 25, lingerSeconds: "never" });
	expect(problems).toEqual([
		"PI_SUBAGENTS_REX_INSPECTOR_PLACEMENT=\"Tab\" (expected \"bottom-pane\" or \"tab\"), using \"bottom-pane\" by default",
	]);
});

test("a namespace that is not an object leaves every default in place", () => {
	expect(resolveSettings({}, ["tab"])).toEqual({
		settings: { placement: "bottom-pane", bottomPanePercent: 40, lingerSeconds: 60 },
		problems: ["piSubagentsRexInspector=[\"tab\"] (expected an object)"],
	});
});
