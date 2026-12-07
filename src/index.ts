import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Clock, systemClock } from "./clock.ts";
import { withinGrace } from "./grace.ts";
import { createInspector } from "./inspector/plugin.ts";
import { resolveSettings, SETTINGS_NAMESPACE, settingsWarning } from "./inspector/settings.ts";
import {
	INSPECTOR_REGISTER_EVENT,
	type InspectorRegistration,
	type InspectorRegistrationRequest,
} from "./inspector/types.ts";
import { runCommand, type Runner } from "./rex/client.ts";

export interface ExtensionDeps {
	/** Runs the `rex` CLI. */
	runner: Runner;
	/** This Pi process's environment: settings env vars and `REX_BLOCK`. */
	env: NodeJS.ProcessEnv;
	clock: Clock;
	/** Directory holding each Parent Pi's state file. */
	stateRoot: string;
}

function defaultDeps(): ExtensionDeps {
	return {
		runner: runCommand,
		env: process.env,
		clock: systemClock,
		stateRoot: join(tmpdir(), `pi-subagents-rex-inspector-uid-${process.getuid?.() ?? "unknown"}`),
	};
}

/**
 * Builds the extension. Every queue, timer and cache lives in the instance this
 * creates, so instances sharing one process stay independent.
 */
export function createExtension(deps: ExtensionDeps): (pi: ExtensionAPI) => void {
	return (pi) => {
		const { plugin, closeParentPiInspectors, startCloser, stopCloser } = createInspector({
			runner: deps.runner,
			clock: deps.clock,
			stateRoot: deps.stateRoot,
			settings: () => resolveSettings(deps.env, readNamespace(pi)).settings,
		});
		let registration: InspectorRegistration | undefined;
		pi.on("session_start", (_event, ctx) => {
			registration?.dispose();
			registration = undefined;
			const request: InspectorRegistrationRequest = { version: 1, plugin };
			pi.events.emit(INSPECTOR_REGISTER_EVENT, request);
			if (request.result?.ok) registration = request.result.registration;
			// Only a Pi in a Rex pane whose registration was accepted is a Parent Pi; runner children inherit REX_BLOCK but are never accepted.
			if (registration && deps.env.REX_BLOCK) startCloser(deps.env, deps.env.REX_BLOCK);
			else stopCloser();

			if (!ctx.hasUI || !deps.env.REX_BLOCK) return;
			const { problems } = resolveSettings(deps.env, readNamespace(pi));
			if (problems.length > 0) ctx.ui.notify(settingsWarning(problems), "warning");
		});
		pi.on("session_shutdown", async (event) => {
			stopCloser();
			const parentBlockId = registration && deps.env.REX_BLOCK;
			registration?.dispose();
			registration = undefined;
			if (event.reason === "quit" && parentBlockId) {
				await withinGrace(closeParentPiInspectors(deps.env, parentBlockId), deps.clock);
			}
		});
	};
}

function readNamespace(pi: ExtensionAPI): unknown {
	return (pi.getSettings() as Record<string, unknown>)[SETTINGS_NAMESPACE];
}

export default function piSubagentsRexInspector(pi: ExtensionAPI): void {
	createExtension(defaultDeps())(pi);
}
