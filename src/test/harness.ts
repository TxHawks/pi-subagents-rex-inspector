// Test doubles for the extension entry, the package's one test seam.
// Each test builds its own harness, so tests share nothing and run concurrently.
import { afterAll, beforeAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Clock } from "../clock.ts";
import { createExtension } from "../index.ts";
import {
	INSPECTOR_REGISTER_EVENT,
	type InspectorContext,
	type InspectorLaunch,
	type InspectorPlugin,
	type InspectorRegistrationRequest,
	type InspectorResult,
} from "../inspector/types.ts";
import type { Runner } from "../rex/client.ts";
import { createFakeRex, type FakeRex, PARENT_BLOCK } from "./fake-rex.ts";

export { PARENT_BLOCK } from "./fake-rex.ts";

/** The block labels of run-0001's Run inspector and of its children 0 and 1's Child inspectors, for a context with no steps. */
export const RUN = "run run-0001 · pi-inspector";
export const CHILD_0 = "child · child 0 · pi-inspector";
export const CHILD_1 = "child · child 1 · pi-inspector";

/** The Inspector binding file of a run, or of its child `index`. */
export const bindingOf = (asyncDir: string, index?: number) =>
	join(asyncDir, "inspectors", index === undefined ? "rex.json" : `rex-${index}.json`);

export const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** pi-subagents rewrites the run's `status.json`. It names the context's run unless `status` gives another `runId`. */
export function writeStatus(context: InspectorContext, status: Record<string, unknown>) {
	writeFileSync(join(context.target.asyncDir, "status.json"), JSON.stringify({ runId: context.target.runId, ...status }));
}

/**
 * Call once at the top level of a test file. Returns a function that makes a fresh
 * temp directory per test, all removed after the file's tests finish.
 */
export function useTempRoots(): () => string {
	let parent: string | undefined;
	beforeAll(() => { parent = mkdtempSync(join(tmpdir(), "pi-subagents-rex-inspector-test-")); });
	afterAll(() => { if (parent) rmSync(parent, { recursive: true, force: true }); });
	return () => {
		if (!parent) throw new Error("useTempRoots() must be called at the top level of the test file");
		return mkdtempSync(join(parent, "case-"));
	};
}

/** A clock whose timers fire only when the test advances it. */
export function createFakeClock(start = Date.parse("2026-12-07T12:00:00.000Z")) {
	let now = start;
	let nextId = 0;
	const timers = new Map<number, { at: number; callback: () => void }>();
	const clock: Clock = {
		now: () => now,
		setTimeout(callback, ms) {
			const id = ++nextId;
			timers.set(id, { at: now + ms, callback });
			return id;
		},
		clearTimeout(handle) { timers.delete(handle as number); },
	};
	return {
		clock,
		/** Lets pending work reach its timers, then moves time forward, firing due timers in order and letting their promise chains settle. */
		async advance(ms: number) {
			const end = now + ms;
			await settle();
			while (true) {
				const [id, timer] = [...timers].filter(([, timer]) => timer.at <= end)
					.sort(([a, x], [b, y]) => x.at - y.at || a - b)[0] ?? [];
				if (id === undefined || !timer) break;
				timers.delete(id);
				now = timer.at;
				timer.callback();
				await settle();
			}
			now = end;
			await settle();
		},
	};
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** How the fake pi-subagents answers the registration request. */
export type RegistrationAnswer = "accepted" | "rejected" | "unanswered";

/**
 * A fake `pi`: its event bus answers the inspector registration request the way
 * pi-subagents does, and it fires session events with a minimal `ctx`.
 */
export function createFakePi(options: { answer?: RegistrationAnswer; settings?: Record<string, unknown> } = {}) {
	const answer = options.answer ?? "accepted";
	const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
	const registered = new Map<string, InspectorPlugin>();
	const notices: { message: string; type: string }[] = [];
	const pi = {
		on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
			handlers.set(name, [...handlers.get(name) ?? [], handler]);
		},
		getSettings: () => structuredClone(options.settings ?? {}),
		events: {
			emit(name: string, data: unknown) {
				if (name !== INSPECTOR_REGISTER_EVENT || answer === "unanswered") return;
				const request = data as InspectorRegistrationRequest;
				const { plugin } = request;
				if (answer === "rejected" || registered.has(plugin.name)) {
					request.result = { ok: false, error: new Error(`Inspector "${plugin.name}" is already registered.`) };
					return;
				}
				registered.set(plugin.name, plugin);
				request.result = { ok: true, registration: { dispose() {
					if (registered.get(plugin.name) === plugin) registered.delete(plugin.name);
				} } };
			},
			on: () => () => {},
		},
	};
	const fire = async (name: string, event: unknown, ctx: unknown) => {
		for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
	};
	return {
		pi: pi as unknown as ExtensionAPI,
		notices,
		/** Plugins currently registered with the fake pi-subagents. */
		registeredPlugins: () => [...registered.values()],
		startSession: (session: { hasUI?: boolean; reason?: string } = {}) => fire(
			"session_start",
			{ type: "session_start", reason: session.reason ?? "startup" },
			{ hasUI: session.hasUI ?? true, ui: { notify: (message: string, type = "info") => notices.push({ message, type }) } },
		),
		shutdownSession: (reason: "quit" | "reload" | "new" | "resume" | "fork" = "quit") =>
			fire("session_shutdown", { type: "session_shutdown", reason }, { hasUI: true }),
	};
}

