"use client";

import { useEffect } from "react";
import { attributionFromSearch, readStoredAttributionRecord, storeAttribution } from "@/lib/adAttribution";

// Renders nothing. If the landing URL carries ad tags, remembers them in this browser for 7 days (see
// storeAttribution) so a booking or contact form can save them. A later page with fresh tags replaces them;
// pages without tags leave them.
export function AttributionCapture() {
  useEffect(() => {
    try {
      const tags = attributionFromSearch(window.location.search);
      if (tags) storeAttribution(tags);
      // Remember WHEN this ad click arrived: Meta's fbc value embeds the click time, and a made-up
      // "now" at booking time can stop Meta matching the booking to the click (see MetaPixel.readMetaCookies).
      if (tags?.fbclid) window.sessionStorage.setItem("uinta_fbclid_at", String(Date.now()));
      // A new tab or later visit has the stored tags but no per-tab click time: copy the time they were saved,
      // so the fbc value still carries the real click time (stored tags with an fbclid only, never overwritten).
      else if (!tags && !window.sessionStorage.getItem("uinta_fbclid_at")) {
        const stored = readStoredAttributionRecord();
        if (stored?.tags.fbclid && stored.savedAt) window.sessionStorage.setItem("uinta_fbclid_at", String(stored.savedAt));
      }
    } catch {
      /* storage blocked: attribution is simply skipped */
    }
  }, []);
  return null;
}
