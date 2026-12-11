"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The ids whose elements have come near the screen, so a view asks Spotify
 * only for what the listener can see. `watch(ids)` is the ref for the element
 * that shows them; once seen, an id stays seen.
 */
export function useSeenOnScreen() {
	const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
	const observer = useRef<IntersectionObserver | null>(null);
	useEffect(() => () => observer.current?.disconnect(), []);

	const show = (ids: string[]) =>
		setSeen((before) =>
			ids.every((id) => before.has(id)) ? before : new Set([...before, ...ids]),
		);

	const watch = (ids: string[]) => (element: HTMLElement | null) => {
		if (!element || ids.length === 0) return;
		if (typeof IntersectionObserver === "undefined") {
			show(ids);
			return;
		}
		observer.current ??= new IntersectionObserver(
			(entries) =>
				show(
					entries.flatMap((entry) =>
						entry.isIntersecting
							? ((entry.target as HTMLElement).dataset.seenIds?.split(" ") ??
								[])
							: [],
					),
				),
			// Rows just below the fold are fetched before they scroll in.
			{ rootMargin: "50% 0px" },
		);
		const watching = observer.current;
		element.dataset.seenIds = ids.join(" ");
		watching.observe(element);
		return () => watching.unobserve(element);
	};

	return { seen, watch };
}
