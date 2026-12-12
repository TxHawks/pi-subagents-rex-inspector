import { expect, test } from "bun:test";
import { existsSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FAKE_REX_SERVER } from "../test/fake-rex.ts";
import { bindingOf, createHarness, PARENT_BLOCK, readJson, RUN, text, useTempRoots, writeStatus } from "../test/harness.ts";
import type { InspectorContext } from "./types.ts";

const tempRoot = useTempRoots();

test("the first inspector opens in a new Bottom pane under Pi's pane, leaving focus alone", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context();
	const result = await h.plugin().open(context, h.launch(context, { steer: true, stop: false }), {});

	const label = RUN;
	const blockId = h.rex.blockId(label);
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: label });
	expect(h.rex.focused()).toBe("pi");
	expect(h.rex.block(label)).toEqual({ cwd: join(h.root, "project"), keepOpen: true });
	expect(result.isError).toBeUndefined();
	expect(text(result)).toBe(
		`Opened Rex inspector ${blockId} for async run run-0001 in the Bottom pane. Closing it does not stop the run.\n`
		+ "Controls inside the inspector: steer <message>, status.",
	);
	const bindingPath = bindingOf(context.target.asyncDir);
	expect(readJson(bindingPath)).toEqual({
		schemaVersion: 1,
		kind: "rex-inspector",
		runId: "run-0001",
		asyncDir: context.target.asyncDir,
		command: h.launch(context).displayCommand,
		blockId,
		parentBlockId: PARENT_BLOCK,
		server: FAKE_REX_SERVER,
		rexVersion: "1.0.2-preview.1",
		runnerPid: h.rex.runnerPid(label),
		openedAt: "2026-12-07T12:00:00.000Z",
		lastRequestedAt: "2026-12-07T12:00:00.000Z",
	});
	expect(readJson(h.stateFile)).toEqual({ bottom: { blockId, binding: bindingPath, runnerPid: h.rex.runnerPid(label) }, waiting: [], others: [] });
});

test("a child inspector asked for with focus opens focused, with its own label and binding", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context({ index: 2 });
	const result = await h.plugin().open(context, h.launch(context), { focus: true });

	const label = "pi-inspector-run-0001-child-2";
	expect(h.rex.focused()).toBe(label);
	expect(text(result)).toBe(
		`Opened Rex inspector ${h.rex.blockId(label)} for async run run-0001 child 2 in the Bottom pane. `
		+ "Closing it does not stop the run.\nControls inside the inspector: type guidance, steer <message>, stop, status.",
	);
	expect(readJson(bindingOf(context.target.asyncDir, 2))).toMatchObject({
		childIndex: 2,
		lastFocusedAt: "2026-12-07T12:00:00.000Z",
	});
});

test.each([
	["allows stop opens with stop", true, "Opened Rex inspector", "stop, status"],
	["allows neither steer nor stop opens read-only, with only status", false, "Opened read-only Rex inspector", "status"],
])("a Child inspector whose launch doesn't allow steer offers no typed guidance; one that %s", async (_case, stop, opened, controls) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context({ index: 1 });
	const result = await h.plugin().open(context, h.launch(context, { steer: false, stop }), {});

	expect(text(result)).toBe(
		`${opened} ${h.rex.blockId("pi-inspector-run-0001-child-1")} for async run run-0001 child 1 in the Bottom pane. `
		+ `Closing it does not stop the run.\nControls inside the inspector: ${controls}.`,
	);
});

test.each([
	["allows steer offers typed guidance, as plain text steers its one child", true, "type guidance, steer <message>, stop, status"],
	["doesn't allow steer offers none", false, "stop, status"],
])("a Run inspector for a single-agent run whose launch %s", async (_case, steer, controls) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context({ steps: [{ status: "running" }] });
	writeStatus(context, { mode: "single", state: "running", steps: [{ status: "running" }] });
	const result = await h.plugin().open(context, h.launch(context, { steer }), {});

	expect(text(result)).toBe(
		`Opened Rex inspector ${h.rex.blockId(RUN)} for async run run-0001 in the Bottom pane. `
		+ `Closing it does not stop the run.\nControls inside the inspector: ${controls}.`,
	);
});

test.each([
	["of a run with several children", (context: InspectorContext) =>
		writeStatus(context, { mode: "parallel", state: "running", steps: [{ status: "running" }, { status: "running" }] })],
	["whose status.json has no mode", (context: InspectorContext) => writeStatus(context, { state: "running" })],
	["whose status.json can't be parsed", (context: InspectorContext) =>
		writeFileSync(join(context.target.asyncDir, "status.json"), "{\"mode\": \"single\"")],
	["whose status.json is another run's", (context: InspectorContext) =>
		writeStatus(context, { runId: "run-0002", mode: "single", state: "running" })],
	["whose status.json is gone", (context: InspectorContext) => rmSync(join(context.target.asyncDir, "status.json"))],
])("a Run inspector %s offers no typed guidance, even when its launch allows steer", async (_case, writeRunStatus) => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context();
	writeRunStatus(context);
	const result = await h.plugin().open(context, h.launch(context), {});

	expect(text(result)).toEndWith("\nControls inside the inspector: steer <message>, stop, status.");
});

test.each([
	["rex can't be found", { REX_BLOCK: PARENT_BLOCK }, undefined],
	["the Rex server isn't running", undefined, "no Rex server is running at /tmp/rex.sock, and autostart is disabled"],
])("open returns REX_UNAVAILABLE when %s", async (_case, env, serverDown) => {
	const h = createHarness(tempRoot, serverDown ? { runner: async () => ({ code: 4, stdout: "", stderr: `Error: ${serverDown}\n` }) } : {});
	await h.startSession();
	const context = h.context({ env });
	const result = await h.plugin().open(context, h.launch(context), {});

	expect(result.isError).toBe(true);
	expect(text(result)).toStartWith("Rex inspector error (REX_UNAVAILABLE): ");
	expect(h.plugin().owns(context)).toBe(false);
	expect(h.rex.parentTab()).toBe("pi");
});

