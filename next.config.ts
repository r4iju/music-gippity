import bundleAnalyzer from "@next/bundle-analyzer";
import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

const withBundleAnalyzer = bundleAnalyzer({
	enabled: process.env.ANALYZE === "true",
});

const config: NextConfig = {
	reactStrictMode: true,
	reactCompiler: {
		compilationMode: "all",
		panicThreshold: "critical_errors",
	},
	turbopack: {},
	// No remote image is optimized: Spotify's artwork is shown straight from
	// its CDN, since the optimizer would keep a copy in its server cache.
	images: { remotePatterns: [] },
};
export default withWorkflow(withBundleAnalyzer(config));
