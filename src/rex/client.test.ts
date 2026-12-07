import { expect, test } from "bun:test";
import { createRexClient, type Runner } from "./client.ts";
import { findRex } from "./lookup.ts";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("openPane preserves focus and reads only the first split block ID", async () => {
	const calls: string[][] = [];
	const runner: Runner = async (binary, args) => {
		expect(binary).toBe("/rex/bin/rex");
		calls.push(args);
		return { code: 0, stdout: '{"block_ids":["child","parent"]}', stderr: "" };
	};
	const rex = createRexClient("/rex/bin/rex", "session", runner);
	expect(await rex.openPane({ anchor: "parent", direction: "right", ratio: 40, label: "scout", cwd: "/work", argv: ["pi", "Task: 'hello'\nworld"] })).toBe("child");
	expect(calls).toEqual([["--autostart=false", "--timeout", "3s", "split", "-s", "session", "-b", "parent", "--split=right", "--ratio", "40", "--focus=false", "--label", "scout", "-c", "/work", "--shell=none", "--keep-open", "--json", "--", "pi", "Task: 'hello'\nworld"]]);
});

test("focusedBlockId reads the active window from a recorded session.view shape", async () => {
	// Recorded session.view excerpt with IDs replaced and unrelated blocks omitted.
	const view = {
		revision: 180,
		session_id: "session:example",
		active_window_id: "window:example",
		windows: [
			{ window_id: "window:background", focused_block_id: "block:background", layers: [], blocks: [] },
			{ window_id: "window:example", focused_block_id: "block:focused", layers: [], blocks: [{ block_id: "block:focused" }] },
		],
	};
	const rex = createRexClient("/rex/bin/rex", "session:example", async (binary, args) => {
		expect(binary).toBe("/rex/bin/rex");
		expect(args).toEqual(["--autostart=false", "--timeout", "3s", "api", "call", "session.view", "-s", "session:example"]);
		return { code: 0, stdout: JSON.stringify(view), stderr: "" };
	});
	expect(await rex.focusedBlockId()).toBe("block:focused");
});

test.each([
	{},
	{ active_window_id: "missing", windows: [{ window_id: "other", focused_block_id: "block:other" }] },
	{ active_window_id: "w", windows: [null, { window_id: "w", focused_block_id: 42 }] },
])("focusedBlockId returns undefined when the active window has no focus: %j", async (view) => {
	const rex = createRexClient("rex", "s", async () => ({ code: 0, stdout: JSON.stringify(view), stderr: "" }));
	expect(await rex.focusedBlockId()).toBeUndefined();
});

test.each([
	{ code: 1, stdout: "{}", stderr: "view unavailable" },
	{ code: null, stdout: "{}", stderr: "timeout" },
	{ code: 0, stdout: "not JSON", stderr: "" },
])("focusedBlockId rejects an unreadable view: %j", async (result) => {
	const rex = createRexClient("rex", "s", async () => result);
	await expect(rex.focusedBlockId()).rejects.toBeInstanceOf(Error);
});

test.each([
	[0, '{"last_exit":null}', "running"],
	[0, '{"last_exit":{"exit_code":0}}', "exited"],
	[0, '{"last_exit":{"exit_code":1}}', "exited"],
	[0, '{"last_exit":{"exit_code":"0"}}', "unknown"],
	[0, '{}', "unknown"],
	[1, '{"last_exit":{"exit_code":0}}', "unknown"],
	[null, '{"last_exit":null}', "unknown"],
] as const)("paneProcess reads process state from code %s and %s", async (code, stdout, state) => {
	const signal = new AbortController().signal;
	const rex = createRexClient("rex", "s", async (binary, args, options) => {
		expect(binary).toBe("rex");
		expect(args).toEqual(["--autostart=false", "--timeout", "3s", "block", "call", "-s", "s", "-b", "b", "process"]);
		expect(options?.signal).toBe(signal);
		return { code, stdout, stderr: "" };
	});
	expect(await rex.paneProcess("b", { signal })).toBe(state);
});

test("focusPane scopes focus to its session", async () => {
	const rex = createRexClient("rex", "s", async (_binary, args) => {
		expect(args).toEqual(["--autostart=false", "--timeout", "3s", "block", "focus", "b", "-s", "s"]);
		return { code: 0, stdout: "", stderr: "" };
	});
	expect((await rex.focusPane("b")).code).toBe(0);
});

test("closePane scopes the close to its session", async () => {
	const calls: string[][] = [];
	const rex = createRexClient("rex", "s", async (_binary, args) => {
		calls.push(args);
		return { code: 0, stdout: "", stderr: "" };
	});
	await rex.closePane("b");
	expect(calls).toEqual([["--autostart=false", "--timeout", "3s", "block", "close", "b", "-s", "s"]]);
});

test.each([
	{ code: 0, stdout: "not json", stderr: "" },
	{ code: 0, stdout: '{"block_ids":[]}', stderr: "" },
	{ code: 1, stdout: "", stderr: "request timed out" },
	{ code: null, stdout: "", stderr: "" },
])("a failed or unreadable split result rejects", async (result) => {
	const rex = createRexClient("rex", "s", async () => result);
	await expect(rex.openPane({ anchor: "p", direction: "right", ratio: 40, label: "s", cwd: "/", argv: ["pi"] })).rejects.toBeInstanceOf(Error);
});

test("binary lookup checks REX_BIN_DIR before PATH and skips non-executable files", () => {
	const dir = mkdtempSync(join(tmpdir(), "rex-lookup-"));
	try {
		const preferred = join(dir, "preferred");
		const fallback = join(dir, "fallback");
		mkdirSync(preferred);
		mkdirSync(fallback);
		for (const place of [preferred, fallback]) {
			writeFileSync(join(place, "rex"), "#!/bin/sh\n", { mode: 0o700 });
		}
		expect(findRex({ REX_BIN_DIR: preferred, PATH: fallback })).toBe(join(preferred, "rex"));
		chmodSync(join(preferred, "rex"), 0o600);
		expect(findRex({ REX_BIN_DIR: preferred, PATH: fallback })).toBe(join(fallback, "rex"));
		expect(findRex({ PATH: join(dir, "missing") })).toBeUndefined();
	} finally { rmSync(dir, { recursive: true, force: true }); }
});
