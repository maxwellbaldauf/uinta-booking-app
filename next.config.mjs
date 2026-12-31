// Google Ads tag hosts, per Google's CSP guide for the Google tag
// (developers.google.com/tag-platform/security/guides/csp, "Google Ads"
// conversion/remarketing set). CSP can't wildcard a TLD, so the google.<TLD>
// entries are .com only; add the country domain here if reports show one.
const GOOGLE_ADS_SCRIPT =
  "https://www.googletagmanager.com https://www.googleadservices.com https://www.google.com";
const GOOGLE_ADS_CONNECT =
  "https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://pagead2.googlesyndication.com https://www.google.com https://ad.doubleclick.net";
// (img-src already allows any https: source, so these are documentation of what
// the tag uses rather than a restriction; they matter if `https:` is tightened.)
const GOOGLE_ADS_IMG =
  "https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://pagead2.googlesyndication.com https://www.google.com";

// Meta Pixel + Conversions API hosts (Meta's CSP guidance for the Pixel). The
// server-side Conversions API call is not browser traffic, so it needs nothing here.
const META_SCRIPT = "https://connect.facebook.net";
const META_CONNECT = "https://www.facebook.com https://connect.facebook.net";

// CSP allowlist, report-only for now (switches to enforcing once Max verifies
// a deploy preview with DevTools console open). Domain-allowlist only, no
// nonces — a nonce forces every page dynamic, which would take the four
// currently-static marketing pages down with it.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  `script-src 'self' https://js.stripe.com https://maps.googleapis.com https://*.clarity.ms https://challenges.cloudflare.com ${GOOGLE_ADS_SCRIPT} ${META_SCRIPT}`,
  `connect-src 'self' https://api.stripe.com https://maps.googleapis.com https://*.clarity.ms ${GOOGLE_ADS_CONNECT} ${META_CONNECT}`,
  "frame-src https://js.stripe.com https://challenges.cloudflare.com",
  `img-src 'self' data: https: ${GOOGLE_ADS_IMG}`,
  "style-src 'self'",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

import { readFileSync } from "node:fs";

// City pages folded into a section of /service-areas (see
// content/city-redirects.json, also read by lib/cityPages.ts so these slugs
// never publish or appear in the sitemap).
const CITY_REDIRECTS = JSON.parse(
  readFileSync(new URL("./content/city-redirects.json", import.meta.url), "utf8")
);

/** @type {import('next').NextConfig} */
const nextConfig = {
  turbopack: {
    root: process.cwd(),
  },
  // Stop announcing the framework to every visitor.
  poweredByHeader: false,
  // The booking confirmation email reads content/service-agreement-<version>.pdf
  // off disk at send time (lib/email/bookingConfirmation.ts). It isn't imported
  // anywhere, so file-tracing won't pick it up on its own — pull it into the
  // /book server bundle (that route hosts the createBooking server action).
  outputFileTracingIncludes: {
    "/book": ["./content/service-agreement-*.pdf"],
    // The agreement-only page (one-time payment link customers) sends the same email.
    "/api/agreement/accept": ["./content/service-agreement-*.pdf"],
  },
  async redirects() {
    return Object.entries(CITY_REDIRECTS).map(([slug, anchor]) => ({
      source: `/service-areas/${slug}`,
      destination: `/service-areas#${anchor}`,
      permanent: true,
    }));
  },
  // Evaluated at build/deploy time, not per-request, so this doesn't force
  // any of the static marketing pages dynamic. HSTS is left alone — Netlify
  // already sends it as a platform default.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY },
        ],
      },
      // /clean-light alone may frame its optional YouTube video. It has to come
      // after the site-wide rule to override it.
      {
        source: "/clean-light",
        headers: [
          {
            key: "Content-Security-Policy-Report-Only",
            value: CSP_REPORT_ONLY.replace("frame-src ", "frame-src https://www.youtube-nocookie.com "),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
