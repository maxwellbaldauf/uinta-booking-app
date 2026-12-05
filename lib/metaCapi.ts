// Meta Conversions API (server-to-server). Sends ONE event type, "Lead", when a
// booking has actually been saved. Server-only: reads META_CAPI_ACCESS_TOKEN,
// which must never be exposed to the browser (no NEXT_PUBLIC_ prefix).
//
// Privacy: every identifier in user_data is lowercased/trimmed and SHA-256
// hashed per Meta's rules, except client_ip_address, client_user_agent, fbp and
// fbc, which Meta requires unhashed. No value, machine details, payment or
// agreement data is ever sent.
import { createHash, randomUUID } from "node:crypto";
import { getMetaConfig } from "@/lib/meta";

// Bump if Meta retires this Graph API version (a retired version returns an error, logged below).
const GRAPH_VERSION = "v23.0";
const TIMEOUT_MS = 2000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function hashed(value: string | null | undefined, normalize: (v: string) => string): string | undefined {
  if (!value) return undefined;
  const n = normalize(value);
  return n ? sha256(n) : undefined;
}

const lowerTrim = (v: string) => v.trim().toLowerCase();
// Phone: digits only, with the US country code.
const phoneDigits = (v: string) => {
  const d = v.replace(/\D/g, "");
  return d.length === 10 ? `1${d}` : d;
};
// City: lowercase, letters and digits only (no spaces or punctuation).
const cityNorm = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const nameNorm = (v: string) => v.trim().toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// "Jane Q. Public" -> first "jane", last "public". A single word is a first name only.
export function splitName(fullName: string | null | undefined): { fn?: string; ln?: string } {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  if (parts.length === 1) return { fn: parts[0] };
  return { fn: parts[0], ln: parts[parts.length - 1] };
}

// Only well-formed Meta cookie values are accepted from the client.
export function cleanMetaCookie(v: unknown, kind: "fbp" | "fbc"): string | undefined {
  if (typeof v !== "string" || v.length > 300) return undefined;
  const re = kind === "fbp" ? /^fb\.\d\.\d{10,16}\.\d{4,20}$/ : /^fb\.\d\.\d{10,16}\.[\w-]{4,250}$/;
  return re.test(v) ? v : undefined;
}

export type MetaLeadInput = {
  eventId: string;
  sourceUrl: string; // clean URL built by the server, never the visitor's raw URL
  email: string;
  phone: string;
  fullName: string;
  city: string | null;
  ip: string | null;
  userAgent: string | null;
  fbp?: string;
  fbc?: string;
};

export function newMetaEventId(): string {
  return randomUUID();
}

// Never throws and never blocks longer than TIMEOUT_MS: a Meta outage must not
// break a booking. Returns whether Meta accepted the event.
export async function sendMetaLead(input: MetaLeadInput): Promise<boolean> {
  try {
    const { pixelId } = getMetaConfig();
    const token = process.env.META_CAPI_ACCESS_TOKEN?.trim();
    if (!pixelId || !token) return false;

    const { fn, ln } = splitName(input.fullName);
    const userData: Record<string, unknown> = {
      em: hashed(input.email, lowerTrim),
      ph: hashed(input.phone, phoneDigits),
      fn: hashed(fn, nameNorm),
      ln: hashed(ln, nameNorm),
      ct: hashed(input.city, cityNorm),
      st: sha256("ut"),
      country: sha256("us"),
      client_ip_address: input.ip || undefined,
      client_user_agent: input.userAgent || undefined,
      fbp: input.fbp,
      fbc: input.fbc,
    };
    for (const k of Object.keys(userData)) if (userData[k] === undefined) delete userData[k];

    const testCode = process.env.META_TEST_EVENT_CODE?.trim();
    const body = {
      data: [
        {
          event_name: "Lead",
          event_time: Math.floor(Date.now() / 1000),
          event_id: input.eventId,
          event_source_url: input.sourceUrl,
          action_source: "website",
          user_data: userData,
        },
      ],
      ...(testCode ? { test_event_code: testCode } : {}),
    };

    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pixelId}/events`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // Log Meta's error message only: never the request body (it holds hashed PII) or the token.
      const detail = await res.text().catch(() => "");
      console.error("meta capi: non-OK response", { status: res.status, detail: detail.slice(0, 300) });
      return false;
    }
    return true;
  } catch (err) {
    console.error("meta capi: send failed", err instanceof Error ? err.message : "unknown error");
    return false;
  }
}
