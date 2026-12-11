import { expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InspectorContext } from "./types.ts";
import { bindingOf, createHarness, PARENT_BLOCK, RUN, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

/** pi-subagents rewrites the run's `status.json`. */
function writeStatus(context: InspectorContext, status: Record<string, unknown>) {
	writeFileSync(join(context.target.asyncDir, "status.json"), JSON.stringify({ runId: context.target.runId, ...status }));
}

test("an inspector closes 60 s after its run is Finished", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	writeStatus(run, { state: "complete", endedAt: h.now() });

	await h.advance(59_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	await h.advance(2_000);
	expect(h.rex.parentTab()).toBe("pi");
	expect(existsSync(bindingOf(run.target.asyncDir))).toBe(false);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("a run that's resumed drops its countdown", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	writeStatus(run, { state: "complete", endedAt: h.now() });
	await h.advance(40_000);
	writeStatus(run, { state: "running" });

	await h.advance(80_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
});

test("an inspector whose run directory was deleted closes 60 s after the closer noticed, unless Rex restarted its pane", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const [first, second] = [h.context(), h.context({ runId: "run-0002" })];
	await h.plugin().open(first, h.launch(first), {});
	await h.plugin().open(second, h.launch(second), {});
	h.rex.restartWithShell(h.rex.blockId("pi-inspector-run-0002"));
	for (const run of [first, second]) rmSync(run.target.asyncDir, { recursive: true });

	// The first check, 2 s on, notices.
	await h.advance(61_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: "pi-inspector-run-0002" });
	expect(h.rex.floatingWindows()).toMatchObject([{ pane: RUN, minimized: true }]);
	await h.advance(1_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: "pi-inspector-run-0002" });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("a Child inspector in the Bottom pane closes once its child is Finished, and the Waiting Run inspector swaps back", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), {});
	writeStatus(run, { state: "running", steps: [{ status: "complete", endedAt: h.now() }, { status: "running" }] });

	await h.advance(61_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(existsSync(bindingOf(child.target.asyncDir, 0))).toBe(false);
	expect(h.plugin().owns(run)).toBe(true);
});

test("a Pi's closer closes only its own inspectors and leaves another Pi's", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	const other = createHarness(() => h.root, { rex: h.rex, env: { REX_BLOCK: h.rex.startPi("pi 2") } });
	await other.startSession();
	const otherRun = other.context({ runId: "run-0002" });
	await other.plugin().open(otherRun, other.launch(otherRun), {});
	writeStatus(run, { state: "complete", endedAt: h.now() });
	writeStatus(otherRun, { state: "complete", endedAt: h.now() });

	await h.advance(61_000);
	expect(h.rex.parentTab()).toBe("pi");
	expect(other.rex.parentTab(other.env.REX_BLOCK)).toEqual({ direction: "vertical", ratio: 0.6, before: "pi 2", after: "pi-inspector-run-0002" });
	expect(other.plugin().owns(otherRun)).toBe(true);
});

test("after /reload the next Pi in the pane carries on the countdown from saved data", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	writeStatus(run, { state: "complete", endedAt: h.now() });
	await h.advance(30_000);
	await h.shutdownSession("reload");

	const next = createHarness(() => h.root, { rex: h.rex, startAt: h.now() });
	await next.startSession({ reason: "reload" });
	await next.advance(29_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	await next.advance(2_000);
	expect(h.rex.parentTab()).toBe("pi");
});

test("a Pi's closer stops at session_shutdown", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	writeStatus(run, { state: "complete", endedAt: h.now() });
	await h.shutdownSession("new");

	await h.advance(120_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
});

test("with lingerSeconds \"never\" an inspector stays open after its run is Finished", async () => {
	const h = createHarness(tempRoot, { settings: { piSubagentsRexInspector: { lingerSeconds: "never" } } });
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	writeStatus(run, { state: "complete", endedAt: h.now() });

	await h.advance(600_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(existsSync(bindingOf(run.target.asyncDir))).toBe(true);
});

test("with lingerSeconds 0 an inspector closes at the next check after its run is Finished", async () => {
	const h = createHarness(tempRoot, { env: { REX_BLOCK: PARENT_BLOCK, PI_SUBAGENTS_REX_INSPECTOR_LINGER_SECONDS: "0" } });
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	writeStatus(run, { state: "stopped", endedAt: h.now() });

	await h.advance(2_000);
	expect(h.rex.parentTab()).toBe("pi");
});

test("asking for an inspector after its run is Finished moves its deadline to 60 s after that request", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});
	writeStatus(run, { state: "failed", endedAt: h.now() });

	await h.advance(40_000);
	await h.plugin().open(run, h.launch(run), {});
	await h.advance(59_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	await h.advance(2_000);
	expect(h.rex.parentTab()).toBe("pi");
});

test("an inspector focused at its deadline stays, and closes once it has been unfocused for 30 s", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), { focus: true });
	writeStatus(run, { state: "complete", endedAt: h.now() });

	await h.advance(120_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	// The user goes back to Pi; the inspector is still visible in the Bottom pane, but unfocused.
	h.rex.focusBlock(PARENT_BLOCK);
	await h.advance(29_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	await h.advance(8_000);
	expect(h.rex.parentTab()).toBe("pi");
	expect(existsSync(bindingOf(run.target.asyncDir))).toBe(false);
});

test("an inspector the user left with Ctrl-C closes at once, even with lingerSeconds \"never\", and the Waiting inspector swaps back", async () => {
	const h = createHarness(tempRoot, { settings: { piSubagentsRexInspector: { lingerSeconds: "never" } } });
	await h.startSession();
	const run = h.context();
	const child = h.context({ index: 0 });
	await h.plugin().open(run, h.launch(run), {});
	await h.plugin().open(child, h.launch(child), { focus: true });

	h.rex.exitRunner(h.rex.blockId(`${RUN}-child-0`), -1, "signal: interrupt");
	await h.advance(2_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([]);
	expect(existsSync(bindingOf(child.target.asyncDir, 0))).toBe(false);
});

test("a crashed inspector stays open for its Linger, counted from when the crash was noticed, then closes", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const run = h.context();
	await h.plugin().open(run, h.launch(run), {});

	// `kill -9` on the runner: a signal, but not Ctrl-C's.
	h.rex.exitRunner(h.rex.blockId(RUN), -1, "signal: killed");
	// The first check, 2 s on, notices.
	await h.advance(61_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	await h.advance(1_000);
	expect(h.rex.parentTab()).toBe("pi");
	expect(existsSync(bindingOf(run.target.asyncDir))).toBe(false);
});

test("a Waiting inspector the user restored by hand stays in its Floating window and closes at its deadline", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const child = h.context({ index: 0 });
	const run = h.context();
	await h.plugin().open(child, h.launch(child), {});
	await h.plugin().open(run, h.launch(run), {});
	writeStatus(run, { state: "running", steps: [{ status: "complete", endedAt: h.now() }] });

	await h.advance(30_000);
	h.rex.focusBlock(h.rex.blockId(`${RUN}-child-0`));
	await h.advance(10_000);
	h.rex.focusBlock(PARENT_BLOCK);
	await h.advance(19_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([{ pane: `${RUN}-child-0`, minimized: false, bounds: [0.55, 0.5, 0.42, 0.45] }]);
	await h.advance(2_000);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: RUN });
	expect(h.rex.floatingWindows()).toEqual([]);
});
