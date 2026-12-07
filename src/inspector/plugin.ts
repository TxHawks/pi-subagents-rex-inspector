import type { Clock } from "../clock.ts";
import { withinGrace } from "../grace.ts";
import { createRexClient, runCommand, type RexClient, type Runner } from "../rex/client.ts";
import { findRex } from "../rex/lookup.ts";
import { createPlacement, type Placement } from "../rex/placement.ts";
import type { InspectorContext, InspectorPlugin, InspectorResult } from "./types.ts";

export interface InspectorDeps {
	clock: Clock;
	runner?: Runner;
	lookup?: (env: NodeJS.ProcessEnv) => string | undefined;
	shutdownGraceMs?: number;
}

function result(text: string, isError = false): InspectorResult {
	return { content: [{ type: "text", text }], details: { mode: "management", results: [] }, isError };
}

interface PaneEntry {
	id: string;
	rex: RexClient;
	placement: Placement;
	closing?: Promise<InspectorResult>;
}

export function createInspector(deps: InspectorDeps) {
	const lookup = deps.lookup ?? findRex;
	const runner = deps.runner ?? runCommand;
	const panes = new Map<string, PaneEntry>();
	const opening = new Map<string, Promise<InspectorResult>>();
	const shutdownSignal = new AbortController();
	const key = (ctx: InspectorContext) => JSON.stringify([ctx.target.runId, ctx.target.index ?? null]);
	let connection: Pick<PaneEntry, "rex" | "placement"> | undefined;
	const connect = (ctx: InspectorContext) => {
		if (connection) return connection;
		const binary = lookup(ctx.env);
		if (!binary || !ctx.env.REX_BLOCK) throw new Error("Rex inspector is unavailable");
		const rex = createRexClient(binary, ctx.env.REX_BLOCK, runner);
		return connection = {
			rex, placement: createPlacement(rex, ctx.env.REX_BLOCK),
		};
	};
	const forget = (target: string, pane: PaneEntry) => {
		pane.placement.forget(pane.id);
		if (panes.get(target) === pane) panes.delete(target);
	};
	const closeEntry = async (target: string): Promise<InspectorResult> => {
		const pane = panes.get(target);
		if (!pane) return result("Rex inspector is closed.");
		if (pane.closing) return pane.closing;
		const { id, rex } = pane;
		const closing = (async () => {
			try {
				const closed = await rex.closePane(id);
				if (closed.code !== 0 && (await rex.listPaneIds()).has(id)) {
					return result(closed.stderr || `Could not close Rex inspector ${id}.`, true);
				}
				forget(target, pane);
				return result(`Closed Rex inspector ${id}. The run continues.`);
			} catch (error) { return result(String(error), true); }
		})();
		pane.closing = closing;
		const closed = await closing;
		if (closed.isError) pane.closing = undefined;
		return closed;
	};
	const reusablePane = async (target: string): Promise<{ pane?: PaneEntry; error?: InspectorResult }> => {
		const pane = panes.get(target);
		if (!pane) return {};
		if (pane.closing) {
			const closed = await pane.closing;
			return closed.isError ? { error: closed } : {};
		}
		if (!(await pane.rex.listPaneIds()).has(pane.id)) {
			forget(target, pane);
			return {};
		}
		const state = await pane.rex.paneProcess(pane.id).catch(() => "unknown");
		if (state !== "exited") return { pane };
		const closed = await closeEntry(target);
		return closed.isError ? { error: closed } : {};
	};
	const plugin: InspectorPlugin = {
		name: "rex",
		available: (ctx) => Boolean(ctx.env.REX_BLOCK),
		owns: (ctx) => panes.has(key(ctx)),
		async open(ctx, launch, params) {
			const existing = opening.get(key(ctx));
			if (existing) return existing;
			const operation = (async () => {
				try {
					shutdownSignal.signal.throwIfAborted();
					const reusable = await reusablePane(key(ctx));
					if (reusable.error) return reusable.error;
					const { rex, placement } = reusable.pane ?? connect(ctx);
					const id = reusable.pane?.id ?? await placement.open({
						label: `pi-inspector-${ctx.target.runId}`, cwd: ctx.target.status.cwd ?? ctx.cwd,
						argv: [launch.executable, ...launch.argv],
					}, ctx.signal ? AbortSignal.any([ctx.signal, shutdownSignal.signal]) : shutdownSignal.signal);
					if (!reusable.pane) panes.set(key(ctx), { id, rex, placement });
					if (params.focus) {
						try {
							await rex.focusPane(id);
						} catch { /* The inspector remains open when focus fails. */ }
					}
					return result(`Opened Rex inspector ${id}.`);
				} catch (error) { return result(String(error), true); }
			})();
			opening.set(key(ctx), operation);
			try { return await operation; } finally { opening.delete(key(ctx)); }
		},
		async status(ctx) {
			const pane = panes.get(key(ctx));
			if (!pane) return result("Rex inspector is closed.");
			try {
				if ((await pane.rex.listPaneIds()).has(pane.id)) return result(`Rex inspector ${pane.id} is open.`);
				forget(key(ctx), pane);
				return result("Rex inspector is closed.");
			} catch (error) { return result(String(error), true); }
		},
		close: (ctx) => closeEntry(key(ctx)),
	};
	let stopping: Promise<void> | undefined;
	return {
		plugin,
		shutdown() {
			if (stopping) return stopping;
			shutdownSignal.abort();
			const cleanup = async () => {
				await Promise.allSettled([...opening.values()]);
				await Promise.allSettled([...panes.keys()].map(closeEntry));
			};
			return stopping = withinGrace(cleanup(), deps.clock, deps.shutdownGraceMs);
		},
	};
}
