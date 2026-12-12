import { expect, test } from "bun:test";
import { bindingOf, CHILD_0, CHILD_1, createHarness, PARENT_BLOCK, readJson, RUN, text, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

const TAB = { piSubagentsRexInspector: { placement: "tab" } };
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
		{ label: "reviewer · auth checks", panes: "reviewer · auth checks · pi-inspector" },
		{ label: "scout · find callers", panes: "scout · find callers · pi-inspector" },
		{ label: "notes", panes: "shell" },
	]);
	expect(h.rex.focused()).toBe("pi");
	const child1Block = h.rex.blockId("scout · find callers · pi-inspector");
	expect(text(result)).toBe(
		`Opened Rex inspector ${child1Block} for async run run-0001 child 1 in background tab "scout · find callers". `
		+ "Closing it does not stop the run.\nControls inside the inspector: type guidance, steer <message>, stop, status.",
	);
	expect(readJson(h.stateFile)).toMatchObject({
		waiting: [],
		others: [
			{ blockId: h.rex.blockId("reviewer · auth checks · pi-inspector"), binding: bindingOf(child0.target.asyncDir, 0) },
			{ blockId: child1Block, binding: bindingOf(child1.target.asyncDir, 1) },
		],
	});
});

test("a tab holding an inspector an earlier build labelled `pi-inspector-<runId>` still counts as an inspector tab", async () => {
	const h = createHarness(tempRoot, { settings: TAB });
	await h.startSession();
	h.rex.openTab("run 20261207", "pi-inspector-20261207-a1b2c3");
	h.rex.openTab("notes");
	const child = h.context({ index: 0, steps: STEPS });
	await h.plugin().open(child, h.launch(child), {});

	expect(h.rex.tabs()).toEqual([
		{ label: "pi", panes: "pi" },
		{ label: "run 20261207", panes: "pi-inspector-20261207-a1b2c3" },
		{ label: "reviewer · auth checks", panes: "reviewer · auth checks · pi-inspector" },
		{ label: "notes", panes: "shell" },
	]);
});

test.each([
	["a Run inspector, labelled by its run id's first 8 characters", { runId: "20261207-a1b2c3" }, false,
		"run 20261207 · pi-inspector", "run 20261207", "in background tab \"run 20261207\""],
	["a Child inspector with no step, asked for with focus", { index: 2 }, true,
		"child · child 2 · pi-inspector", "child · child 2", "and asked Rex to focus it in tab \"child · child 2\" (the Rex app may stay on the current tab)"],
	["a Child inspector whose step has no label", { index: 0, steps: [{ agent: "reviewer" }] }, false,
		"reviewer · child 0 · pi-inspector", "reviewer · child 0", "in background tab \"reviewer · child 0\""],
])("a tab's label, its block's label and the open result name the inspector: %s", async (_case, target, focus, blockLabel, tabLabel, where) => {
	const h = createHarness(tempRoot, { settings: TAB });
	await h.startSession();
	const context = h.context(target);
	const result = await h.plugin().open(context, h.launch(context), { focus });

	expect(h.rex.tabs()).toEqual([{ label: "pi", panes: "pi" }, { label: tabLabel, panes: blockLabel }]);
	expect(h.rex.focused()).toBe(focus ? blockLabel : "pi");
	expect(text(result)).toStartWith(`Opened Rex inspector ${h.rex.blockId(blockLabel)} for async run `);
	expect(text(result).split("\n")[0]).toContain(` ${where}. Closing it does not stop the run.`);
});

