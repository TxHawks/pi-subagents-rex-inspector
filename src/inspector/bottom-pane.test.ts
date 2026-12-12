import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { bindingOf, CHILD_0, CHILD_1, createHarness, readJson, RUN, text, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

const WAITING_BOUNDS = [0.55, 0.5, 0.42, 0.45];

test("an inspector's pane is labelled with its readable name and ` · pi-inspector`, in the Bottom pane and Waiting", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const child = h.context({ runId: "894bdf08-305c-4c6b-b74a-e4d450309185", index: 0, steps: [{ agent: "worker", label: "sleep 1500 a" }] });
	const run = h.context({ runId: "450bc1a1-6ced-4fbc-910f-11651f3bb8f0" });
	await h.plugin().open(child, h.launch(child), {});
	await h.plugin().open(run, h.launch(run), {});

	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: "run 450bc1a1 · pi-inspector" });
	expect(h.rex.floatingWindows()).toEqual([{ pane: "worker · sleep 1500 a · pi-inspector", minimized: true, bounds: WAITING_BOUNDS }]);
});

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
		`Opened Rex inspector ${childBlock} for async run run-0001 child 0 in the Bottom pane. `
		+ "Run inspector run-0001 is now waiting in a minimized Floating window. Closing it does not stop the run.\n"
		+ "Controls inside the inspector: type guidance, steer <message>, stop, status.",
	);
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: childBlock, binding: bindingOf(child.target.asyncDir, 0) },
		waiting: [{ blockId: h.rex.blockId(RUN), binding: bindingOf(run.target.asyncDir) }],
		others: [],
	});
});

test.each([
	["a minimized one, without focus", false, false],
	["one the user restored, with focus", true, true],
])("asking for a Waiting inspector swaps it back, and the one it displaces waits, minimized: %s", async (_case, restored, focus) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	const runBlock = h.rex.blockId(RUN);
	if (restored) h.rex.focusBlock(runBlock);

	const result = await h.plugin().open(run, h.launch(run), { focus });
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([{ pane: CHILD_0, minimized: true, bounds: WAITING_BOUNDS }]);
	expect(h.rex.focused()).toBe(focus ? RUN : "pi");
	expect(text(result)).toBe(`Rex inspector ${runBlock} for async run run-0001 was waiting; swapped it back into the Bottom pane`
		+ `${focus ? "; focused it" : ""}. Child inspector run-0001 child 0 is now waiting.`);
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: runBlock, binding: bindingOf(run.target.asyncDir) },
		waiting: [{ blockId: h.rex.blockId(CHILD_0), binding: bindingOf(child.target.asyncDir, 0) }],
		others: [],
	});
});

test("status says a Waiting inspector is in a minimized Floating window, or in a Floating window once restored", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	const runBlock = h.rex.blockId(RUN);

	expect(text(await h.plugin().status!(run))).toStartWith(
		`Rex inspector ${runBlock} is open for async run run-0001, waiting in a minimized Floating window.\n`,
	);
	h.rex.focusBlock(runBlock);
	expect(text(await h.plugin().status!(run))).toStartWith(
		`Rex inspector ${runBlock} is open for async run run-0001, in a Floating window.\n`,
	);
});

test("asking for a Waiting inspector after the user closed the Bottom pane moves it into a new Bottom pane", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	const runBlock = h.rex.blockId(RUN);
	h.rex.closeBlock(h.rex.blockId(CHILD_0));

	const result = await h.plugin().open(run, h.launch(run), {});
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(text(result)).toBe(`Rex inspector ${runBlock} for async run run-0001 was waiting; swapped it back into the Bottom pane.`);
	expect(readJson(h.stateFile)).toMatchObject({ bottom: { blockId: runBlock, binding: bindingOf(run.target.asyncDir) }, waiting: [], others: [] });
});

test("closing the Bottom pane's inspector swaps back the inspector that waited last", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child0 = h.context({ index: 0 });
	const child1 = h.context({ index: 1 });
	for (const context of [run, child0, child1]) await h.plugin().open(context, h.launch(context), {});
	const child1Block = h.rex.blockId(CHILD_1);

	const closed = await h.plugin().close!(child1);
	expect(text(closed)).toBe(`Closed Rex inspector ${child1Block} for async run run-0001 child 1. The run continues. `
		+ "Child inspector run-0001 child 0 swapped back into the Bottom pane.");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toEqual([{ pane: RUN, minimized: true, bounds: WAITING_BOUNDS }]);
	expect(h.plugin().owns(child1)).toBe(false);
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: h.rex.blockId(CHILD_0), binding: bindingOf(child0.target.asyncDir, 0) },
		waiting: [{ blockId: h.rex.blockId(RUN), binding: bindingOf(run.target.asyncDir) }],
		others: [],
	});
});

test("closing a Waiting inspector closes only it and its Floating window", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	const runBlock = h.rex.blockId(RUN);

	const closed = await h.plugin().close!(run);
	expect(text(closed)).toBe(`Closed Rex inspector ${runBlock} for async run run-0001. The run continues.`);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: h.rex.blockId(CHILD_0), binding: bindingOf(child.target.asyncDir, 0) },
		waiting: [],
		others: [],
	});
});

