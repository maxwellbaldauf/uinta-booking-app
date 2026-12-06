"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import Script from "next/script";
import { getMetaConfig, isMetaHostAllowed } from "@/lib/meta";

// Meta (Facebook/Instagram) Pixel. Mounted by the (marketing) layout and /book
// ONLY, like the other tags. Never add it to the root layout: the token pages
// (/visit, /pay, /invoice, /cluster-consent) and /contact must not load it.
//
// Loads only when NEXT_PUBLIC_META_PIXEL_ID is set AND the page is on this
// business's production hostname (so localhost, Netlify deploy previews and
// staging never pollute real data). The fbq queue stub is installed from an
// effect instead of an inline <script>, so a CSP without inline scripts works.
//
// One browser event is reported besides PageView: Lead (trackMetaLead), after a
// booking is saved. The Conversions API sends the same Lead from the server.

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue?: unknown[];
  loaded?: boolean;
  version?: string;
  push?: unknown;
  disablePushState?: boolean;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

const subscribe = () => () => {};
// Hidden on the server and during hydration; resolves in the browser.
// Not loaded when the URL carries a secret the Pixel would read from the page
// address: Stripe's 3DS return params, or the private influencer link (?i=).
const SECRET_PARAMS = ["setup_intent_client_secret", "setup_intent", "redirect_status", "i"];
const urlAllowed = () => {
  if (!isMetaHostAllowed(window.location.hostname)) return false;
  const params = new URLSearchParams(window.location.search);
  return !SECRET_PARAMS.some((p) => params.has(p));
};

let initialised = false;

function installStub(pixelId: string) {
  if (window.fbq) return;
  const n: Fbq = function (...args: unknown[]) {
    if (n.callMethod) n.callMethod(...args);
    else (n.queue as unknown[]).push(args);
  } as Fbq;
  n.push = n;
  n.loaded = true;
  n.version = "2.0";
  n.queue = [];
  // We send our own PageView on client route changes; stop Meta adding its own on pushState.
  n.disablePushState = true;
  window.fbq = n;
  window._fbq = n;
  // No automatic button-click / form-field scraping (automatic advanced matching).
  window.fbq("set", "autoConfig", false, pixelId);
}

export function MetaPixel() {
  const pathname = usePathname();
  const { pixelId } = getMetaConfig();
  const enabled = useSyncExternalStore(subscribe, () => !!pixelId && urlAllowed(), () => false);

  useEffect(() => {
    if (!enabled || !pixelId) return;
    installStub(pixelId);
    if (!initialised) {
      initialised = true;
      window.fbq!("init", pixelId);
    }
    window.fbq!("track", "PageView");
  }, [enabled, pixelId, pathname]);

  if (!enabled) return null;
  return (
    <Script
      id="meta-pixel"
      src="https://connect.facebook.net/en_US/fbevents.js"
      strategy="afterInteractive"
    />
  );
}

// Browser half of the Lead event. eventId comes from the server (same id as the
// Conversions API call) so Meta counts one Lead. A no-op when the Pixel is not
// loaded; each id fires once, however many times this is called.
const firedLeads = new Set<string>();
export function trackMetaLead(eventId: string) {
  if (firedLeads.has(eventId)) return;
  // Only mark as fired once fbq exists, so a call made before the stub is installed can be retried.
  if (!window.fbq) return;
  firedLeads.add(eventId);
  window.fbq("track", "Lead", {}, { eventID: eventId });
}

function readCookie(name: string): string | undefined {
  try {
    const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return m ? decodeURIComponent(m[1]) : undefined;
  } catch {
    // A malformed cookie value (e.g. a stray "%") must never break a booking.
    return undefined;
  }
}

// _fbp / _fbc for the Conversions API. If the visit came from an ad (fbclid)
// but the _fbc cookie isn't there, build it in Meta's documented format.
export function readMetaCookies(fbclid?: string): { fbp?: string; fbc?: string } {
  const fbp = readCookie("_fbp");
  let fbc = readCookie("_fbc");
  if (!fbc && fbclid) {
    // Use the time the ad click actually arrived (saved by AttributionCapture); fall back to now.
    let at = Date.now();
    try {
      const saved = Number(window.sessionStorage.getItem("uinta_fbclid_at"));
      if (Number.isFinite(saved) && saved > 0 && saved <= at) at = saved;
    } catch {
      /* storage blocked: use now */
    }
    fbc = `fb.1.${at}.${fbclid}`;
  }
  return { fbp, fbc };
}
