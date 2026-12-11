import { expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { CommandResult, Runner } from "./rex/client.ts";
import { createFakeRex, type FakeRex } from "./test/fake-rex.ts";
import { bindingOf, CHILD_0, CHILD_1, createHarness, readJson, RUN, useTempRoots } from "./test/harness.ts";

const tempRoot = useTempRoots();

const CHILD_2 = "pi-inspector-run-0001-child-2";

/**
 * The fake Rex, recording every call made once `hold()` is called: `process`, `close`, or the
 * call's verb or API method. Held calls wait, in the order made, until the test answers them.
 */
function holdingRex(rex: FakeRex) {
	const made: string[] = [];
	const waiting: (() => void)[] = [];
	let holding = false;
	const runner: Runner = (binary, args) => {
		if (!holding) return rex.runner(binary, args);
		made.push(args.at(-1) === "process" ? "process" : args.includes("close") ? "close" : args.find((arg) => arg.startsWith("session.")) ?? args[3]!);
		return new Promise<CommandResult>((resolve) => waiting.push(() => resolve(rex.runner(binary, args))));
	};
	return {
		runner,
		hold: () => { holding = true; },
		made: () => [...made],
		/** Answers the next `count` held calls, oldest first. */
		answer: (count: number) => { for (const answer of waiting.splice(0, count)) answer(); },
	};
}

test("quitting Pi closes its inspectors in the Bottom pane, waiting and in a tab, and leaves another Pi's", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const [run, child0, child1] = [h.context(), h.context({ index: 0 }), h.context({ index: 1 })];
	await h.plugin().open(run, h.launch(run), {});
	h.rex.moveToNewTab(h.rex.blockId(RUN));
	await h.plugin().open(child0, h.launch(child0), {});
	await h.plugin().open(child1, h.launch(child1), {});
	const other = createHarness(() => h.root, { rex: h.rex, env: { REX_BLOCK: h.rex.startPi("pi 2") } });
	await other.startSession();
	const child2 = other.context({ index: 2 });
	await other.plugin().open(child2, other.launch(child2), {});

	await h.shutdownSession("quit");
	expect(h.rex.parentTab()).toBe("pi");
	expect(h.rex.floatingWindows()).toEqual([]);
	for (const label of [RUN, CHILD_0, CHILD_1]) expect(() => h.rex.blockId(label)).toThrow();
	expect(other.rex.parentTab(other.env.REX_BLOCK)).toEqual({ direction: "vertical", ratio: 0.6, before: "pi 2", after: CHILD_2 });
	for (const context of [run, child0, child1]) expect(existsSync(bindingOf(context.target.asyncDir, context.target.index))).toBe(false);
	expect(existsSync(h.stateFile)).toBe(false);
	expect(other.plugin().owns(child2)).toBe(true);
	expect(existsSync(other.stateFile)).toBe(true);
});

