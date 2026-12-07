import { expect, test } from "bun:test";
import { PARENT_BLOCK, createHarness, useTempRoots, type RegistrationAnswer } from "./test/harness.ts";

const tempRoot = useTempRoots();

test("each session registers the rex inspector plugin, replacing the previous session's", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	await h.startSession({ reason: "reload" });
	expect(h.registeredPlugins().map((plugin) => plugin.name)).toEqual(["rex"]);
	await h.shutdownSession("reload");
	expect(h.registeredPlugins()).toEqual([]);
});

test.each<RegistrationAnswer>(["accepted", "rejected", "unanswered"])(
	"registration %s by pi-subagents shows no notice",
	async (answer) => {
		const h = createHarness(tempRoot, { answer });
		await h.startSession();
		await h.shutdownSession();
		expect(h.notices).toEqual([]);
	},
);

test("the plugin is available exactly when REX_BLOCK is set", async () => {
	const h = createHarness(tempRoot);
	await h.startSession();
	const plugin = h.plugin();
	expect(await plugin.available(h.context({ env: { REX_BLOCK: PARENT_BLOCK } }))).toBe(true);
	expect(await plugin.available(h.context({ env: { REX_BLOCK: "", REX_SESSION: "session:1" } }))).toBe(false);
	expect(await plugin.available(h.context({ env: {} }))).toBe(false);
});

test("one warning lists every invalid setting and the value used instead", async () => {
	const h = createHarness(tempRoot, {
		env: { REX_BLOCK: PARENT_BLOCK, PI_SUBAGENTS_REX_INSPECTOR_LINGER_SECONDS: "6o" },
		settings: { piSubagentsRexInspector: { lingerSeconds: 60, lingerSecond: 5, bottomPanePercent: 95 } },
	});
	await h.startSession();
	expect(h.notices).toEqual([{
		type: "warning",
		message: "pi-subagents-rex-inspector: ignored invalid settings — "
			+ "piSubagentsRexInspector.bottomPanePercent=95 (expected a whole number from 10 to 90), using 40 by default; "
			+ "PI_SUBAGENTS_REX_INSPECTOR_LINGER_SECONDS=\"6o\" (expected whole seconds or \"never\"), using 60 from settings; "
			+ "piSubagentsRexInspector.lingerSecond is not a known setting.",
	}]);
});

test.each([
	["a non-interactive Pi", { hasUI: false }, { REX_BLOCK: PARENT_BLOCK }],
	["a Pi outside Rex", { hasUI: true }, {}],
])("%s shows no settings warning", async (_name, session, env) => {
	const h = createHarness(tempRoot, {
		env: { ...env, PI_SUBAGENTS_REX_INSPECTOR_PLACEMENT: "Tab" },
		settings: { piSubagentsRexInspector: "tab" },
	});
	await h.startSession(session);
	expect(h.notices).toEqual([]);
});
