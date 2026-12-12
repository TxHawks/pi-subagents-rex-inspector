import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { FAKE_REX_SERVER, type FakeRex } from "../test/fake-rex.ts";
import { bindingOf, CHILD_0, createHarness, readJson, RUN, text, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

/** Another Pi on the same machine: its own pane in a tab of its own, the same fake Rex and temp root. */
function anotherPi(first: ReturnType<typeof createHarness>, options: { env?: NodeJS.ProcessEnv } = {}) {
	const env = options.env ?? { REX_BLOCK: first.rex.startPi("pi 2") };
	return createHarness(() => first.root, { rex: first.rex, env });
}

test("another Pi, and a Pi outside Rex, own a Pi's inspector and report it in another Pi's Bottom pane", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const blockId = h.rex.blockId(RUN);

	for (const pi of [anotherPi(h), anotherPi(h, { env: {} })]) {
		await pi.startSession();
		const context = pi.context();
		expect(pi.plugin().owns(context)).toBe(true);
		expect(text(await pi.plugin().status!(context))).toBe(`Rex inspector ${blockId} is open for async run run-0001, in another Pi's Bottom pane.\n`
			+ `Run state: running\nBinding: ${bindingOf(run.target.asyncDir)}`);
	}
});

test("another Pi reports a Pi's inspector in a tab as in another Pi's tab", async () => {
	const h = createHarness(tempRoot, { settings: { piSubagentsRexInspector: { placement: "tab" } } });
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const other = anotherPi(h);
	await other.startSession();

	expect(text(await other.plugin().status!(other.context()))).toStartWith(
		`Rex inspector ${h.rex.blockId(RUN)} is open for async run run-0001, in another Pi's tab "run run-0001".\n`,
	);
});

test("a Pi outside Rex closes a Pi's inspector when it finds rex, and otherwise gets REX_UNAVAILABLE", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const blockId = h.rex.blockId(RUN);
	const outside = anotherPi(h, { env: {} });
	await outside.startSession();

	const noRex = outside.context({ env: {} });
	for (const ask of [() => outside.plugin().status!(noRex), () => outside.plugin().close!(noRex)]) {
		const result = await ask();
		expect(result.isError).toBe(true);
		expect(text(result)).toStartWith("Rex inspector error (REX_UNAVAILABLE): ");
	}
	expect(h.rex.parentTab()).toMatchObject({ before: "pi", after: RUN });

	const closed = await outside.plugin().close!(outside.context());
	expect(text(closed)).toBe(`Closed Rex inspector ${blockId} for async run run-0001. The run continues. The Bottom pane closed.`);
	expect(h.rex.parentTab()).toBe("pi");
	expect(h.plugin().owns(run)).toBe(false);
});

test("closing an inspector in another Pi's Bottom pane swaps that Pi's previous inspector back", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	const childBlock = h.rex.blockId(CHILD_0);
	const other = anotherPi(h);
	await other.startSession();

	const closed = await other.plugin().close!(other.context({ index: 0 }));
	expect(text(closed)).toBe(`Closed Rex inspector ${childBlock} for async run run-0001 child 0. The run continues. `
		+ "Run inspector run-0001 swapped back into the Bottom pane.");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(readJson(h.stateFile)).toMatchObject({ bottom: { blockId: h.rex.blockId(RUN), binding: bindingOf(run.target.asyncDir) }, waiting: [], others: [] });
	expect(other.rex.parentTab(other.env.REX_BLOCK)).toBe("pi 2");
});

test("asking for another Pi's Waiting inspector leaves it there, asking Rex to focus it in that Pi's tab only when asked", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	const runBlock = h.rex.blockId(RUN);
	const other = anotherPi(h);
	await other.startSession();
	const asked = other.context();

	await other.advance(5_000);
	const again = await other.plugin().open(asked, other.launch(asked), {});
	expect(text(again)).toBe(`Rex inspector ${runBlock} for async run run-0001 is already open, waiting in another Pi's minimized Floating window; it stays there.`);
	expect(h.rex.focused()).toBe("pi");
	expect(readJson(bindingOf(run.target.asyncDir))).toMatchObject({ parentBlockId: h.env.REX_BLOCK, lastRequestedAt: "2026-12-07T12:00:05.000Z" });

	await other.advance(5_000);
	const focused = await other.plugin().open(asked, other.launch(asked), { focus: true });
	expect(text(focused)).toBe(`Rex inspector ${runBlock} for async run run-0001 is already open, in another Pi's Floating window; `
		+ `asked Rex to focus it in tab "pi" (the Rex app may stay on the current tab); it stays there.`);
	expect(h.rex.focused()).toBe(RUN);
	expect(readJson(bindingOf(run.target.asyncDir))).toMatchObject({
		lastRequestedAt: "2026-12-07T12:00:10.000Z",
		lastFocusedAt: "2026-12-07T12:00:10.000Z",
	});
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toMatchObject([{ pane: RUN, minimized: false }]);
	expect(other.rex.parentTab(other.env.REX_BLOCK)).toBe("pi 2");
	expect(readJson(h.stateFile)).toMatchObject({ bottom: { blockId: h.rex.blockId(CHILD_0) }, waiting: [{ blockId: runBlock }] });
});

