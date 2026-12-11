import type { SpotifyDetails } from "~/lib/spotify-details";

/**
 * Says when a row shows the curator's words because Spotify's details are
 * missing: the lookup failed, or Spotify no longer returns the recording.
 */
export function SpotifyAvailability({
	details,
}: {
	details: SpotifyDetails | undefined;
}) {
	if (details?.state === "gone")
		return (
			<span
				title="Removed from Spotify or not playable in your country. Replace it to fill the slot."
				className="text-destructive truncate text-xs leading-5"
			>
				Unavailable on Spotify
			</span>
		);
	if (details?.state === "unavailable")
		return (
			<span className="text-muted-foreground truncate text-xs leading-5">
				Spotify details unavailable
			</span>
		);
	return null;
}
