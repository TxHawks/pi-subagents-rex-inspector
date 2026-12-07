import type { Clock } from "./clock.ts";

export const DEFAULT_SHUTDOWN_GRACE_MS = 5_000;

export async function withinGrace(
	work: PromiseLike<unknown>,
	clock: Pick<Clock, "setTimeout" | "clearTimeout">,
	ms = DEFAULT_SHUTDOWN_GRACE_MS,
): Promise<void> {
	let timer: unknown;
	try {
		await Promise.race([
			work,
			new Promise<void>((resolve) => { timer = clock.setTimeout(resolve, ms); }),
		]);
	} finally {
		if (timer !== undefined) clock.clearTimeout(timer);
	}
}
