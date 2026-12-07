import { expect, test } from "bun:test";
import { createInspector } from "./plugin.ts";
import type { InspectorContext, InspectorLaunch } from "./types.ts";
import type { Runner } from "../rex/client.ts";
import { createFakeClock } from "../test/harness.ts";

const context: InspectorContext = {
	cwd: "/parent", env: { REX_BLOCK: "parent" },
	target: { runId: "run", asyncDir: "/runs/run", status: { state: "running", cwd: "/child" } },
};
const launch: InspectorLaunch = {
	executable: "/bin/node", argv: ["/inspector.js", "argument with spaces", "--flag"], displayCommand: "ignored",
	allowSteer: true, allowStop: true, sessionRoots: [],
};
function harness(failure?: "probe" | "close") {
	const commands: string[][] = [];
	const live = new Set<string>(["parent", "foreign"]);
	const exited = new Set<string>();
	let next = 0;
	const runner: Runner = async (_binary, args) => {
		commands.push(args);
		if (args.includes("split")) {
			const id = `pane-${++next}`;
			live.add(id);
			return { code: 0, stdout: JSON.stringify({ block_ids: [id] }), stderr: "" };
		}
		if (args.includes("ls")) return { code: 0, stdout: [...live].join("\n"), stderr: "" };
		if (failure === "probe" && args.includes("process")) throw new Error("Probe unavailable");
		if (failure === "close" && args.includes("close")) return { code: 1, stdout: "", stderr: "Close unavailable" };
		if (args.includes("process")) return {
			code: 0, stdout: JSON.stringify({ last_exit: exited.has(args[8]!) ? { exit_code: 0 } : null }), stderr: "",
		};
		if (args.includes("close") && !live.delete(args[5]!)) return { code: 1, stdout: "", stderr: "Block not found" };
		return { code: 0, stdout: "", stderr: "" };
	};
	return { ...createInspector({ lookup: () => "/bin/rex", runner, clock: createFakeClock().clock }), commands, live, exited };
}

test("inspector opens launch argv unchanged in a right split and focuses on request", async () => {
	const h = harness();
	expect(h.plugin.available(context)).toBe(true);
	const result = await h.plugin.open(context, launch, { focus: true });
	expect(result.isError).not.toBe(true);
	expect(h.commands[0]).toEqual([
		"--autostart=false", "--timeout", "3s", "split", "-s", "parent", "-b", "parent", "--split=right",
		"--ratio", "40", "--focus=false", "--label", "pi-inspector-run", "-c", "/child", "--shell=none",
		"--keep-open", "--json", "--", "/bin/node", "/inspector.js", "argument with spaces", "--flag",
	]);
	expect(h.commands[1]).toEqual(["--autostart=false", "--timeout", "3s", "block", "focus", "pane-1", "-s", "parent"]);
	expect(h.plugin.owns(context)).toBe(true);
});

test("an existing inspector is reused and later indexes stack below it", async () => {
	const h = harness();
	await h.plugin.open(context, launch, {});
	await h.plugin.open(context, launch, {});
	const step = { ...context, target: { ...context.target, index: 0 } };
	await h.plugin.open(step, launch, { focus: false });
	const splits = h.commands.filter((args) => args.includes("split"));
	expect(splits).toHaveLength(2);
	expect(splits[1]).toContain("--split=below");
	expect(splits[1]!.slice(6, 11)).toEqual(["-b", "pane-1", "--split=below", "--ratio", "50"]);
	expect(h.commands.some((args) => args.includes("focus"))).toBe(false);
	expect(h.plugin.owns(step)).toBe(true);
});

test("status observes missing panes and close leaves unowned panes and runs alone", async () => {
	const h = harness();
	await h.plugin.close!(context);
	expect(h.commands).toEqual([]);
	await h.plugin.open(context, launch, {});
	expect((await h.plugin.status!(context)).content).toEqual([{ type: "text", text: "Rex inspector pane-1 is open." }]);
	await h.plugin.close!(context);
	expect(h.plugin.owns(context)).toBe(false);
	expect(h.live).toEqual(new Set(["parent", "foreign"]));
	await h.plugin.open(context, launch, {});
	h.live.delete("pane-2");
	expect((await h.plugin.status!(context)).content).toEqual([{ type: "text", text: "Rex inspector is closed." }]);
	expect(h.plugin.owns(context)).toBe(false);
	expect(h.commands.filter((args) => args.includes("close"))).toEqual([
		["--autostart=false", "--timeout", "3s", "block", "close", "pane-1", "-s", "parent"],
	]);
});

