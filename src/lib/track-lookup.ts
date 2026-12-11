/** Runs at most `bound` tasks at once; the rest start in order as earlier ones settle. */
export function createLimiter(bound: number) {
	let running = 0;
	const waiting: (() => void)[] = [];
	return async function run<T>(task: () => Promise<T>): Promise<T> {
		if (running < bound) running++;
		else await new Promise<void>((resolve) => waiting.push(resolve));
		try {
			return await task();
		} finally {
			const next = waiting.shift();
			if (next) next();
			else running--;
		}
	};
}

/**
 * Collects the ids asked for in one tick and fetches them in requests of at
 * most `size`, at most `bound` requests at once. An id missing from an answer
 * resolves to null.
 */
export function createBatcher<T>(
	fetchBatch: (ids: string[]) => Promise<Record<string, T | null>>,
	{ size, bound }: { size: number; bound: number },
) {
	const run = createLimiter(bound);
	type Waiter = {
		resolve: (value: T | null) => void;
		reject: (e: unknown) => void;
	};
	let pending = new Map<string, Waiter[]>();
	const flush = () => {
		const batch = pending;
		pending = new Map();
		const ids = [...batch.keys()];
		for (let start = 0; start < ids.length; start += size) {
			const chunk = ids.slice(start, start + size);
			const settle = (each: (waiter: Waiter, id: string) => void) => {
				for (const id of chunk)
					for (const waiter of batch.get(id) ?? []) each(waiter, id);
			};
			run(() => fetchBatch(chunk)).then(
				(answers) =>
					settle((waiter, id) => waiter.resolve(answers[id] ?? null)),
				(error) => settle((waiter) => waiter.reject(error)),
			);
		}
	};
	return (id: string) =>
		new Promise<T | null>((resolve, reject) => {
			if (!pending.size) setTimeout(flush, 0);
			pending.set(id, [...(pending.get(id) ?? []), { resolve, reject }]);
		});
}

/** A lookup Spotify refused for the listener's token, which signing in again fixes. */
export const isLapsed = (error: unknown) =>
	(error as { data?: { code?: string } } | null)?.data?.code === "UNAUTHORIZED";