test("asking for an Orphan's inspector asks Rex to focus it where it is, in another Pi's tab, and it stays there", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const runBlock = h.rex.blockId(RUN);
	h.rex.closeBlock(h.env.REX_BLOCK!);
	const other = anotherPi(h);
	await other.startSession();
	const asked = other.context();

	const focused = await other.plugin().open(asked, other.launch(asked), { focus: true });
	expect(text(focused)).toBe(`Rex inspector ${runBlock} for async run run-0001 is already open, in another Pi's tab "pi"; `
		+ `asked Rex to focus it in tab "pi" (the Rex app may stay on the current tab); it stays there.`);
	expect(other.rex.focused()).toBe(RUN);
	expect(readJson(bindingOf(run.target.asyncDir))).toMatchObject({ blockId: runBlock, parentBlockId: h.env.REX_BLOCK });
	expect(other.rex.parentTab(other.env.REX_BLOCK)).toBe("pi 2");
});

test("asking for another Pi's exited inspector closes it, swapping that Pi's previous inspector back, and opens a fresh one here", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(child, h.launch(child), {});
	await h.plugin().open(run, h.launch(run), {});
	h.rex.exitRunner(h.rex.blockId(RUN), 1);
	const other = anotherPi(h);
	await other.startSession();
	const asked = other.context();

	const result = await other.plugin().open(asked, other.launch(asked), {});
	const freshBlock = readJson(bindingOf(run.target.asyncDir)).blockId;
	expect(text(result)).toStartWith(`Opened Rex inspector ${freshBlock} for async run run-0001 in the Bottom pane. `
		+ "Replaced an inspector that had exited. Closing it does not stop the run.\n");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(readJson(h.stateFile)).toMatchObject({ bottom: { blockId: h.rex.blockId(CHILD_0), binding: bindingOf(child.target.asyncDir, 0) }, waiting: [], others: [] });
	expect(other.rex.parentTab(other.env.REX_BLOCK)).toEqual({ direction: "vertical", ratio: 0.6, before: "pi 2", after: RUN });
	expect(readJson(bindingOf(run.target.asyncDir))).toMatchObject({ parentBlockId: other.env.REX_BLOCK });
	expect(readJson(other.stateFile)).toMatchObject({ bottom: { blockId: freshBlock, binding: bindingOf(run.target.asyncDir) }, waiting: [], others: [] });
});

test.each([
	["the user closed", (rex: FakeRex, blockId: string) => rex.closeBlock(blockId), "pi"],
	["Rex restarted with a shell", (rex: FakeRex, blockId: string) => rex.restartWithShell(blockId), { direction: "vertical", ratio: 0.6, before: "pi", after: RUN }],
])("asking for another Pi's inspector %s opens a fresh one here, under this Pi", async (_case, kill, firstPiTab) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	kill(h.rex, h.rex.blockId(RUN));
	const other = anotherPi(h);
	await other.startSession();
	const asked = other.context();

	await other.plugin().open(asked, other.launch(asked), {});
	const freshBlock = readJson(bindingOf(run.target.asyncDir)).blockId;
	expect(h.rex.parentTab()).toEqual(firstPiTab);
	expect(other.rex.parentTab(other.env.REX_BLOCK)).toEqual({ direction: "vertical", ratio: 0.6, before: "pi 2", after: RUN });
	expect(readJson(bindingOf(run.target.asyncDir))).toMatchObject({ parentBlockId: other.env.REX_BLOCK });
	expect(readJson(other.stateFile)).toMatchObject({ bottom: { blockId: freshBlock, binding: bindingOf(run.target.asyncDir) }, waiting: [], others: [] });
	expect(existsSync(h.stateFile)).toBe(false);
});

test.each([
	["in another Rex session", { session_id: "session:0190a0b1-0000-7000-8000-0000000000bb" }, ` in Rex session "fake"`],
	["on another Rex server", { endpoint: "unix:///fake/other/server.sock" }, ` on Rex server ${FAKE_REX_SERVER}`],
])("a Pi %s is told where another Pi's inspector is", async (_case, whoami, suffix) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const env = { REX_BLOCK: h.rex.startPi("pi 2") };
	const other = createHarness(() => h.root, {
		rex: h.rex,
		env,
		runner: async (binary, args) => {
			const answer = await h.rex.runner(binary, args);
			return args.includes("whoami") ? { ...answer, stdout: JSON.stringify({ ...JSON.parse(answer.stdout), ...whoami }) } : answer;
		},
	});
	await other.startSession();

	expect(text(await other.plugin().status!(other.context()))).toStartWith(
		`Rex inspector ${h.rex.blockId(RUN)} is open for async run run-0001, in another Pi's Bottom pane${suffix}.\n`,
	);
});
