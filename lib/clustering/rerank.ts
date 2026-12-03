// The TS refinement layer that upgrades get_available_slots' straight-line
// ranking to real driving time, for the LIVE customer-facing booking /
// reschedule slot picker (lib/scheduling.ts's getOfferedSlots, shared by
// both flows). get_available_slots itself (a Postgres function) can't call
// an external REST API, so it stays completely unchanged — this re-sorts
// its output afterward.
//
// Latency-critical: wrapped in a single ~2s AbortController budget covering
// the Route Matrix call(s) together. ANY failure — timeout, exhausted
// retries, missing config — returns the SQL's own order completely
// unchanged, so the customer is never blocked and never sees a degraded or
// erroring picker. No per-chunk haversine fallback here (unlike
// uinta-field-app's own copy of this file, used by paths with no live human
// watching a spinner): simplicity and speed matter more than trying harder
// when a fallback to today's exact behavior is already a perfectly fine
// outcome.
import { withRetry } from "@/lib/retry";
import {
  getDrivingDurations,
  isRetryableRouteMatrixError,
  RouteMatrixBudgetError,
  type LatLng,
} from "@/lib/routeMatrix";
import type { NearbyJob } from "./nearbyJobs";

export type RawSlot = {
  slot_date: string;
  arrival_block: number;
  closest_miles: number | null;
  is_fallback: boolean;
};

const RERANK_TIMEOUT_MS = 2000;
const MAX_PRICED_LOCATIONS = 25;
const RETRY_ATTEMPTS = 2;
const RETRY_BACKOFF_MS = [150];

function haversineMiles(a: LatLng, b: LatLng): number {
  const R = 3958.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

type DayBest = { seconds: number; arrivalBlock: number };

function locationKey(loc: LatLng): string {
  return `${loc.lat.toFixed(5)},${loc.lng.toFixed(5)}`;
}

function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("rerank timed out")));
  });
}

async function computeRerankedOrder(
  target: LatLng,
  sqlCandidates: RawSlot[],
  nearbyJobs: NearbyJob[],
  signal: AbortSignal
): Promise<RawSlot[]> {
  const byLocation = new Map<string, LatLng>();
  const nearestKeyByDay = new Map<string, { key: string; miles: number }>();
  for (const job of nearbyJobs) {
    const key = locationKey(job);
    byLocation.set(key, { lat: job.lat, lng: job.lng });
    const miles = haversineMiles(target, job);
    const best = nearestKeyByDay.get(job.scheduledDate);
    if (!best || miles < best.miles) nearestKeyByDay.set(job.scheduledDate, { key, miles });
  }
  // One lookup prices at most the 25 scheduled-job locations nearest the
  // customer in a straight line (a single <=25-element request), not every
  // scheduled job in the window — the paid element count per lookup is capped
  // no matter how full the calendar gets. Days whose only neighbors are
  // farther than that simply sort after days with a priced neighbor. Every day's own nearest job is
  // priced first (so a dense route day can't crowd the other days out of the ranking), then the
  // remaining slots go to the nearest locations overall.
  const all = Array.from(byLocation.entries())
    .map(([key, loc]) => ({ key, loc, miles: haversineMiles(target, loc) }))
    .sort((a, b) => a.miles - b.miles);
  const perDay = new Set(Array.from(nearestKeyByDay.values()).map((v) => v.key));
  const picked = all.filter((c) => perDay.has(c.key)).slice(0, MAX_PRICED_LOCATIONS);
  const pickedKeys = new Set(picked.map((c) => c.key));
  const nearest = picked.concat(all.filter((c) => !pickedKeys.has(c.key)).slice(0, MAX_PRICED_LOCATIONS - picked.length));
  const locationKeys = nearest.map((c) => c.key);
  const locations = nearest.map((c) => c.loc);

  // MAX_PRICED_LOCATIONS <= 25, so this is always one request. The first attempt reserves the budget;
  // a retry after a 5xx must not reserve (and count) the same elements again.
  const driveSecondsByLocation = new Map<string, number>();
  let attempt = 0;
  const durations = await withRetry(() => getDrivingDurations(target, locations, { signal, reserved: attempt++ > 0 }), {
    attempts: RETRY_ATTEMPTS,
    backoffMs: RETRY_BACKOFF_MS,
    // Once the overall budget has already fired, a "retryable" error is
    // pointless to retry — the result will be discarded either way, and
    // retrying would only burn an extra paid Route Matrix call for it.
    isRetryable: (err) => !signal.aborted && isRetryableRouteMatrixError(err),
  });
  for (let j = 0; j < locations.length; j++) {
    const seconds = durations.get(j);
    if (seconds != null) driveSecondsByLocation.set(locationKeys[j], seconds);
  }

  const bestByDay = new Map<string, DayBest>();
  for (const job of nearbyJobs) {
    const seconds = driveSecondsByLocation.get(locationKey(job));
    if (seconds == null) continue;
    const current = bestByDay.get(job.scheduledDate);
    if (!current || seconds < current.seconds) {
      bestByDay.set(job.scheduledDate, { seconds, arrivalBlock: job.arrivalBlock });
    }
  }

  const withScores = sqlCandidates.map((c) => ({
    candidate: c,
    dayBest: bestByDay.get(c.slot_date) ?? null,
  }));

  withScores.sort((a, b) => {
    if (a.dayBest && b.dayBest) {
      if (a.dayBest.seconds !== b.dayBest.seconds) return a.dayBest.seconds - b.dayBest.seconds;
      const aDist = Math.abs(a.candidate.arrival_block - a.dayBest.arrivalBlock);
      const bDist = Math.abs(b.candidate.arrival_block - b.dayBest.arrivalBlock);
      if (aDist !== bDist) return aDist - bDist;
      return a.candidate.arrival_block - b.candidate.arrival_block;
    }
    if (a.dayBest) return -1;
    if (b.dayBest) return 1;
    return 0; // stable sort preserves the SQL's own order when neither day has a real-drive-time neighbor
  });

  return withScores.map((s) => s.candidate);
}

export async function rerankCandidatesByDrivingTime(
  target: LatLng,
  sqlCandidates: RawSlot[],
  nearbyJobs: NearbyJob[]
): Promise<RawSlot[]> {
  if (sqlCandidates.length === 0 || nearbyJobs.length === 0) return sqlCandidates;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RERANK_TIMEOUT_MS);

  try {
    return await Promise.race([
      computeRerankedOrder(target, sqlCandidates, nearbyJobs, controller.signal),
      rejectOnAbort(controller.signal),
    ]);
  } catch (err) {
    if (err instanceof RouteMatrixBudgetError) {
      console.warn(`rerankCandidatesByDrivingTime: not priced (${err.reason}) — using the SQL's own order`);
    } else {
      console.error("rerankCandidatesByDrivingTime: falling back to the SQL's own order", err);
    }
    return sqlCandidates;
  } finally {
    clearTimeout(timeout);
  }
}
