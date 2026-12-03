// Google's Route Matrix API (routes.googleapis.com computeRouteMatrix), not
// the legacy Distance Matrix API — Google is actively moving developers off
// the legacy one. GOOGLE_ROUTE_MATRIX_API_KEY is shared with
// uinta-field-app's own copy of this file (same literal key value, one
// Google Cloud budget alert covering both apps' combined spend) — see
// .env.local.example. This file itself is NOT shared/imported across repos,
// same convention as lib/geocode.ts and lib/ics.ts: each repo keeps its own
// copy, tuned to its own latency budget (this one serves a real customer
// waiting synchronously on the booking/reschedule slot picker).

import { after } from "next/server";
import { createAdminClient } from "./supabase/admin";
import { getBusiness } from "./tenant/business";
import { sendRouteMatrixBudgetAlert } from "./email/routeMatrixBudgetAlert";

export type LatLng = { lat: number; lng: number };

// ---- Cost guard ------------------------------------------------------------
// Every paid call goes through getDrivingDurations, which refuses (throwing
// RouteMatrixBudgetError — a separate class, never retried) unless ALL hold:
//   1. ROUTE_MATRIX_PAID_CALLS=1 is set on this deployment. Default OFF, so a
//      deployment nobody switched on (or a local run, whose .env.local may
//      carry production keys) never bills.
//   2. the request is <= 25 elements (rerank.ts prices only the 25 nearest
//      scheduled jobs per lookup), and
//   3. today's total across every business/app stays within
//      ROUTE_MATRIX_DAILY_BUDGET (default 800 — below the 1,000/day Google
//      quota cap), reserved atomically in the shared database
//      (route_matrix_reserve) BEFORE the call. If the counter can't be reached
//      it fails closed.
// rerankCandidatesByDrivingTime already turns ANY Route Matrix failure into
// "use the SQL's own order", so a refusal is invisible to customers. Only the
// number of elements WE REQUESTED is recorded — never anything Google returns
// (Google's terms don't allow storing durations/distances).
export class RouteMatrixBudgetError extends Error {
  constructor(
    message: string,
    public readonly reason: "disabled" | "daily_budget" | "counter_error"
  ) {
    super(message);
    this.name = "RouteMatrixBudgetError";
  }
}

const CALLER = "booking_availability";
const DEFAULT_DAILY_BUDGET = 800;

function dailyBudget(): number {
  const raw = process.env.ROUTE_MATRIX_DAILY_BUDGET;
  if (raw == null || raw.trim() === "") return DEFAULT_DAILY_BUDGET;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_DAILY_BUDGET;
}

function environmentLabel(): string {
  if (process.env.ROUTE_MATRIX_ENV) return process.env.ROUTE_MATRIX_ENV;
  return process.env.NETLIFY ? "production" : "local";
}

async function noteUsage(kind: "fallback" | "alerted"): Promise<void> {
  try {
    const business = await getBusiness();
    await createAdminClient().rpc("route_matrix_note", {
      p_business_slug: business.slug,
      p_caller: CALLER,
      p_environment: environmentLabel(),
      p_kind: kind,
    });
  } catch {
    // bookkeeping only
  }
}

// Work that must not delay the customer's slot picker (the alert email, counter bookkeeping): run it
// after the response on the platform (after() keeps a serverless function alive for it), or just
// run it in the background when there is no request scope (scripts, tests).
function runAfterResponse(task: () => Promise<unknown>): void {
  const safe = async () => {
    try {
      await task();
    } catch (err) {
      console.warn("route matrix: background bookkeeping failed", err instanceof Error ? err.message : err);
    }
  };
  try {
    after(safe);
  } catch {
    void safe();
  }
}

async function reserveElements(elements: number): Promise<void> {
  const budget = dailyBudget();
  let row: { allowed: boolean; first_denial: boolean; used_today: number } | undefined;
  try {
    const business = await getBusiness();
    const { data, error } = await createAdminClient().rpc("route_matrix_reserve", {
      p_business_slug: business.slug,
      p_caller: CALLER,
      p_environment: environmentLabel(),
      p_elements: elements,
      p_daily_budget: budget,
    });
    if (error) throw new Error(error.message);
    row = Array.isArray(data) ? data[0] : data;
  } catch (err) {
    console.warn("route matrix: usage counter unavailable — using the free fallback", err instanceof Error ? err.message : err);
    throw new RouteMatrixBudgetError("Route Matrix usage counter unavailable", "counter_error");
  }
  if (!row) throw new RouteMatrixBudgetError("Route Matrix usage counter returned nothing", "counter_error");
  if (!row.allowed) {
    if (row.first_denial) {
      // First refusal today: tell the owner once, off the request path (the picker has a 2 s budget
      // and must not wait on an email). Best effort.
      runAfterResponse(async () => {
        const sent = await sendRouteMatrixBudgetAlert({ caller: CALLER, requested: elements, usedToday: row!.used_today, budget });
        if (sent) await noteUsage("alerted");
      });
    }
    throw new RouteMatrixBudgetError(`Route Matrix daily budget reached (${row.used_today}/${budget})`, "daily_budget");
  }
  console.log(`route matrix: reserved ${elements} elements caller=${CALLER} usedToday=${row.used_today}/${budget}`);
}