test("owns is true only for the run and child its binding names, however the run directory is reached", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context();
	await h.plugin().open(context, h.launch(context), {});
	const linked = join(h.root, "linked-run");
	symlinkSync(context.target.asyncDir, linked);

	expect(h.plugin().owns(context)).toBe(true);
	expect(h.plugin().owns({ ...context, target: { ...context.target, asyncDir: linked } })).toBe(true);
	expect(h.plugin().owns(h.context({ index: 0 }))).toBe(false);
	expect(h.plugin().owns(h.context({ runId: "run-0002" }))).toBe(false);
});

test("asking again for the inspector in the Bottom pane leaves it there, focusing it only when asked", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context();
	const label = RUN;
	await h.plugin().open(context, h.launch(context), {});
	const blockId = h.rex.blockId(label);
	const bindingPath = bindingOf(context.target.asyncDir);

	await h.advance(5_000);
	const again = await h.plugin().open(context, h.launch(context), {});
	expect(text(again)).toBe(`Rex inspector ${blockId} for async run run-0001 is already open, in the Bottom pane.`);
	expect(h.rex.focused()).toBe("pi");
	expect(readJson(bindingPath)).toMatchObject({ lastRequestedAt: "2026-12-07T12:00:05.000Z" });
	expect(readJson(bindingPath).lastFocusedAt).toBeUndefined();

	await h.advance(5_000);
	const focused = await h.plugin().open(context, h.launch(context), { focus: true });
	expect(text(focused)).toBe(`Rex inspector ${blockId} for async run run-0001 is already open, in the Bottom pane; focused it.`);
	expect(h.rex.focused()).toBe(label);
	expect(readJson(bindingPath)).toMatchObject({
		openedAt: "2026-12-07T12:00:00.000Z",
		lastRequestedAt: "2026-12-07T12:00:10.000Z",
		lastFocusedAt: "2026-12-07T12:00:10.000Z",
	});
	expect(h.rex.parentTab()).toEqual({ direction: "vertical", ratio: 0.6, before: "pi", after: label });
});

test("status reports an open inspector, then one the user closed, and changes nothing", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context();
	await h.plugin().open(context, h.launch(context), {});
	const blockId = h.rex.blockId(RUN);
	const bindingPath = bindingOf(context.target.asyncDir);
	const binding = readJson(bindingPath);

	expect(text(await h.plugin().status!(context))).toBe(
		`Rex inspector ${blockId} is open for async run run-0001, in the Bottom pane.\nRun state: running\nBinding: ${bindingPath}`,
	);
	h.rex.closeBlock(blockId);
	const gone = await h.plugin().status!(context);
	expect(gone.isError).toBeUndefined();
	expect(text(gone)).toBe(
		`Rex inspector ${blockId} for async run run-0001 no longer exists.\nRun state: running\nBinding: ${bindingPath}`,
	);
	expect(readJson(bindingPath)).toEqual(binding);
	expect(readJson(h.stateFile).bottom.blockId).toBe(blockId);
});

test("closing the Bottom pane's inspector closes the Bottom pane and removes its binding and state", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context();
	await h.plugin().open(context, h.launch(context), {});
	const blockId = h.rex.blockId(RUN);
	expect(statSync(dirname(h.stateFile)).mode & 0o777).toBe(0o700);

	const closed = await h.plugin().close!(context);
	expect(text(closed)).toBe(`Closed Rex inspector ${blockId} for async run run-0001. The run continues. The Bottom pane closed.`);
	expect(h.rex.parentTab()).toBe("pi");
	expect(h.plugin().owns(context)).toBe(false);
	expect(existsSync(bindingOf(context.target.asyncDir))).toBe(false);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("closing an inspector the user already closed removes its binding", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context();
	await h.plugin().open(context, h.launch(context), {});
	const blockId = h.rex.blockId(RUN);
	h.rex.closeBlock(blockId);

	const closed = await h.plugin().close!(context);
	expect(text(closed)).toBe(`Rex inspector ${blockId} for async run run-0001 was already closed; removed its binding.`);
	expect(h.plugin().owns(context)).toBe(false);
	expect(existsSync(h.stateFile)).toBe(false);
});

test("close reaches the inspector through its own block after the Parent Pi's pane is gone", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const context = h.context();
	await h.plugin().open(context, h.launch(context), {});
	h.rex.closeBlock(PARENT_BLOCK);

	const closed = await h.plugin().close!(context);
	expect(closed.isError).toBeUndefined();
	expect(() => h.rex.blockId(RUN)).toThrow();
	expect(h.plugin().owns(context)).toBe(false);
});

test.each([
	["the env var beats settings", { PI_SUBAGENTS_REX_INSPECTOR_BOTTOM_PANE_PERCENT: "30" }, { bottomPanePercent: 25 }, 0.7],
	["settings beat the default", {}, { bottomPanePercent: 25 }, 0.75],
	["the default is 40%", {}, {}, 0.6],
])("the Bottom pane's height: %s", async (_case, env, namespace, ratio) => {
	const h = createHarness(tempRoot, { env: { REX_BLOCK: PARENT_BLOCK, ...env }, settings: { piSubagentsRexInspector: namespace } });
	await h.startSession();
	const context = h.context();
	await h.plugin().open(context, h.launch(context), {});

	expect(h.rex.parentTab()).toMatchObject({ direction: "vertical", ratio, before: "pi" });
});
