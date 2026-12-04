// Ad-click tags carried from the landing URL through the booking (utm_* and fbclid). Dependency-free
// (client + server). Values are untrusted: only these five keys are kept, control characters become
// spaces, each value is trimmed and capped. Stored on customers.ad_attribution (migration 043).
export const AD_ATTRIBUTION_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "fbclid"] as const;
export type AdAttribution = Partial<Record<(typeof AD_ATTRIBUTION_KEYS)[number], string>>;
export const AD_ATTRIBUTION_STORAGE_KEY = "uinta_ad_tags";
const MAX_LEN = 200; // fbclid values run ~100 chars

export function parseAdAttribution(raw: unknown): AdAttribution | null {
  if (!raw || typeof raw !== "object") return null;
  const src = raw as Record<string, unknown>;
  const out: AdAttribution = {};
  for (const k of AD_ATTRIBUTION_KEYS) {
    const v = src[k];
    if (typeof v !== "string") continue;
    const clean = Array.from(v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()).slice(0, MAX_LEN).join("").trim();
    if (clean) out[k] = clean;
  }
  return Object.keys(out).length ? out : null;
}

export function attributionFromSearch(search: string): AdAttribution | null {
  const p = new URLSearchParams(search);
  const o: Record<string, string> = {};
  for (const k of AD_ATTRIBUTION_KEYS) {
    const v = p.get(k);
    if (v) o[k] = v;
  }
  return parseAdAttribution(o);
}

// Browser only. sessionStorage (this tab, this visit): not a cookie, nothing is sent anywhere until booking.
export function readStoredAttribution(): AdAttribution | null {
  try {
    const s = window.sessionStorage.getItem(AD_ATTRIBUTION_STORAGE_KEY);
    return s ? parseAdAttribution(JSON.parse(s)) : null;
  } catch {
    return null;
  }
}
