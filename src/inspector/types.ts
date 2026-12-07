import type { InspectorPlugin } from "pi-subagents/inspectors";

export type {
	InspectorContext,
	InspectorLaunch,
	InspectorParams,
	InspectorPlugin,
	InspectorRegistration,
	InspectorRegistrationRequest,
} from "pi-subagents/inspectors";

export type InspectorResult = Awaited<ReturnType<InspectorPlugin["open"]>>;

// pi-subagents' event is not imported at runtime: the package has no runtime dependency on it.
export const INSPECTOR_REGISTER_EVENT = "pi-subagents:inspector-register:v1";