const ROUTE_MATRIX_URL = "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";
const FIELD_MASK = "originIndex,destinationIndex,duration,distanceMeters,status,condition";
const MAX_DESTINATIONS_PER_CALL = 25;

type RouteMatrixElement = {
  originIndex?: number;
  destinationIndex?: number;
  status?: { code?: number; message?: string };
  condition?: string; // "ROUTE_EXISTS" | "ROUTE_NOT_FOUND" | ...
  duration?: string; // e.g. "1234s"
  distanceMeters?: number;
};

function parseDurationSeconds(duration: string | undefined): number | null {
  if (!duration) return null;
  const match = /^(\d+(?:\.\d+)?)s$/.exec(duration);
  return match ? Math.round(Number(match[1])) : null;
}

export class RouteMatrixError extends Error {
  constructor(
    message: string,
    public readonly status: number | null
  ) {
    super(message);
    this.name = "RouteMatrixError";
  }
}

// Transient failures (network blip, 429, 5xx) are worth a retry; a
// config/auth problem (400/401/403) never resolves itself on retry and
// should fail fast — this repo's retry budget is already tiny.
export function isRetryableRouteMatrixError(err: unknown): boolean {
  if (err instanceof RouteMatrixError) {
    if (err.status == null) return true; // network-level failure
    // 429 is deliberately NOT retried: at this app's volume it means the Google
    // quota/cap is exhausted (RESOURCE_EXHAUSTED), which a retry a moment later
    // can't fix — it would only eat the customer-facing time budget.
    return err.status >= 500;
  }
  // Anything else (a thrown validation/programmer error, e.g. the
  // "chunk to 25" guard, or an unrelated bug) is deterministic — retrying
  // it can only ever burn the retry budget for no chance of success.
  return false;
}

// Single origin, up to 25 destinations. Returns a map keyed by destination
// INDEX (matching the order `destinations` was passed in). A single element
// with an error status/no-route condition is simply absent from the result
// rather than failing the whole call. `opts.signal` should always be passed
// here from a caller enforcing its own overall timeout budget.
//
// Budget: one logical lookup is reserved ONCE. A caller that retries passes `reserved: true` on the
// retry attempts (after the first) so a transient 5xx doesn't charge the same elements twice. A
// signal that has already fired is honoured before anything is reserved or billed.
export async function getDrivingDurations(
  origin: LatLng,
  destinations: LatLng[],
  opts?: { signal?: AbortSignal; reserved?: boolean }
): Promise<Map<number, number>> {
  if (destinations.length === 0) return new Map();
  if (process.env.ROUTE_MATRIX_PAID_CALLS !== "1") {
    throw new RouteMatrixBudgetError("Route Matrix paid calls are switched off (ROUTE_MATRIX_PAID_CALLS)", "disabled");
  }
  const apiKey = process.env.GOOGLE_ROUTE_MATRIX_API_KEY;
  if (!apiKey) throw new RouteMatrixError("GOOGLE_ROUTE_MATRIX_API_KEY not configured", null);
  if (destinations.length > MAX_DESTINATIONS_PER_CALL) {
    throw new Error(
      `getDrivingDurations: chunk destinations to ${MAX_DESTINATIONS_PER_CALL} or fewer before calling`
    );
  }
  if (opts?.signal?.aborted) throw new RouteMatrixError("Route Matrix lookup aborted before it started", null);
  if (!opts?.reserved) await reserveElements(destinations.length);
  // The reservation can take a moment; if the caller's deadline passed meanwhile, don't bill Google.
  if (opts?.signal?.aborted) throw new RouteMatrixError("Route Matrix lookup aborted before the request", null);

  const body = {
    origins: [
      { waypoint: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } } },
    ],
    destinations: destinations.map((d) => ({
      waypoint: { location: { latLng: { latitude: d.lat, longitude: d.lng } } },
    })),
    travelMode: "DRIVE",
    routingPreference: "TRAFFIC_UNAWARE",
  };

  let res: Response;
  try {
    res = await fetch(ROUTE_MATRIX_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify(body),
      signal: opts?.signal,
    });
  } catch (err) {
    // The caller's own deadline firing is not a Google failure.
    if (!opts?.signal?.aborted) runAfterResponse(() => noteUsage("fallback"));
    throw new RouteMatrixError(`Route Matrix request failed: ${(err as Error).message}`, null);
  }

  if (!res.ok) {
    runAfterResponse(() => noteUsage("fallback"));
    const text = await res.text().catch(() => "");
    throw new RouteMatrixError(`Route Matrix request failed: ${res.status} ${text}`, res.status);
  }

  const elements = (await res.json()) as RouteMatrixElement[];
  const durations = new Map<number, number>();
  for (const el of elements) {
    if (el.destinationIndex == null) continue;
    if (el.condition && el.condition !== "ROUTE_EXISTS") continue;
    if (el.status?.code) continue;
    const seconds = parseDurationSeconds(el.duration);
    if (seconds != null) durations.set(el.destinationIndex, seconds);
  }
  return durations;
}
