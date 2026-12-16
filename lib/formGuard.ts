// Bot / spam guard for the public forms (/contact; the booking dead-end lead captures).
//
// Bots get a normal-looking success and NOTHING is created (no customer, property, lead or alert); the attempt is
// logged to spam_attempts for review. Real visitors who hit a limit get a visible message with the phone number.
// Everything is server-side. business_id is never an input here: the scoped DB client pins it from BUSINESS_ID.
//
//   guardSubmission(input) -> { action: "proceed" } | { action: "drop", ... } (silent) | { action: "reject", ... } (visible)
//
// IP: Netlify's own client-IP header only (x-nf-client-connection-ip). Netlify's edge sets it from the connection and
// overwrites any client-sent value, so a visitor cannot choose it; x-forwarded-for's first value CAN be client-supplied, so
// it is never used here. No header -> no IP hash -> no rate limit (logged). IPv6 is reduced to its /64 before hashing.
// The IP is stored only as HMAC-SHA256(FORM_GUARD_SECRET, ip). Missing secret: forms keep working, an error is logged on
// every request, and the IP-keyed and timing checks are skipped (the other bot checks still run).
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIPv6, isIPv4 } from "node:net";
import { NAP } from "@/lib/site";
import {
  BOT_SCORE_THRESHOLD,
  FIELD_CAPS,
  FIELD_LABELS,
  firstOverCap,
  isPlausibleEmail,
  scoreJunkFields,
  type GuardFields,
  type JunkReason,
} from "@/lib/formGuardScore";

export type GuardForm = "contact" | "booking_out_of_area" | "booking_no_availability";
export type DropReason = "honeypot_filled" | "too_fast" | JunkReason;

export type GuardInput = {
  form: GuardForm;
  fields: GuardFields;
  headers: Headers;
  honeypot?: string;
  formToken?: string;
  turnstileToken?: string;
};

export type GuardResult =
  | { action: "proceed" }
  | { action: "drop"; reasons: DropReason[]; score: number }
  | { action: "reject"; code: "invalid_field" | "turnstile_failed" | "rate_limited"; message: string };

// Per-hashed-IP, one-hour limits.
export const RATE_LIMITS: Record<GuardForm, number> = {
  contact: 5,
  booking_out_of_area: 8,
  booking_no_availability: 8,
};
export const RATE_WINDOW_SECONDS = 3600;
export const SPAM_LOG_LIMIT = 20; // spam_attempts rows per hashed IP per hour (the log can't be flooded)
export const MIN_FILL_MS = 1500;
export const TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// ---- messages (built from THIS deployment's own site constants only) ------------------------------------------
export const callUs = () => `call us at ${NAP.phoneDisplay}`;
export const rateLimitedMessage = () => `Too many requests from your network. Please try again later, or ${callUs()}.`;
export const turnstileFailedMessage = () => `We couldn't verify that you're a person. Please try again, or ${callUs()}.`;
export const fieldTooLongMessage = (k: keyof GuardFields) =>
  `${FIELD_LABELS[k]} is too long (limit ${FIELD_CAPS[k]} characters).`;
export const invalidEmailMessage = () => "Please enter a valid email address.";

