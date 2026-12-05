// Meta (Facebook/Instagram) Pixel + Conversions API config. Client-safe: nothing
// secret lives here (the CAPI access token is read only in lib/metaCapi.ts).
//
// One place for every Meta setting, so a second brand deployment (Camelback)
// supplies its own pixel through its own env vars and no code changes.
//
// The browser env var is read as a literal `process.env.NEXT_PUBLIC_...` so
// Next can inline it into the client bundle.
import { SITE_ORIGIN } from "@/lib/site";

export type MetaConfig = {
  pixelId: string | undefined;
  // Hostnames allowed to report to Meta: this deployment's production host and
  // its www twin. Localhost, Netlify deploy previews and staging never match.
  allowedHosts: string[];
};

export function getMetaConfig(): MetaConfig {
  const raw = process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim();
  const host = new URL(SITE_ORIGIN).hostname.replace(/^www\./, "");
  return {
    pixelId: raw && /^\d{8,20}$/.test(raw) ? raw : undefined,
    allowedHosts: [host, `www.${host}`],
  };
}

// TEST-ONLY escape hatch so the pixel can be exercised on localhost. Honored
// only outside production builds (NODE_ENV !== "production"), so setting it on
// Netlify does nothing.
const DEV_ALLOW_ANY_HOST =
  process.env.NODE_ENV !== "production" &&
  process.env.NEXT_PUBLIC_META_ALLOW_ANY_HOST === "1";

// `host` may include a port (a Host header does); the port is ignored.
export function isMetaHostAllowed(host: string | null | undefined): boolean {
  if (DEV_ALLOW_ANY_HOST) return true;
  if (!host) return false;
  const name = host.trim().toLowerCase().replace(/:\d+$/, "");
  return getMetaConfig().allowedHosts.includes(name);
}