test("concurrent opens share one pane and a missing pane can reopen", async () => {
	const h = harness();
	await Promise.all([h.plugin.open(context, launch, {}), h.plugin.open(context, launch, {})]);
	expect(h.commands.filter((args) => args.includes("split"))).toHaveLength(1);
	h.live.delete("pane-1");
	await h.plugin.open(context, launch, {});
	const splits = h.commands.filter((args) => args.includes("split"));
	expect(splits[1]).toContain("--split=right");
	expect(h.live.has("pane-2")).toBe(true);
});

test("closing a pane already removed by the user releases its ownership", async () => {
	const h = harness();
	await h.plugin.open(context, launch, {});
	h.live.delete("pane-1");
	expect((await h.plugin.close!(context)).isError).not.toBe(true);
	expect(h.plugin.owns(context)).toBe(false);
});

test("opening an exited inspector starts a fresh runner", async () => {
	const h = harness();
	await h.plugin.open(context, launch, {});
	h.exited.add("pane-1");
	await h.plugin.open(context, launch, {});
	expect(h.live).toEqual(new Set(["parent", "foreign", "pane-2"]));
});

test("a failed state probe preserves the existing inspector", async () => {
	const h = harness("probe");
	await h.plugin.open(context, launch, {});
	expect((await h.plugin.open(context, launch, {})).isError).not.toBe(true);
	expect(h.commands.filter((args) => args.includes("split"))).toHaveLength(1);
	expect(h.plugin.owns(context)).toBe(true);
	await h.shutdown();
});

test("an exited pane whose close fails remains owned and reports the error", async () => {
	const h = harness("close");
	await h.plugin.open(context, launch, {});
	h.exited.add("pane-1");
	expect((await h.plugin.open(context, launch, {})).isError).toBe(true);
	expect(h.commands.filter((args) => args.includes("split"))).toHaveLength(1);
	expect(h.plugin.owns(context)).toBe(true);
	await h.shutdown();
});

test("parent shutdown closes every tracked inspector", async () => {
	const h = harness();
	await h.plugin.open(context, launch, {});
	await h.plugin.open({ ...context, target: { ...context.target, index: 1 } }, launch, {});
	await h.shutdown();
	expect(h.live).toEqual(new Set(["parent", "foreign"]));
	expect(h.plugin.owns(context)).toBe(false);
	expect((await h.plugin.open(context, launch, {})).isError).toBe(true);
});

test("shutdown waits for an in-flight split and closes its returned block", async () => {
	let release!: (result: { code: number; stdout: string; stderr: string }) => void;
	let started!: () => void;
	const splitting = new Promise<void>((resolve) => { started = resolve; });
	const closed: string[] = [];
	const h = createInspector({
		lookup: () => "rex", clock: createFakeClock().clock,
		runner: async (_binary, args) => {
			if (args.includes("split")) {
				started();
				return new Promise((resolve) => { release = resolve; });
			}
			if (args.includes("close")) closed.push(args[5]!);
			return { code: 0, stdout: "", stderr: "" };
		},
	});
	const opened = h.plugin.open(context, launch, {});
	await splitting;
	const closing = h.shutdown();
	release({ code: 0, stdout: '{"block_ids":["late-pane"]}', stderr: "" });
	await Promise.all([opened, closing]);
	expect(closed).toEqual(["late-pane"]);
	expect(h.plugin.owns(context)).toBe(false);
});

test("inspector shutdown gives up after its 5 s grace when Rex hangs", async () => {
	let closing = false;
	let stopped = false;
	const time = createFakeClock();
	const h = createInspector({
		lookup: () => "rex", clock: time.clock,
		runner: async (_binary, args) => {
			if (args.includes("split")) return { code: 0, stdout: '{"block_ids":["hung-pane"]}', stderr: "" };
			closing = true;
			return new Promise(() => {});
		},
	});
	await h.plugin.open(context, launch, {});
	const stopping = h.shutdown().then(() => { stopped = true; });
	await time.advance(4_999);
	expect(closing).toBe(true);
	expect(stopped).toBe(false);
	await time.advance(1);
	await stopping;
});