// ---- IP + hashing ---------------------------------------------------------------------------------------------
// Netlify's client IP -> a stable key: IPv4 as-is, IPv4-mapped IPv6 as IPv4, other IPv6 as its /64 prefix.
export function ipKeyFromHeaders(headers: Headers): string | null {
  const raw = headers.get("x-nf-client-connection-ip")?.trim();
  if (!raw) return null;
  if (isIPv4(raw)) return raw;
  if (!isIPv6(raw)) return null;
  const groups = expandIPv6(raw);
  if (!groups) return null;
  // ::ffff:a.b.c.d (IPv4-mapped)
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

function expandIPv6(addr: string): number[] | null {
  let a = addr.split("%")[0];
  const v4 = a.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const p = v4[1].split(".").map(Number);
    if (p.some((n) => n > 255)) return null;
    a = a.slice(0, -v4[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 0) return null;
  const all = halves.length === 1 ? head : [...head, ...Array(fill).fill("0"), ...tail];
  const nums = all.map((g) => parseInt(g, 16));
  return nums.length === 8 && nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? nums : null;
}

export function hashIp(ipKey: string, secret: string): string {
  return createHmac("sha256", secret).update(`ip|${ipKey}`).digest("hex");
}

// ---- signed form-start token ----------------------------------------------------------------------------------
export function issueFormToken(secret: string, now = Date.now()): string {
  const sig = createHmac("sha256", secret).update(`form|${now}`).digest("hex").slice(0, 32);
  return `${now}.${sig}`;
}

// Age of a valid token, or "unknown" for anything missing / forged / malformed / older than 24h / from the future.
// "unknown" NEVER blocks.
export function readFormToken(token: string | undefined, secret: string | null, now = Date.now()): { ageMs: number } | "unknown" {
  if (!secret || !token || token.length > 80) return "unknown";
  const m = /^(\d{10,15})\.([0-9a-f]{32})$/.exec(token);
  if (!m) return "unknown";
  const issued = Number(m[1]);
  const want = createHmac("sha256", secret).update(`form|${issued}`).digest("hex").slice(0, 32);
  if (!timingSafeEqual(Buffer.from(m[2]), Buffer.from(want))) return "unknown";
  const age = now - issued;
  if (age < 0 || age > TOKEN_MAX_AGE_MS) return "unknown";
  return { ageMs: age };
}

// ---- dependencies (injectable for tests) ----------------------------------------------------------------------
export type GuardDeps = {
  secret: string | null;
  now: () => number;
  takeSlot: (form: GuardForm | "spam_log", ipHash: string, limit: number) => Promise<boolean>;
  logSpam: (row: {
    form: GuardForm;
    reasons: string[];
    score: number;
    ipHash: string | null;
    userAgent: string | null;
    fields: Record<string, string>;
  }) => Promise<void>;
  verifyTurnstile: (token: string | undefined) => Promise<"ok" | "failed" | "skipped">;
};

const cap500 = (v: unknown) => (typeof v === "string" ? v.slice(0, 500) : "");

export async function guardSubmission(input: GuardInput, deps: GuardDeps): Promise<GuardResult> {
  const { form, fields } = input;
  const secret = deps.secret;
  if (!secret) console.error("formGuard: FORM_GUARD_SECRET is not set — IP rate limits and the form-timing check are OFF");
  const ipKey = ipKeyFromHeaders(input.headers);
  const ipHash = secret && ipKey ? hashIp(ipKey, secret) : null;
  if (secret && !ipKey) console.warn("formGuard: no x-nf-client-connection-ip header — rate limit skipped for this request");
  const userAgent = input.headers.get("user-agent")?.slice(0, 200) ?? null;

  const log = async (reasons: string[], score: number) => {
    try {
      // The log itself is capped per IP so a bot can't fill the table; over the cap it just isn't recorded.
      if (ipHash && !(await deps.takeSlot("spam_log", ipHash, SPAM_LOG_LIMIT))) return;
      const capped: Record<string, string> = {};
      for (const k of Object.keys(FIELD_CAPS) as (keyof GuardFields)[]) {
        const v = fields[k];
        if (typeof v === "string" && v) capped[k] = cap500(v);
      }
      await deps.logSpam({ form, reasons, score, ipHash, userAgent, fields: capped });
    } catch (err) {
      console.error("formGuard: could not log spam attempt", err);
    }
  };

  if (form === "contact") {
    // 1. Caps and email format: visible, nothing logged (a real person who pastes too much needs to be told).
    const over = firstOverCap(fields);
    if (over) return { action: "reject", code: "invalid_field", message: fieldTooLongMessage(over) };
    const email = (fields.email ?? "").trim();
    if (email && !isPlausibleEmail(email)) return { action: "reject", code: "invalid_field", message: invalidEmailMessage() };

    // 2. Bot patterns: silent.
    const reasons: DropReason[] = [];
    if (typeof input.honeypot === "string" && input.honeypot.trim() !== "") reasons.push("honeypot_filled");
    const tok = readFormToken(input.formToken, secret, deps.now());
    if (tok !== "unknown" && tok.ageMs < MIN_FILL_MS) reasons.push("too_fast");
    const junk = scoreJunkFields(fields);
    if (junk.score >= BOT_SCORE_THRESHOLD) reasons.push(...junk.reasons);
    if (reasons.length > 0) {
      await log(reasons, junk.score);
      return { action: "drop", reasons, score: junk.score };
    }

    // 3. Turnstile: visible on failure.
    if ((await deps.verifyTurnstile(input.turnstileToken)) === "failed") {
      await log(["turnstile_failed"], junk.score);
      return { action: "reject", code: "turnstile_failed", message: turnstileFailedMessage() };
    }
  }

  // 4. Per-IP hourly limit (Supabase, not memory). Skipped (logged above) without a secret or an IP; a DB error
  // never blocks a real visitor.
  if (ipHash) {
    let allowed = true;
    try {
      allowed = await deps.takeSlot(form, ipHash, RATE_LIMITS[form]);
    } catch (err) {
      console.error("formGuard: rate-limit check failed, allowing", err);
    }
    if (!allowed) {
      await log(["rate_limited"], 0);
      return { action: "reject", code: "rate_limited", message: rateLimitedMessage() };
    }
  }
  return { action: "proceed" };
}

// ---- production dependencies ----------------------------------------------------------------------------------
export async function verifyTurnstileToken(token: string | undefined): Promise<"ok" | "failed" | "skipped"> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) {
    console.warn("formGuard: TURNSTILE_SECRET_KEY is not set — Turnstile verification skipped");
    return "skipped";
  }
  // The widget only renders when the SITE key is set; demanding a token without it would lock every visitor out.
  if (!process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim()) {
    console.warn("formGuard: NEXT_PUBLIC_TURNSTILE_SITE_KEY is not set — Turnstile verification skipped");
    return "skipped";
  }
  if (!token) return "failed";
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: token.slice(0, 2048) }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      console.error("formGuard: Turnstile siteverify HTTP", res.status, "— allowing");
      return "skipped";
    }
    const body = (await res.json()) as { success?: boolean };
    return body.success === true ? "ok" : "failed";
  } catch (err) {
    // Cloudflare unreachable is not a failed check: don't lock real customers out of the contact form.
    console.error("formGuard: Turnstile siteverify error — allowing", err);
    return "skipped";
  }
}

export async function productionGuardDeps(): Promise<GuardDeps> {
  const { businessDb } = await import("@/lib/tenant/business");
  const db = businessDb();
  return {
    secret: process.env.FORM_GUARD_SECRET?.trim() || null,
    now: () => Date.now(),
    takeSlot: async (form, ipHash, limit) => {
      const { data, error } = await db.rpc("take_form_slot", {
        p_form: form,
        p_ip_hash: ipHash,
        p_limit: limit,
        p_window_seconds: RATE_WINDOW_SECONDS,
      });
      if (error) throw new Error(`take_form_slot: ${error.message}`);
      return data === true;
    },
    logSpam: async (r) => {
      const { error } = await db.from("spam_attempts").insert({
        form: r.form,
        reasons: r.reasons,
        score: r.score,
        ip_hash: r.ipHash,
        user_agent: r.userAgent,
        fields: r.fields,
      });
      if (error) throw new Error(`spam_attempts insert: ${error.message}`);
    },
    verifyTurnstile: verifyTurnstileToken,
  };
}
