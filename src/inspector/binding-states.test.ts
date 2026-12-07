import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness, text, useTempRoots } from "../test/harness.ts";

const tempRoot = useTempRoots();

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const bindingOf = (asyncDir: string) => join(asyncDir, "inspectors", "rex.json");

const RUN = "pi-inspector-run-0001";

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
