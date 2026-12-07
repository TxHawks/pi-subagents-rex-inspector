import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { createHarness, PARENT_BLOCK, text, useTempRoots } from "../test/harness.ts";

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

test("a Parent Pi's lock held by another live Pi for over 10 s returns an error and opens nothing", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	mkdirSync(h.stateLock, { recursive: true });
	writeFileSync(join(h.stateLock, "owner.json"), JSON.stringify({ token: "another-pi", pid: process.pid, hostname: hostname() }));
	const run = h.context();

	const opening = h.plugin().open(run, h.launch(run), {});
	await h.advance(10_000);
	const result = await opening;
	expect(result.isError).toBe(true);
	expect(text(result)).toBe(`Rex inspector error: another Pi kept the Parent Pi ${PARENT_BLOCK}'s inspectors locked for 10 s; try again.`);
	expect(h.rex.parentTab()).toBe("pi");
	expect(h.plugin().owns(run)).toBe(false);
});

test("a Parent Pi's lock left by a Pi that died doesn't block", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	mkdirSync(h.stateLock, { recursive: true });
	writeFileSync(join(h.stateLock, "owner.json"), JSON.stringify({ token: "dead-pi", pid: 99_999_999, hostname: hostname() }));
	const run = h.context();

	await h.plugin().open(run, h.launch(run), {});
	expect(h.rex.parentTab()).toMatchObject({ before: "pi", after: RUN });
	expect(existsSync(h.stateLock)).toBe(false);
});
