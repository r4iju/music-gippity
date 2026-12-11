"use client";

import {
	type RefObject,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	emptyDraft,
	type FamiliarityMemory,
	type PlaylistDraft,
	recallFamiliarity,
	restoreDraft,
	serializeDraft,
} from "~/lib/playlist-generation";

/** Hydrate once after mount; never persist the server's empty default first. */
export function usePlaylistDraft(
	userId: string,
	pendingKey: string | null,
	draftCacheRef: RefObject<PlaylistDraft | null>,
	familiarityRef: RefObject<FamiliarityMemory>,
) {
	const storageKey = `playlist:${userId}`;
	const initialPendingKeyRef = useRef(pendingKey);
	const [playlist, setState] = useState<PlaylistDraft>(emptyDraft);
	const current = useRef(playlist);
	const [storageWarning, setStorageWarning] = useState(false);
	const [recoveryWarning, setRecoveryWarning] = useState<string | null>(null);
	// External system: hydrate the browser's localStorage draft after mount.
	useEffect(() => {
		try {
			const stored = draftCacheRef.current
				? null
				: localStorage.getItem(storageKey);
			let recovered = true;
			const restored =
				draftCacheRef.current ??
				restoreDraft(stored, (warning) => {
					recovered = false;
					setRecoveryWarning(warning);
				});
			// Generated content is fetched by URL. Only an unacknowledged create keeps its retry key.
			current.current =
				restored.remote &&
				!(
					restored.remote.pending &&
					restored.remote.id === initialPendingKeyRef.current
				)
					? {
							...emptyDraft(),
							brief: restored.brief,
							request: restored.request,
						}
					: restored;
			draftCacheRef.current = current.current;
			setState(current.current);
			// A draft saved by an earlier build may still hold Spotify's details;
			// write it back in the shape that keeps only Spotify ids.
			const rewritten = serializeDraft(current.current);
			if (stored !== null && recovered && rewritten !== stored)
				localStorage.setItem(storageKey, rewritten);
		} catch {
			setStorageWarning(true);
		}
	}, [storageKey, draftCacheRef]);
	const setPlaylist = useCallback(
		(action: SetStateAction<PlaylistDraft>) => {
			const next = recallFamiliarity(
				familiarityRef.current,
				typeof action === "function" ? action(current.current) : action,
			);
			if (next === current.current) return;
			setRecoveryWarning(null);
			current.current = next;
			setState(current.current);
			const cache =
				next.remote && !next.remote.pending
					? { ...emptyDraft(), brief: next.brief, request: next.request }
					: next;
			draftCacheRef.current = cache;
			try {
				localStorage.setItem(storageKey, serializeDraft(cache));
				setStorageWarning(false);
			} catch {
				setStorageWarning(true);
			}
		},
		[storageKey, draftCacheRef, familiarityRef],
	);
	return {
		playlist: {
			...playlist,
			isLoading:
				playlist.generation.status === "running" ||
				playlist.generation.status === "queued",
		},
		setPlaylist,
		current,
		storageWarning,
		recoveryWarning,
	};
}