test("quitting Pi checks its inspectors all at once, then closes them all at once, and keeps their files until all are closed", async () => {
	const fakeRex = createFakeRex();
	const rex = holdingRex(fakeRex);
	const h = createHarness(tempRoot, { rex: fakeRex, runner: rex.runner });
	await h.startSession();
	const [run, child0, child1] = [h.context(), h.context({ index: 0 }), h.context({ index: 1 })];
	await h.plugin().open(run, h.launch(run), {});
	h.rex.moveToNewTab(h.rex.blockId(RUN));
	await h.plugin().open(child0, h.launch(child0), {});
	await h.plugin().open(child1, h.launch(child1), {});
	const bindings = [run, child0, child1].map((context) => bindingOf(context.target.asyncDir, context.target.index));
	rex.hold();

	const quitting = h.shutdownSession("quit");
	await h.advance(0);
	expect(rex.made()).toEqual(["process", "process", "process"]);
	rex.answer(1);
	await h.advance(0);
	expect(rex.made()).toEqual(["process", "process", "process"]);
	rex.answer(2);
	await h.advance(0);
	expect(rex.made()).toEqual(["process", "process", "process", "close", "close", "close"]);
	rex.answer(2);
	await h.advance(0);
	for (const binding of bindings) expect(existsSync(binding)).toBe(true);
	expect(existsSync(h.stateFile)).toBe(true);

	rex.answer(1);
	await quitting;
	expect(rex.made()).toHaveLength(6);
	for (const label of [RUN, CHILD_0, CHILD_1]) expect(() => h.rex.blockId(label)).toThrow();
	for (const binding of bindings) expect(existsSync(binding)).toBe(false);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("quitting Pi keeps a binding that another Pi pointed at its own inspector while the close was in flight", async () => {
	const fakeRex = createFakeRex();
	const rex = holdingRex(fakeRex);
	const h = createHarness(tempRoot, { rex: fakeRex, runner: rex.runner });
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const binding = bindingOf(run.target.asyncDir);
	const anotherBlock = "block:0190a0b1-0000-7000-8000-0000000000ff";
	rex.hold();

	const quitting = h.shutdownSession("quit");
	await h.advance(0);
	rex.answer(1);
	await h.advance(0);
	expect(rex.made()).toEqual(["process", "close"]);
	writeFileSync(binding, JSON.stringify({ ...readJson(binding), blockId: anotherBlock }));
	rex.answer(1);
	await quitting;
	expect(() => h.rex.blockId(RUN)).toThrow();
	expect(readJson(binding).blockId).toBe(anotherBlock);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("quitting Pi leaves a stale pane open where it is and removes its binding", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const [run, child0] = [h.context(), h.context({ index: 0 })];
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child0, h.launch(child0), {});
	h.rex.restartWithShell(h.rex.blockId(RUN));

	await h.shutdownSession("quit");
	expect(h.rex.parentTab()).toBe("pi");
	expect(h.rex.floatingWindows()).toMatchObject([{ pane: RUN, minimized: true }]);
	expect(existsSync(bindingOf(run.target.asyncDir))).toBe(false);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("quitting Pi closes an inspector whose run directory was deleted, unless Rex restarted its pane", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const [first, second] = [h.context(), h.context({ runId: "run-0002" })];
	await h.plugin().open(first, h.launch(first), {});
	await h.plugin().open(second, h.launch(second), {});
	h.rex.restartWithShell(h.rex.blockId("pi-inspector-run-0002"));
	for (const run of [first, second]) rmSync(run.target.asyncDir, { recursive: true });

	await h.shutdownSession("quit");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: "pi-inspector-run-0002" });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("quitting Pi after its pane was closed still closes its inspectors", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const [run, child0] = [h.context(), h.context({ index: 0 })];
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child0, h.launch(child0), {});
	h.rex.closeBlock(h.env.REX_BLOCK!);

	await h.shutdownSession("quit");
	for (const label of [RUN, CHILD_0]) expect(() => h.rex.blockId(label)).toThrow();
	expect(existsSync(bindingOf(child0.target.asyncDir, 0))).toBe(false);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("quitting Pi gives up on its inspectors after 5 s when Rex doesn't answer", async () => {
	const rex = createFakeRex();
	const h = createHarness(tempRoot, {
		rex,
		runner: (binary, args) => args.includes("close") ? new Promise(() => {}) : rex.runner(binary, args),
	});
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});

	let finished = false;
	const quitting = h.shutdownSession("quit").then(() => { finished = true; });
	await h.advance(4_999);
	expect(finished).toBe(false);
	await h.advance(1);
	await quitting;
	expect(finished).toBe(true);
});

test.each(["reload", "new", "resume", "fork"] as const)("/%s closes no inspector", async (reason) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const [run, child0] = [h.context(), h.context({ index: 0 })];
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child0, h.launch(child0), {});

	await h.shutdownSession(reason);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: CHILD_0 });
	expect(h.rex.floatingWindows()).toMatchObject([{ pane: RUN, minimized: true }]);
	expect(existsSync(bindingOf(run.target.asyncDir))).toBe(true);
	expect(existsSync(h.stateFile)).toBe(true);
});

test.each(["rejected", "unanswered"] as const)("a Pi in the same pane whose registration was %s, such as a runner child, closes nothing on quit", async (answer) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const child = createHarness(() => h.root, { rex: h.rex, env: h.env, answer });
	await child.startSession();

	await child.shutdownSession("quit");
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(existsSync(bindingOf(run.target.asyncDir))).toBe(true);
	expect(existsSync(h.stateFile)).toBe(true);
});
