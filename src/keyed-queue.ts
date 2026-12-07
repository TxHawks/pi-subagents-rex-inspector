/** Runs tasks one at a time per key, in the order they were queued. Each instance has its own queues. */
export function createKeyedQueue() {
	const tails = new Map<string, Promise<void>>();
	return {
		run<T>(key: string, task: () => Promise<T>): Promise<T> {
			const result = (tails.get(key) ?? Promise.resolve()).then(task);
			const tail = result.then(() => {}, () => {});
			tails.set(key, tail);
			void tail.then(() => {
				if (tails.get(key) === tail) tails.delete(key);
			});
			return result;
		},
	};
}
