import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createHarness, text, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const RUN = "pi-inspector-run-0001";
const CHILD_0 = "pi-inspector-run-0001-child-0";

test("two inspectors opened at once take turns: the second swaps in and the first waits", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });

	await Promise.all([h.plugin().open(run, h.launch(run), {}), h.plugin().open(child, h.launch(child), {})]);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toMatchObject([{ pane: RUN, minimized: true }]);
	expect(readJson(h.stateFile)).toMatchObject({ bottom: { blockId: h.rex.blockId(CHILD_0) }, waiting: [{ blockId: h.rex.blockId(RUN) }] });
});

test("an open and a close of one inspector at once take turns", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();

	const [, closed] = await Promise.all([h.plugin().open(run, h.launch(run), {}), h.plugin().close!(run)]);
	expect(text(closed)).toEndWith("for async run run-0001. The run continues. The Bottom pane closed.");
	expect(h.rex.parentTab()).toBe("pi");
	expect(h.plugin().owns(run)).toBe(false);
});
