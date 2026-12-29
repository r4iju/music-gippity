import type { Metadata } from "next";
import Link from "next/link";
import { PATH_DASHBOARD, PATH_PAGE } from "~/routes/paths";

export const metadata: Metadata = {
	title: "Privacy Policy",
	description: "Privacy Policy | Music Gippity",
};

const ISSUES_URL = "https://github.com/r4iju/music-gippity/issues";
const SPOTIFY_APPS_URL = "https://www.spotify.com/account/apps/";

export default function PrivacyPage() {
	return (
		<article className="text-foreground container mx-auto flex max-w-screen-md flex-col gap-8 px-4 py-10">
			<header className="flex flex-col gap-2">
				<h1 className="text-3xl font-bold">Privacy Policy</h1>
				<p className="text-muted-foreground text-sm">
					Last updated 29 December 2026
				</p>
				<p>
					Music Gippity is a free personal project. This page explains, in plain
					language, what the app does with your data. If anything here is
					unclear, open an issue on{" "}
					<ExternalLink href={ISSUES_URL}>GitHub</ExternalLink>.
				</p>
			</header>

			<Section title="What the app does">
				<p>
					Music Gippity turns a short text brief into a Spotify playlist. An AI
					language model (OpenAI or Google Gemini, whichever you choose)
					proposes artist and song names from your brief alone. The app then
					looks those names up on Spotify and creates the playlist in your
					Spotify account.
				</p>
			</Section>

			<Section title="Spotify data we access, and why">
				<ul className="list-disc space-y-2 pl-6">
					<li>
						<strong>Profile</strong> (Spotify id, display name, email, avatar):
						used to sign you in and show who is logged in.
					</li>
					<li>
						<strong>Playlist permissions</strong>: used to create and modify the
						playlists you generate here.
					</li>
					<li>
						<strong>Top tracks, saved tracks and recently played tracks</strong>
						: read only, once per playlist generation, to mark songs you already
						know in the app&apos;s own interface and to keep a
						discovery-oriented playlist from repeating them. They are kept only
						while that generation runs and deleted when it ends.
					</li>
					<li>
						<strong>Track details</strong> (title, artists, album, cover art):
						read from Spotify each time you view a playlist, and not stored.
					</li>
				</ul>
				<p>
					Your Spotify data, meaning your listening history, your library and
					Spotify catalogue metadata, is never sent to any AI model, never used
					to train or fine-tune a model, and never sold or shared with
					advertisers.
				</p>
			</Section>

			<Section title="What is sent to third parties">
				<ul className="list-disc space-y-2 pl-6">
					<li>
						<strong>AI provider (OpenAI or Google)</strong>: your brief text and
						the settings you chose (for example mood, track count and genres)
						are sent to the provider you selected so it can generate
						suggestions. No Spotify data is included.
					</li>
					<li>
						<strong>Music databases</strong>: to find candidates, genre, scene
						and label terms worked out from your brief are searched on
						MusicBrainz and ListenBrainz, and the MusicBrainz ids of what is
						found are looked up on ListenBrainz to see how popular it is. To
						check the songs the AI proposes, only their artist and song names
						are looked up on MusicBrainz, Deezer and lrclib, and the MusicBrainz
						ids found for them on ListenBrainz, to gather facts such as release
						year and whether a recording is instrumental. Nothing read from
						Spotify is sent to them: no Spotify ids, recording codes (ISRC),
						titles or album names. The app matches their answers to the Spotify
						recording itself.
					</li>
				</ul>
			</Section>

			<Section title="What we store">
				<ul className="list-disc space-y-2 pl-6">
					<li>
						Your Spotify account tokens, so the app can act on your behalf when
						creating playlists.
					</li>
					<li>Your Spotify profile, as listed above.</li>
					<li>
						Your briefs and the settings you chose, and for each playlist the
						AI&apos;s song suggestions, its reasons, facts from the music
						databases, and the Spotify id of each matched track and of the
						playlist you saved to Spotify.
					</li>
					<li>
						Progress data for a playlist generation while it runs, so an
						interrupted generation can be resumed. The Spotify data in it, such
						as the tracks it found and the songs you already know, is deleted
						when the generation ends.
					</li>
					<li>
						Aggregate AI token counts per provider, shown on your account page.
					</li>
				</ul>
				<p>
					We do not store Spotify&apos;s track titles, album names, cover art or
					other catalogue details, and we do not keep copies of your listening
					history or library. Everything above is stored until you disconnect.
				</p>
			</Section>

			<Section title="Disconnect and deletion">
				<p>
					The <strong>Disconnect Spotify and delete my data</strong> button in{" "}
					<Link href={PATH_DASHBOARD.root} className="underline">
						Account settings
					</Link>{" "}
					deletes everything listed above immediately and signs you out. You can
					also revoke the app&apos;s access in your{" "}
					<ExternalLink href={SPOTIFY_APPS_URL}>
						Spotify account settings
					</ExternalLink>
					.
				</p>
				<p>
					Deletion requests sent through{" "}
					<ExternalLink href={ISSUES_URL}>GitHub issues</ExternalLink> are
					honoured within 5 days.
				</p>
			</Section>

			<Section title="Attribution">
				<p>
					Spotify content and metadata are provided by Spotify. Music Gippity is
					not affiliated with, endorsed by or sponsored by Spotify AB.
				</p>
			</Section>

			<footer className="text-muted-foreground text-sm">
				See also the{" "}
				<Link href={PATH_PAGE.terms} className="underline">
					Terms of Use
				</Link>
				.
			</footer>
		</article>
	);
}

function Section({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<section className="flex flex-col gap-3">
			<h2 className="text-xl font-semibold">{title}</h2>
			{children}
		</section>
	);
}

function ExternalLink({
	href,
	children,
}: {
	href: string;
	children: React.ReactNode;
}) {
	return (
		<a
			href={href}
			target="_blank"
			rel="noreferrer noopener"
			className="underline"
		>
			{children}
		</a>
	);
}
