// Ad-click tags carried from the landing URL through the booking (utm_* and fbclid). Dependency-free
// (client + server). Values are untrusted: only these five keys are kept, control characters become
// spaces, each value is trimmed and capped. Stored on customers.ad_attribution (migration 043).
export const AD_ATTRIBUTION_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "fbclid"] as const;
export type AdAttribution = Partial<Record<(typeof AD_ATTRIBUTION_KEYS)[number], string>>;
export const AD_ATTRIBUTION_STORAGE_KEY = "uinta_ad_tags";
const MAX_LEN = 200; // fbclid values run ~100 chars
// The database allows 1500 bytes of JSON text (migration 043 check). 200 code points can be 800 bytes, so the
// whole object is trimmed to this budget (a little under, as Postgres adds a space after each ":" and ",").
const MAX_BYTES = 1400;
const byteLength = (o: AdAttribution) => new TextEncoder().encode(JSON.stringify(o)).length;

export function parseAdAttribution(raw: unknown): AdAttribution | null {
  if (!raw || typeof raw !== "object") return null;
  const src = raw as Record<string, unknown>;
  const out: AdAttribution = {};
  for (const k of AD_ATTRIBUTION_KEYS) {
    const v = src[k];
    if (typeof v !== "string") continue;
    const clean = Array.from(v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd").trim()).slice(0, MAX_LEN).join("").trim();
    if (clean) out[k] = clean;
  }
  // Trim the longest value one character at a time until the whole object fits (only multi-byte or
  // escape-heavy input ever gets here; ordinary tags are far below the budget).
  while (byteLength(out) > MAX_BYTES) {
    const keys = (Object.keys(out) as (keyof AdAttribution)[]).filter((k) => out[k]);
    const longest = keys.reduce((a, b) => (Array.from(out[b]!).length > Array.from(out[a]!).length ? b : a));
    const chars = Array.from(out[longest]!);
    chars.pop();
    const shorter = chars.join("").trim();
    if (shorter) out[longest] = shorter;
    else delete out[longest];
    if (Object.keys(out).length === 0) break;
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

// How long an ad click's tags are remembered in the browser. 7 days matches Meta's click-attribution window.
export const AD_ATTRIBUTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// What is kept in the browser: the tags plus when they arrived. A tab opened before this shape existed holds the
// plain tags object in sessionStorage (no savedAt); that is still read, and never expires.
export type StoredAttribution = { tags: AdAttribution; savedAt: number | null };

function parseStored(raw: string | null): StoredAttribution | null {
  if (!raw) return null;
  const v: unknown = JSON.parse(raw);
  if (!v || typeof v !== "object") return null;
  const rec = v as Record<string, unknown>;
  if (rec.tags && typeof rec.tags === "object") {
    const tags = parseAdAttribution(rec.tags);
    const savedAt = typeof rec.savedAt === "number" && Number.isFinite(rec.savedAt) ? rec.savedAt : null;
    return tags && savedAt !== null ? { tags, savedAt } : null;
  }
  const tags = parseAdAttribution(rec);
  return tags ? { tags, savedAt: null } : null;
}

// Browser only. The tags live in localStorage (so a new tab or a later visit still has them) for 7 days, with a
// sessionStorage copy as the fallback when localStorage is blocked. Not a cookie; nothing is sent anywhere until
// a booking or contact form is submitted. Never throws.
export function storeAttribution(tags: AdAttribution): void {
  const record = JSON.stringify({ tags, savedAt: Date.now() });
  try {
    window.localStorage.setItem(AD_ATTRIBUTION_STORAGE_KEY, record);
  } catch {
    // localStorage blocked or full: the sessionStorage copy below still works. Drop any older record so it
    // can't outrank these newer tags on read.
    try {
      window.localStorage.removeItem(AD_ATTRIBUTION_STORAGE_KEY);
    } catch {
      /* nothing more to do */
    }
  }
  try {
    window.sessionStorage.setItem(AD_ATTRIBUTION_STORAGE_KEY, record);
  } catch {
    /* storage blocked: attribution is simply skipped */
  }
}

// The stored tags with their arrival time. Expired or unreadable localStorage records are removed and ignored;
// then the (per-tab) sessionStorage copy is tried, including the old plain-tags shape.
export function readStoredAttributionRecord(): StoredAttribution | null {
  try {
    const raw = window.localStorage.getItem(AD_ATTRIBUTION_STORAGE_KEY);
    if (raw !== null) {
      let rec: StoredAttribution | null = null;
      try {
        rec = parseStored(raw);
      } catch {
        /* not valid JSON: removed below */
      }
      if (rec && rec.savedAt !== null && Date.now() - rec.savedAt <= AD_ATTRIBUTION_TTL_MS) return rec;
      window.localStorage.removeItem(AD_ATTRIBUTION_STORAGE_KEY);
    }
  } catch {
    /* localStorage blocked: fall through to sessionStorage */
  }
  try {
    const raw = window.sessionStorage.getItem(AD_ATTRIBUTION_STORAGE_KEY);
    if (raw !== null) {
      let rec: StoredAttribution | null = null;
      try {
        rec = parseStored(raw);
      } catch {
        /* not valid JSON: removed below */
      }
      if (rec && (rec.savedAt === null || Date.now() - rec.savedAt <= AD_ATTRIBUTION_TTL_MS)) return rec;
      window.sessionStorage.removeItem(AD_ATTRIBUTION_STORAGE_KEY);
    }
  } catch {
    /* storage blocked */
  }
  return null;
}

export function readStoredAttribution(): AdAttribution | null {
  return readStoredAttributionRecord()?.tags ?? null;
}