/** The text of a plugin result. */
export const text = (result: InspectorResult) => result.content.map((part) => part.type === "text" ? part.text : "").join("");

/**
 * One Pi process running the extension: a fake `pi`, its env, a fake Rex, a fake clock and
 * a state root in a fresh temp directory. The env's `REX_BIN_DIR` holds a placeholder `rex`
 * so the plugin finds it; the fake Rex answers in its place. Several harnesses sharing one
 * fake Rex act as several Pis. A `runner` replaces the fake Rex, e.g. with a broken Rex.
 * A reload is `shutdownSession("reload")`, then a new harness with `() => old.root` and `old.rex`
 * (and `startAt: old.now()` to carry on in time).
 */
export function createHarness(makeRoot: () => string, options: {
	env?: NodeJS.ProcessEnv;
	settings?: Record<string, unknown>;
	answer?: RegistrationAnswer;
	rex?: FakeRex;
	runner?: Runner;
	/** Where this Pi's fake clock starts, in ms since the epoch. */
	startAt?: number;
} = {}) {
	const root = makeRoot();
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "rex"), "#!/bin/sh\nexit 99\n", { mode: 0o700 });
	const env: NodeJS.ProcessEnv = { REX_BIN_DIR: bin, ...options.env ?? { REX_BLOCK: PARENT_BLOCK } };
	const rex = options.rex ?? createFakeRex();
	const time = createFakeClock(options.startAt);
	const fake = createFakePi({ answer: options.answer, settings: options.settings });
	const parentUuid = (env.REX_BLOCK ?? PARENT_BLOCK).replace(/^block:/, "");
	createExtension({ runner: options.runner ?? rex.runner, env, clock: time.clock, stateRoot: join(root, "state") })(fake.pi);
	return {
		...fake,
		env,
		root,
		rex,
		/** Moves this Pi's fake clock forward. */
		advance: time.advance,
		/** This Pi's fake time, in ms since the epoch. */
		now: () => time.clock.now(),
		/** The Parent Pi's state file for `REX_BLOCK`. */
		stateFile: join(root, "state", `${parentUuid}.json`),
		/** The lock directory serializing changes to that state file across processes. */
		stateLock: join(root, "state", `${parentUuid}.lock`),
		/** The registered `rex` plugin, as pi-subagents would call it. */
		plugin(): InspectorPlugin {
			const plugin = fake.registeredPlugins().find((candidate) => candidate.name === "rex");
			if (!plugin) throw new Error("The rex plugin is not registered");
			return plugin;
		},
		/**
		 * An inspector context for a run under this test's root, as pi-subagents builds it. The run
		 * gets a `status.json` saying it's running, unless it already has one.
		 */
		context(target: { runId?: string; index?: number; steps?: unknown[]; env?: NodeJS.ProcessEnv } = {}): InspectorContext {
			const runId = target.runId ?? "run-0001";
			const asyncDir = join(root, "runs", runId);
			mkdirSync(asyncDir, { recursive: true });
			const statusPath = join(asyncDir, "status.json");
			if (!existsSync(statusPath)) writeFileSync(statusPath, JSON.stringify({ runId, state: "running" }));
			return {
				cwd: root,
				env: target.env ?? env,
				target: { runId, asyncDir, index: target.index, status: {
					state: "running", cwd: join(root, "project"), ...(target.steps ? { steps: target.steps } : {}),
				} },
			};
		},
		/** The inspector runner launch pi-subagents passes to `open`. */
		launch(context: InspectorContext, allowed: { steer?: boolean; stop?: boolean } = {}): InspectorLaunch {
			const { runId, asyncDir, index } = context.target;
			const argv = ["/pi-subagents/inspector-runner.mjs", "--async-dir", asyncDir, "--run-id", runId,
				...(index === undefined ? [] : ["--index", String(index)])];
			return {
				executable: "/usr/local/bin/node", argv, displayCommand: `node ${argv.join(" ")}`,
				allowSteer: allowed.steer ?? true, allowStop: allowed.stop ?? true, sessionRoots: [],
			};
		},
	};
}
