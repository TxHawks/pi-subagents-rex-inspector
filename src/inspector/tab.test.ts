import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness, text, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const bindingOf = (asyncDir: string, index?: number) =>
	join(asyncDir, "inspectors", index === undefined ? "rex.json" : `rex-${index}.json`);

const TAB = { piSubagentsRexInspector: { placement: "tab" } };
const CHILD_0 = "pi-inspector-run-0001-child-0";
const CHILD_1 = "pi-inspector-run-0001-child-1";
const STEPS = [{ agent: "reviewer", label: "auth checks" }, { agent: "scout", label: "find callers" }];

test("with Placement tab, an inspector opens in a background tab right after the Parent Pi's tab and its inspector tabs", async () => {
	const h = createHarness(tempRoot, { settings: TAB });
	await h.startSession();
	h.rex.openTab("notes");
	const child0 = h.context({ index: 0, steps: STEPS });
	const child1 = h.context({ index: 1, steps: STEPS });
	await h.plugin().open(child0, h.launch(child0), {});
	const result = await h.plugin().open(child1, h.launch(child1), {});

	expect(h.rex.tabs()).toEqual([
		{ label: "pi", panes: "pi" },
		{ label: "reviewer · auth checks", panes: CHILD_0 },
		{ label: "scout · find callers", panes: CHILD_1 },
		{ label: "notes", panes: "shell" },
	]);
	expect(h.rex.focused()).toBe("pi");
	const child1Block = h.rex.blockId(CHILD_1);
	expect(text(result)).toBe(
		`Opened read-only Rex inspector ${child1Block} for async run run-0001 child 1 in background tab "scout · find callers". `
		+ "Closing it does not stop the run.\nControls inside the inspector: type guidance, steer <message>, stop, status.",
	);
	expect(readJson(h.stateFile)).toEqual({
		waiting: [],
		others: [
			{ blockId: h.rex.blockId(CHILD_0), binding: bindingOf(child0.target.asyncDir, 0) },
			{ blockId: child1Block, binding: bindingOf(child1.target.asyncDir, 1) },
		],
	});
});
