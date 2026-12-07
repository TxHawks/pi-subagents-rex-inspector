import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness, text, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const bindingOf = (asyncDir: string) => join(asyncDir, "inspectors", "rex.json");

const RUN = "pi-inspector-run-0001";
const CHILD_0 = "pi-inspector-run-0001-child-0";

test("an inspector whose runner pid Rex couldn't report opens without one in its binding", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	h.rex.failNext("process", "rex: request timed out after 3s");

	const result = await h.plugin().open(run, h.launch(run), {});
	expect(result.isError).toBeUndefined();
	expect(h.rex.parentTab()).toMatchObject({ before: "pi", after: RUN });
	const binding = readJson(bindingOf(run.target.asyncDir));
	expect(binding.blockId).toBe(h.rex.blockId(RUN));
	expect(binding.runnerPid).toBeUndefined();
	expect(text(result)).toStartWith("Opened read-only Rex inspector");
});

test("a pane Rex restarted with a shell is reported stale, left open, and a fresh inspector opens", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const staleBlock = h.rex.blockId(RUN);
	h.rex.restartWithShell(staleBlock);

	const status = await h.plugin().status!(run);
	expect(status.isError).toBeUndefined();
	expect(text(status)).toStartWith(
		`Rex pane ${staleBlock} for async run run-0001 no longer runs the inspector (Rex probably restarted); the binding is stale.\n`,
	);

	const result = await h.plugin().open(run, h.launch(run), {});
	const freshBlock = readJson(bindingOf(run.target.asyncDir)).blockId;
	expect(freshBlock).not.toBe(staleBlock);
	expect(text(result)).toStartWith(`Opened read-only Rex inspector ${freshBlock} for async run run-0001 in the Bottom pane. `
		+ "The old pane no longer ran the inspector and was left open. Closing it does not stop the run.\n");
	expect(h.rex.parentTab()).toEqual({
		direction: "vertical", ratio: 0.6, before: { direction: "vertical", ratio: 0.6, before: "pi", after: RUN }, after: RUN,
	});
	expect(readJson(h.stateFile)).toEqual({ bottom: { blockId: freshBlock, binding: bindingOf(run.target.asyncDir) }, waiting: [], others: [] });
});

test("closing a stale inspector removes its binding and leaves the pane open", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const staleBlock = h.rex.blockId(RUN);
	h.rex.restartWithShell(staleBlock);

	const closed = await h.plugin().close!(run);
	expect(closed.isError).toBeUndefined();
	expect(text(closed)).toBe(
		`Rex pane ${staleBlock} no longer runs the inspector for async run run-0001; removed the stale binding and left the pane open.`,
	);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.plugin().owns(run)).toBe(false);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("an inspector Rex can't check is an error for open, status and close, which keep its binding and open nothing", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const binding = readJson(bindingOf(run.target.asyncDir));
	const timedOut = "Rex inspector error (TIMEOUT): rex: request timed out after 3s";

	for (const ask of [() => h.plugin().open(run, h.launch(run), {}), () => h.plugin().status!(run), () => h.plugin().close!(run)]) {
		h.rex.failNext("process", "rex: request timed out after 3s");
		const result = await ask();
		expect(result.isError).toBe(true);
		expect(text(result)).toBe(timedOut);
	}
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(readJson(bindingOf(run.target.asyncDir))).toEqual(binding);
	expect(readJson(h.stateFile).bottom.blockId).toBe(binding.blockId);
});

test("an inspector that exited in the Bottom pane is reported, then replaced in place without waiting or resizing", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const exitedBlock = h.rex.blockId(RUN);
	h.rex.exitRunner(exitedBlock, 1);

	const status = await h.plugin().status!(run);
	expect(text(status)).toStartWith(
		`Rex inspector ${exitedBlock} for async run run-0001 has exited (code 1); its pane is still open, in the Bottom pane.\n`,
	);

	const result = await h.plugin().open(run, h.launch(run), {});
	const freshBlock = h.rex.blockId(RUN);
	expect(freshBlock).not.toBe(exitedBlock);
	expect(text(result)).toStartWith(`Opened read-only Rex inspector ${freshBlock} for async run run-0001 in the Bottom pane. `
		+ "Replaced an inspector that had exited. Closing it does not stop the run.\n");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(h.rex.focused()).toBe("pi");
	expect(readJson(bindingOf(run.target.asyncDir)).blockId).toBe(freshBlock);
	expect(readJson(h.stateFile)).toEqual({ bottom: { blockId: freshBlock, binding: bindingOf(run.target.asyncDir) }, waiting: [], others: [] });
});

test("an inspector that exited while waiting is closed, and a fresh one opens in the Bottom pane", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	const exitedBlock = h.rex.blockId(RUN);
	h.rex.exitRunner(exitedBlock, 0);

	const result = await h.plugin().open(run, h.launch(run), {});
	const freshBlock = h.rex.blockId(RUN);
	expect(freshBlock).not.toBe(exitedBlock);
	expect(text(result)).toStartWith(`Opened read-only Rex inspector ${freshBlock} for async run run-0001 in the Bottom pane. `
		+ "Child inspector run-0001 child 0 is now waiting in a minimized Floating window. Replaced an inspector that had exited. ");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toMatchObject([{ pane: CHILD_0, minimized: true }]);
	expect(readJson(h.stateFile)).toEqual({
		bottom: { blockId: freshBlock, binding: bindingOf(run.target.asyncDir) },
		waiting: [{ blockId: h.rex.blockId(CHILD_0), binding: join(child.target.asyncDir, "inspectors", "rex-0.json") }],
		others: [],
	});
});

test("asking for an inspector the user closed opens a fresh one in its place", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const goneBlock = h.rex.blockId(RUN);
	h.rex.closeBlock(goneBlock);

	const result = await h.plugin().open(run, h.launch(run), {});
	const freshBlock = h.rex.blockId(RUN);
	expect(freshBlock).not.toBe(goneBlock);
	expect(text(result)).toStartWith(`Opened read-only Rex inspector ${freshBlock} for async run run-0001 in the Bottom pane. Closing it does not stop the run.\n`);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(readJson(bindingOf(run.target.asyncDir)).blockId).toBe(freshBlock);
	expect(readJson(h.stateFile)).toEqual({ bottom: { blockId: freshBlock, binding: bindingOf(run.target.asyncDir) }, waiting: [], others: [] });
});
