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
	expect(readJson(h.stateFile)).toEqual({ bottom: { blockId: h.rex.blockId(RUN), binding: bindingOf(run.target.asyncDir) }, waiting: [], others: [] });
	expect(other.rex.parentTab(other.env.REX_BLOCK)).toBe("pi 2");
});
