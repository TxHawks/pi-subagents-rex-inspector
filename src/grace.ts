import type { Clock } from "./clock.ts";

/**
 * How long a quit waits for Rex before Pi exits anyway, so `/quit` can't hang on a Rex that
 * doesn't answer. A quit because Rex hung up Pi's pane gets far less: Rex kills Pi about
 * 0.9 s after SIGHUP.
 */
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
