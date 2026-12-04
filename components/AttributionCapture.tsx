"use client";

import { useEffect } from "react";
import { AD_ATTRIBUTION_STORAGE_KEY, attributionFromSearch } from "@/lib/adAttribution";

// Renders nothing. If the landing URL carries ad tags, remembers them for this visit (sessionStorage)
// so the booking can save them. A later page with fresh tags replaces them; pages without tags leave them.
export function AttributionCapture() {
  useEffect(() => {
    try {
      const tags = attributionFromSearch(window.location.search);
      if (tags) window.sessionStorage.setItem(AD_ATTRIBUTION_STORAGE_KEY, JSON.stringify(tags));
    } catch {
      /* storage blocked: attribution is simply skipped */
    }
  }, []);
  return null;
}
