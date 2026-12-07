import type { Clock } from "../clock.ts";

const UNFOCUSED_CLOSE_MS = 30_000;
const FOCUS_POLL_MS = 5_000;

export function scheduleLinger(options: {
	delayMs: number;
	clock: Clock;
	isFocused(): Promise<boolean>;
	close(): void;
}): () => void {
	const { clock } = options;
	let timer: unknown;
	let stopped = false;
	const cancel = () => {
		stopped = true;
		if (timer !== undefined) clock.clearTimeout(timer);
	};
	const close = () => { cancel(); options.close(); };
	if (options.delayMs === 0) {
		close();
		return cancel;
	}
	let postponed = false;
	let unfocusedSince: number | undefined;
	const check = async () => {
		const focused = await options.isFocused().catch(() => false);
		if (stopped) return;
		if (focused) {
			postponed = true;
			unfocusedSince = undefined;
		} else {
			unfocusedSince ??= clock.now();
			if (!postponed || clock.now() - unfocusedSince >= UNFOCUSED_CLOSE_MS) {
				close();
				return;
			}
		}
		timer = clock.setTimeout(() => { void check(); }, FOCUS_POLL_MS);
	};
	timer = clock.setTimeout(() => { void check(); }, options.delayMs);
	return cancel;
}
