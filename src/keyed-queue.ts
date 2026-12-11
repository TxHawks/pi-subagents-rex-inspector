/** Runs tasks one at a time per key, in the order they were queued. Each instance has its own queues. */
export function createKeyedQueue() {
	const tails = new Map<string, Promise<void>>();
	const run = <T>(key: string, task: () => Promise<T>): Promise<T> => {
		const result = (tails.get(key) ?? Promise.resolve()).then(task);
		const tail = result.then(() => {}, () => {});
		tails.set(key, tail);
		void tail.then(() => {
			if (tails.get(key) === tail) tails.delete(key);
		});
		return result;
	};
	return {
		run,
		/**
		 * Runs `task` once it's first in every key's queue, holding them all until it settles. It
		 * queues on every key at once, so tasks always meet in the same order and can't deadlock.
		 */
		runAll<T>(keys: string[], task: () => Promise<T>): Promise<T> {
			let release!: () => void;
			const released = new Promise<void>((resolve) => { release = resolve; });
			const held = [...new Set(keys)].map((key) => new Promise<void>((entered) => {
				void run(key, () => {
					entered();
					return released;
				});
			}));
			return Promise.all(held).then(task).finally(release);
		},
	};
}
