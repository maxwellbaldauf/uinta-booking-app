// STAGING-ONLY verification of the booking site's Route Matrix cost guard + fallbacks.
//   cd uinta-booking-app && ../uinta-field-app/node_modules/.bin/tsx scripts/verify-route-matrix-budget.ts --confirm-staging [uinta|camelback]
// Reads STAGING_* from ../uinta-field-app/.env.local and refuses production. Makes NO real
// Google request: fetch is stubbed (synthetic success or a simulated 429 RESOURCE_EXHAUSTED),
// any other Google host throws, and the Google key is a dummy. The budget-alert email goes to
// delivered@resend.dev (Resend's test inbox), not the owner. Writes only usage counters to the
// staging database and deletes them at the end.
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(path.resolve("../uinta-field-app/package.json"));
const dotenv = require_("dotenv") as { config: (o: { path: string; quiet: boolean }) => void };
dotenv.config({ path: path.resolve(".env.local"), quiet: true }); // this app's Resend key etc. (no override of what's set)
dotenv.config({ path: path.resolve("../uinta-field-app/.env.local"), quiet: true });

const slug = process.argv.find((a) => a === "uinta" || a === "camelback") ?? "uinta";
const URL_ = process.env.STAGING_SUPABASE_URL ?? "";
if (!process.argv.includes("--confirm-staging") || !URL_ || URL_.includes("kmiouwsccbcevoahaybk")) {
  console.error("ABORT: pass --confirm-staging and have STAGING_* set (never production).");
  process.exit(2);
}
const KEY = process.env.STAGING_SERVICE_ROLE_KEY ?? "";
process.env.NEXT_PUBLIC_SUPABASE_URL = URL_;
process.env.SUPABASE_SERVICE_ROLE_KEY = KEY;
process.env.GOOGLE_ROUTE_MATRIX_API_KEY = "dummy-key-never-sent";
process.env.ROUTE_MATRIX_ENV = "staging-verify";
process.env.ROUTE_MATRIX_ALERT_TO = "delivered@resend.dev";