test("asking again for an inspector in its tab asks Rex to focus it there only if asked, and never pulls it into the Bottom pane", async () => {
	const before = createHarness(tempRoot, { settings: TAB });
	await before.startSession();
	const run = before.context();
	await before.plugin().open(run, before.launch(run), {});
	await before.shutdownSession("reload");

	const h = createHarness(() => before.root, { rex: before.rex });
	await h.startSession({ reason: "reload" });
	const child = h.context({ index: 0 });
	await h.plugin().open(child, h.launch(child), {});
	const runBlock = h.rex.blockId(RUN);

	const asked = await h.plugin().open(run, h.launch(run), {});
	expect(text(asked)).toBe(`Rex inspector ${runBlock} for async run run-0001 is already open, in tab "run run-0001".`);
	expect(h.rex.focused()).toBe("pi");
	const focused = await h.plugin().open(run, h.launch(run), { focus: true });
	expect(text(focused)).toBe(`Rex inspector ${runBlock} for async run run-0001 is already open, in tab "run run-0001"; `
		+ `asked Rex to focus it in tab "run run-0001" (the Rex app may stay on the current tab).`);
	expect(h.rex.focused()).toBe(RUN);
	expect(h.rex.tabs()).toEqual([
		{ label: "pi", panes: { direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 } },
		{ label: "run run-0001", panes: RUN },
	]);
	expect(readJson(h.stateFile)).toMatchObject({
		bottom: { blockId: h.rex.blockId(CHILD_0), binding: bindingOf(child.target.asyncDir, 0) },
		waiting: [],
		others: [{ blockId: runBlock, binding: bindingOf(run.target.asyncDir) }],
	});
});

test("with Placement tab, a Waiting inspector asked for again still swaps into the Bottom pane, while new ones open in tabs", async () => {
	const before = createHarness(tempRoot);
	await before.startSession();
	const run = before.context();
	const child0 = before.context({ index: 0 });
	await before.plugin().open(run, before.launch(run), {});
	await before.plugin().open(child0, before.launch(child0), {});
	await before.shutdownSession("reload");

	const h = createHarness(() => before.root, { rex: before.rex, settings: TAB });
	await h.startSession({ reason: "reload" });
	const child1 = h.context({ index: 1 });
	await h.plugin().open(child1, h.launch(child1), {});
	expect(h.rex.tabs()).toEqual([
		{ label: "pi", panes: { direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 } },
		{ label: "child · child 1", panes: CHILD_1 },
	]);

	const asked = await h.plugin().open(run, h.launch(run), {});
	expect(text(asked)).toBe(`Rex inspector ${h.rex.blockId(RUN)} for async run run-0001 was waiting; `
		+ "swapped it back into the Bottom pane. Child inspector run-0001 child 0 is now waiting.");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toMatchObject([{ pane: CHILD_0, minimized: true }]);
	expect(h.rex.tabs()[1]).toEqual({ label: "child · child 1", panes: CHILD_1 });
});

test("status says an inspector the user dragged into the Parent Pi's tab, outside the Bottom pane, is in the Parent Pi's tab", async () => {
	const h = createHarness(tempRoot, { settings: TAB });
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const runBlock = h.rex.blockId(RUN);
	h.rex.moveBelow(runBlock, PARENT_BLOCK);

	expect(text(await h.plugin().status!(run))).toStartWith(
		`Rex inspector ${runBlock} is open for async run run-0001, in the Parent Pi's tab.\n`,
	);
});

test("with Placement tab, an inspector that exited in the Bottom pane is replaced there, not in a tab", async () => {
	const before = createHarness(tempRoot);
	await before.startSession();
	const run = before.context();
	await before.plugin().open(run, before.launch(run), {});
	await before.shutdownSession("reload");

	const h = createHarness(() => before.root, { rex: before.rex, settings: TAB });
	await h.startSession({ reason: "reload" });
	const exitedBlock = h.rex.blockId(RUN);
	h.rex.exitRunner(exitedBlock, 1);

	const result = await h.plugin().open(run, h.launch(run), {});
	const freshBlock = h.rex.blockId(RUN);
	expect(freshBlock).not.toBe(exitedBlock);
	expect(text(result)).toStartWith(`Opened Rex inspector ${freshBlock} for async run run-0001 in the Bottom pane. `
		+ "Replaced an inspector that had exited. ");
	expect(h.rex.tabs()).toEqual([{ label: "pi", panes: { direction: "vertical", ratio: 0.6, before: "pi", after: RUN } }]);
	expect(h.rex.floatingWindows()).toEqual([]);
});
