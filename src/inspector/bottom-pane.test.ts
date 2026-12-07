import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness, text, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const bindingOf = (asyncDir: string, index?: number) =>
	join(asyncDir, "inspectors", index === undefined ? "rex.json" : `rex-${index}.json`);

const RUN = "pi-inspector-run-0001";
const CHILD_0 = "pi-inspector-run-0001-child-0";
const CHILD_1 = "pi-inspector-run-0001-child-1";
const WAITING_BOUNDS = [0.55, 0.5, 0.42, 0.45];

test.each([
	["without focus, focus stays on Pi", false, "pi"],
	["with focus, focus goes to the new inspector", true, CHILD_0],
])("a second inspector swaps into the Bottom pane and the first one waits, minimized: %s", async (_case, focus, focused) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	const result = await h.plugin().open(child, h.launch(child), { focus });

	const childBlock = h.rex.blockId(CHILD_0);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toEqual([{ pane: RUN, minimized: true, bounds: WAITING_BOUNDS }]);
	expect(h.rex.focused()).toBe(focused);
	expect(text(result)).toBe(
		`Opened read-only Rex inspector ${childBlock} for async run run-0001 child 0 in the Bottom pane. `
		+ "Run inspector run-0001 is now waiting in a minimized Floating window. Closing it does not stop the run.\n"
		+ "Controls inside the inspector: type guidance, steer <message>, stop, status.",
	);
	expect(readJson(h.stateFile)).toEqual({
		bottom: { blockId: childBlock, binding: bindingOf(child.target.asyncDir, 0) },
		waiting: [{ blockId: h.rex.blockId(RUN), binding: bindingOf(run.target.asyncDir) }],
		others: [],
	});
});