test("an inspector moved from the Bottom pane to a tab is tracked as another inspector and never pulled back", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	const runBlock = h.rex.blockId(RUN);
	h.rex.moveToNewTab(runBlock);

	await h.plugin().open(child, h.launch(child), {});
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: h.rex.blockId(CHILD_0), binding: bindingOf(child.target.asyncDir, 0) },
		waiting: [],
		others: [{ blockId: runBlock, binding: bindingOf(run.target.asyncDir) }],
	});

	const asked = await h.plugin().open(run, h.launch(run), {});
	expect(text(asked)).toBe(`Rex inspector ${runBlock} for async run run-0001 is already open, in tab "Window 0190a0b1".`);
	expect(h.rex.focused()).toBe("pi");
	await h.plugin().open(run, h.launch(run), { focus: true });
	expect(h.rex.focused()).toBe(RUN);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
});

test("asking with focus for an inspector moved to another Rex session asks Rex to focus it there", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const runBlock = h.rex.blockId(RUN);
	h.rex.moveToAnotherSession(runBlock);

	const focused = await h.plugin().open(run, h.launch(run), { focus: true });
	expect(text(focused)).toBe(`Rex inspector ${runBlock} for async run run-0001 is already open, in tab "Window 0190a0b1" in Rex session "fake 2"; `
		+ `asked Rex to focus it in tab "Window 0190a0b1" (the Rex app may stay on the current tab).`);
	expect(h.rex.focused()).toBe(RUN);
});

test("an inspector moved to another Rex session stays this Pi's, and closing it leaves the Bottom pane and Waiting inspectors alone", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const [run, child0, child1] = [h.context(), h.context({ index: 0 }), h.context({ index: 1 })];
	await h.plugin().open(run, h.launch(run), {});
	const runBlock = h.rex.blockId(RUN);
	h.rex.moveToAnotherSession(runBlock);
	await h.plugin().open(child0, h.launch(child0), {});
	await h.plugin().open(child1, h.launch(child1), {});
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: h.rex.blockId(CHILD_1), binding: bindingOf(child1.target.asyncDir, 1) },
		waiting: [{ blockId: h.rex.blockId(CHILD_0), binding: bindingOf(child0.target.asyncDir, 0) }],
		others: [{ blockId: runBlock, binding: bindingOf(run.target.asyncDir) }],
	});

	await h.plugin().close!(run);
	const closed = await h.plugin().close!(child1);
	expect(text(closed)).toEndWith(" Child inspector run-0001 child 0 swapped back into the Bottom pane.");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toEqual([]);
});

test("a Waiting inspector moved to a tab doesn't swap back when the Bottom pane's inspector closes", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	h.rex.moveToNewTab(h.rex.blockId(RUN));

	const closed = await h.plugin().close!(child);
	expect(text(closed)).toEndWith("The run continues. The Bottom pane closed.");
	expect(h.rex.parentTab()).toBe("pi");
	expect(readJson(h.stateFile)).toMatchObject({
		waiting: [],
		others: [{ blockId: h.rex.blockId(RUN), binding: bindingOf(run.target.asyncDir) }],
	});
});

test("another inspector is forgotten once its block is gone or its binding names another block", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child0 = h.context({ index: 0 });
	const child1 = h.context({ index: 1 });
	await h.plugin().open(run, h.launch(run), {});
	h.rex.moveToNewTab(h.rex.blockId(RUN));
	await h.plugin().open(child0, h.launch(child0), {});
	h.rex.moveToNewTab(h.rex.blockId(CHILD_0));
	h.rex.closeBlock(h.rex.blockId(RUN));
	const child0Binding = bindingOf(child0.target.asyncDir, 0);
	writeFileSync(child0Binding, JSON.stringify({ ...readJson(child0Binding), blockId: "block:0190a0b1-0000-7000-8000-0000000000ff" }));

	await h.plugin().open(child1, h.launch(child1), {});
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: h.rex.blockId(CHILD_1), binding: bindingOf(child1.target.asyncDir, 1) },
		waiting: [],
		others: [],
	});
	expect(h.rex.blockId(CHILD_0)).toBeString();
});

test("after /reload, the next Pi in the same pane carries on with the saved Bottom pane and Waiting inspectors", async () => {
	const before = createHarness(tempRoot);
	await before.startSession();
	const run = before.context();
	const child0 = before.context({ index: 0 });
	await before.plugin().open(run, before.launch(run), {});
	await before.plugin().open(child0, before.launch(child0), {});
	await before.shutdownSession("reload");

	const h = createHarness(() => before.root, { rex: before.rex });
	await h.startSession({ reason: "reload" });
	const child1 = h.context({ index: 1 });
	await h.plugin().open(child1, h.launch(child1), {});
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_1 });
	expect(h.rex.floatingWindows()).toMatchObject([{ pane: RUN, minimized: true }, { pane: CHILD_0, minimized: true }]);

	const asked = await h.plugin().open(run, h.launch(run), {});
	expect(text(asked)).toBe(`Rex inspector ${h.rex.blockId(RUN)} for async run run-0001 was waiting; swapped it back into the Bottom pane. `
		+ "Child inspector run-0001 child 1 is now waiting.");
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: h.rex.blockId(RUN) },
		waiting: [{ blockId: h.rex.blockId(CHILD_0) }, { blockId: h.rex.blockId(CHILD_1) }],
	});
});
