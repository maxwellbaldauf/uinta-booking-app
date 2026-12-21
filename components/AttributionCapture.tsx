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
      // No fresh tags on this page: the stored tags (possibly saved by another tab or an earlier visit) decide.
      // Copy the time they were saved, so the fbc value pairs the stored click id with its own click time.
      else if (!tags) {
        const stored = readStoredAttributionRecord();
        if (stored?.tags.fbclid && stored.savedAt) window.sessionStorage.setItem("uinta_fbclid_at", String(stored.savedAt));
      }
    } catch {
      /* storage blocked: attribution is simply skipped */
    }
  }, []);
  return null;
}
