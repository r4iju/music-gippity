import type { EvidenceMatch } from "~/lib/evidence";
import {
	baseTitle,
	creditsArtist,
	normalize,
	versionTokens,
} from "~/lib/resolution";

/**
 * The recording a pick resolved to, as Spotify describes it. It is only
 * compared with the sources' answers inside the app, never sent to them.
 */
export interface ResolvedRecording {
	isrc: string | null;
	title: string;
	artists: string[];
	album: string | null;
	durationMs: number | null;
}

/** A source's answer in the terms it can be matched by. */
export interface SourceRecord {
	isrcs: string[];
	title: string;
	artists: string[];
	durationMs: number | null;
	/** The albums or releases it appears on. */
	albums: string[];
}

// Sources round lengths and trim silence differently; an edit or a live
// take of the same title runs further off than this.
const DURATION_TOLERANCE_MS = 5000;

// A remaster is the same performance, and its sources' facts (first
// release, lyrics, tempo) are the original's.
const versionsOf = (title: string) => {
	const tokens = versionTokens(title);
	tokens.delete("remaster");
	return tokens;
};

/** The same title in the same version: "Song (feat. X)" is "Song", "Song - Live" is not. */
const sameVersion = (a: string, b: string) => {
	if (normalize(baseTitle(a)) !== normalize(baseTitle(b))) return false;
	const [ours, theirs] = [versionsOf(a), versionsOf(b)];
	return (
		ours.size === theirs.size &&
		[...ours].every(([token, count]) => theirs.get(token) === count)
	);
};

function matchOf(
	recording: ResolvedRecording,
	record: SourceRecord,
): EvidenceMatch | null {
	const isrc = recording.isrc?.toUpperCase();
	if (
		isrc &&
		record.isrcs.some((candidate) => candidate.toUpperCase() === isrc)
	)
		return "isrc";
	if (
		!recording.artists.some((artist) => creditsArtist(artist, record.artists))
	)
		return null;
	if (!sameVersion(recording.title, record.title)) return null;
	if (
		recording.durationMs &&
		record.durationMs &&
		Math.abs(recording.durationMs - record.durationMs) > DURATION_TOLERANCE_MS
	)
		return null;
	return "metadata";
}

/**
 * The answers that are the recording, best first, at the strongest level
 * any reaches: those sharing its ISRC, else those with its title, version,
 * an artist and a length within tolerance, its album and closest length
 * first. Null when none is.
 */
export function matchRecords<T>(
	recording: ResolvedRecording,
	answers: T[],
	describe: (answer: T) => SourceRecord,
): { level: EvidenceMatch; records: T[] } | null {
	const matched = answers.flatMap((answer) => {
		const record = describe(answer);
		const level = matchOf(recording, record);
		return level ? [{ answer, record, level }] : [];
	});
	const level: EvidenceMatch | null = matched.some((m) => m.level === "isrc")
		? "isrc"
		: matched.length
			? "metadata"
			: null;
	if (!level) return null;
	const album = recording.album && normalize(recording.album);
	const onAlbum = (record: SourceRecord) =>
		Boolean(album) && record.albums.some((name) => normalize(name) === album);
	const distance = (record: SourceRecord) =>
		recording.durationMs && record.durationMs
			? Math.abs(recording.durationMs - record.durationMs)
			: DURATION_TOLERANCE_MS;
	const records = matched
		.filter((m) => m.level === level)
		.sort(
			(a, b) =>
				Number(onAlbum(b.record)) - Number(onAlbum(a.record)) ||
				distance(a.record) - distance(b.record),
		)
		.map((m) => m.answer);
	return { level, records };
}