type StubMode = "ok" | "quota429";
let stubMode: StubMode = "ok";
const googleRequests: { destinations: number }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
  if (url.includes("routes.googleapis.com")) {
    const body = JSON.parse(String(init?.body ?? "{}")) as { destinations: unknown[] };
    googleRequests.push({ destinations: body.destinations.length });
    if (stubMode === "quota429") {
      return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded (simulated)" } }), { status: 429 });
    }
    // Synthetic placeholder values for the stub only — not Google data, never stored.
    return new Response(
      JSON.stringify(body.destinations.map((_, i) => ({ originIndex: 0, destinationIndex: i, duration: `${60 + i * 10}s`, distanceMeters: 1000, condition: "ROUTE_EXISTS" }))),
      { status: 200 }
    );
  }
  if (/google\.com|googleapis\.com/i.test(url)) throw new Error(`verify script: blocked Google call to ${new URL(url).host}`);
  return realFetch(input, init);
}) as typeof fetch;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const raw = createClient(URL_, KEY, { auth: { persistSession: false } });
  const { data: biz } = await raw.from("businesses").select("id").eq("slug", slug).single();
  process.env.BUSINESS_ID = biz!.id as string;
  console.log(`booking-site guard verification — business=${slug} (staging)`);

  const { rerankCandidatesByDrivingTime } = await import("../lib/clustering/rerank");
  const origin = { lat: 39.7106, lng: -111.838 };
  const near = (i: number) => ({ lat: origin.lat + 0.002 * ((i % 10) + 1), lng: origin.lng + 0.002 * (Math.floor(i / 10) + 1) });
  const nearby = Array.from({ length: 70 }, (_, i) => ({
    jobId: `n${i}`, propertyId: `p${i}`, ...near(i), scheduledDate: i % 2 ? "2027-03-02" : "2027-03-03", arrivalBlock: 2, blocksNeeded: 1,
  }));
  const sqlOrder = [
    { slot_date: "2027-03-09", arrival_block: 3, closest_miles: null, is_fallback: true },
    { slot_date: "2027-03-02", arrival_block: 3, closest_miles: 1, is_fallback: false },
    { slot_date: "2027-03-03", arrival_block: 3, closest_miles: 2, is_fallback: false },
  ];
  const sameOrder = (r: { slot_date: string }[]) => r.map((s) => s.slot_date).join() === sqlOrder.map((s) => s.slot_date).join();

  async function usage() {
    const { data } = await raw.from("route_matrix_usage").select("caller, elements, calls, denied_calls, fallbacks, alert_sent").eq("environment", "staging-verify").eq("business_id", biz!.id as string);
    return (data ?? []) as { caller: string; elements: number; calls: number; denied_calls: number; fallbacks: number; alert_sent: boolean }[];
  }
  async function reset() {
    await raw.from("route_matrix_usage").delete().eq("environment", "staging-verify");
    googleRequests.length = 0;
  }
  await reset();

  console.log("\n== paid calls off (default)");
  delete process.env.ROUTE_MATRIX_PAID_CALLS;
  let r = await rerankCandidatesByDrivingTime(origin, sqlOrder, nearby);
  check("flag off => slots returned in the SQL's own order, Google never called", sameOrder(r) && googleRequests.length === 0);

  process.env.ROUTE_MATRIX_PAID_CALLS = "1";
  process.env.ROUTE_MATRIX_DAILY_BUDGET = "800";

  console.log("\n== normal lookup: nearest-25 limit");
  r = await rerankCandidatesByDrivingTime(origin, sqlOrder, nearby);
  let rows = await usage();
  check("70 scheduled jobs => ONE request of <=25 elements", googleRequests.length === 1 && googleRequests[0].destinations <= 25, `requests=${googleRequests.map((g) => g.destinations)}`);
  check("usage log records exactly those elements", rows.reduce((a, x) => a + x.elements, 0) === googleRequests[0]?.destinations && rows[0]?.caller === "booking_availability", JSON.stringify(rows));
  check("every slot still offered", r.length === 3);

  console.log("\n== simulated Google quota error (HTTP 429)");
  await reset();
  stubMode = "quota429";
  let threw = false;
  const t0 = Date.now();
  try {
    r = await rerankCandidatesByDrivingTime(origin, sqlOrder, nearby);
  } catch {
    threw = true;
  }
  await new Promise((res) => setTimeout(res, 600));
  rows = await usage();
  check("429 => no error to the customer", !threw);
  check("429 => slots returned in the SQL's own order", sameOrder(r));
  check("429 => not retried (one attempt) and fast", googleRequests.length === 1 && Date.now() - t0 < 4000, `attempts=${googleRequests.length} in ${Date.now() - t0}ms`);
  check("429 => recorded as a fallback", rows.reduce((a, x) => a + x.fallbacks, 0) === 1);
  stubMode = "ok";

  console.log("\n== daily budget reached");
  await reset();
  process.env.ROUTE_MATRIX_DAILY_BUDGET = "0";
  threw = false;
  try {
    r = await rerankCandidatesByDrivingTime(origin, sqlOrder, nearby);
  } catch {
    threw = true;
  }
  // The alert email + its bookkeeping run after the response, off the customer's request path.
  await new Promise((res) => setTimeout(res, 8000));
  rows = await usage();
  check("budget hit => no error to the customer", !threw);
  check("budget hit => SQL order, Google never called", sameOrder(r) && googleRequests.length === 0);
  check("budget hit => denial counted, nothing billed", rows.reduce((a, x) => a + x.denied_calls, 0) === 1 && rows.reduce((a, x) => a + x.elements, 0) === 0, JSON.stringify(rows));
  check("budget hit => first-denial alert sent (to Resend's test inbox)", rows.some((x) => x.alert_sent));
  await rerankCandidatesByDrivingTime(origin, sqlOrder, nearby);
  rows = await usage();
  check("second refusal the same day => counted", rows.reduce((a, x) => a + x.denied_calls, 0) === 2);
  const { data: again } = await raw.rpc("route_matrix_reserve", { p_business_slug: slug, p_caller: "booking_availability", p_environment: "staging-verify", p_elements: 25, p_daily_budget: 0 });
  const againRow = Array.isArray(again) ? again[0] : again;
  check("second refusal the same day => database says no second alert", againRow && againRow.allowed === false && againRow.first_denial === false);

  await reset();
  const left = (await usage()).length;
  check("test data cleaned up", left === 0, `usage rows left=${left}`);
  console.log(`\n${failures === 0 ? "ALL PASSED" : `${failures} FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
