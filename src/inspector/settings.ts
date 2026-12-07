export const SETTINGS_NAMESPACE = "piSubagentsRexInspector";

export interface InspectorSettings {
	placement: "bottom-pane" | "tab";
	bottomPanePercent: number;
	lingerSeconds: number | "never";
}

type SettingKey = keyof InspectorSettings;

interface SettingRule<K extends SettingKey> {
	envVar: string;
	defaultValue: InspectorSettings[K];
	expected: string;
	accept(value: unknown): value is InspectorSettings[K];
}

const isWholeNumber = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);

const RULES: { [K in SettingKey]: SettingRule<K> } = {
	placement: {
		envVar: "PI_SUBAGENTS_REX_INSPECTOR_PLACEMENT",
		defaultValue: "bottom-pane",
		expected: "\"bottom-pane\" or \"tab\"",
		accept: (value): value is InspectorSettings["placement"] => value === "bottom-pane" || value === "tab",
	},
	bottomPanePercent: {
		envVar: "PI_SUBAGENTS_REX_INSPECTOR_BOTTOM_PANE_PERCENT",
		defaultValue: 40,
		expected: "a whole number from 10 to 90",
		accept: (value): value is number => isWholeNumber(value) && value >= 10 && value <= 90,
	},
	lingerSeconds: {
		envVar: "PI_SUBAGENTS_REX_INSPECTOR_LINGER_SECONDS",
		defaultValue: 60,
		expected: "whole seconds or \"never\"",
		accept: (value): value is InspectorSettings["lingerSeconds"] => value === "never" || (isWholeNumber(value) && value >= 0),
	},
};

// Env values are the JSON value written as text: digits are a number, anything else a string.
const parseEnvValue = (text: string): unknown => /^\d+$/.test(text) ? Number(text) : text;

/**
 * Resolves each setting from its env var, then the `piSubagentsRexInspector` settings
 * namespace, then the default. Invalid values fall through to the next source and are
 * reported in `problems`, as are unknown keys and a namespace that isn't an object.
 */
export function resolveSettings(
	env: NodeJS.ProcessEnv,
	namespace: unknown,
): { settings: InspectorSettings; problems: string[] } {
	const problems: string[] = [];
	let values: Record<string, unknown> = {};
	if (namespace !== undefined) {
		if (typeof namespace === "object" && namespace !== null && !Array.isArray(namespace)) {
			values = namespace as Record<string, unknown>;
		} else {
			problems.push(`${SETTINGS_NAMESPACE}=${JSON.stringify(namespace)} (expected an object)`);
		}
	}
	const resolve = <K extends SettingKey>(key: K): InspectorSettings[K] => {
		const rule = RULES[key];
		const envText = env[rule.envVar]?.trim();
		const envValue = envText ? parseEnvValue(envText) : undefined;
		const setting = values[key];
		let value = rule.defaultValue;
		let source = "by default";
		if (rule.accept(envValue)) [value, source] = [envValue, `from ${rule.envVar}`];
		else if (rule.accept(setting)) [value, source] = [setting, "from settings"];
		const using = `using ${JSON.stringify(value)} ${source}`;
		if (envText && !rule.accept(envValue)) {
			problems.push(`${rule.envVar}=${JSON.stringify(envText)} (expected ${rule.expected}), ${using}`);
		}
		if (setting !== undefined && !rule.accept(setting)) {
			problems.push(`${SETTINGS_NAMESPACE}.${key}=${JSON.stringify(setting)} (expected ${rule.expected}), ${using}`);
		}
		return value;
	};
	const settings: InspectorSettings = {
		placement: resolve("placement"),
		bottomPanePercent: resolve("bottomPanePercent"),
		lingerSeconds: resolve("lingerSeconds"),
	};
	for (const key of Object.keys(values)) {
		if (!Object.hasOwn(RULES, key)) problems.push(`${SETTINGS_NAMESPACE}.${key} is not a known setting`);
	}
	return { settings, problems };
}

export function settingsWarning(problems: string[]): string {
	return `pi-subagents-rex-inspector: ignored invalid settings — ${problems.join("; ")}.`;
}
