// STAGING ONLY. Run from uinta-booking-app:
//   ../uinta-field-app/node_modules/.bin/tsx scripts/verify-price-notice-sweep.ts --confirm-staging
// Runs the REAL runPriceNoticeSweep() against staging with one test customer whose email is
// max@uintaice.com. Safety: before any real send it dry-runs, and ABORTS unless the test customer is the
// ONLY property that would be emailed. Then: run 1 sends exactly one email; run 2 sends nothing; run 3
// (property stamp wiped, as if the stamp write had failed) still sends nothing new because the delivery
// log already has it. Everything it creates is deleted at the end (CLAUDE.md standing rule).
import { createRequire } from "node:module";
import path from "node:path";
const require_ = createRequire(path.resolve("../uinta-field-app/package.json"));
const dotenv = require_("dotenv") as { config: (o: { path: string; quiet: boolean }) => void };
dotenv.config({ path: path.resolve(".env.local"), quiet: true });
dotenv.config({ path: path.resolve("../uinta-field-app/.env.local"), quiet: true });

const URL_ = process.env.STAGING_SUPABASE_URL ?? "";
if (!process.argv.includes("--confirm-staging") || !URL_ || URL_.includes("kmiouwsccbcevoahaybk")) {
  console.error("ABORT: pass --confirm-staging and have STAGING_* set (never production).");
  process.exit(2);
}
process.env.NEXT_PUBLIC_SUPABASE_URL = URL_;
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.STAGING_SERVICE_ROLE_KEY ?? "";
for (const k of ["FIELD_APP_BASE_URL", "CALENDAR_SYNC_API_SECRET", "KIT_API_KEY"]) delete process.env[k];

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const raw = createClient(URL_, process.env.STAGING_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { data: biz } = await raw.from("businesses").select("id").eq("slug", "uinta").single();
  process.env.BUSINESS_ID = biz!.id as string;

  const { businessDb, businessTz } = await import("../lib/tenant/business");
  const { runPriceNoticeSweep } = await import("../lib/jobs/runPriceNoticeSweep");
  const { todayISODate, addDaysToISODate } = await import("../lib/time/zone");
  const db = businessDb();
  const today = todayISODate(await businessTz());
  const TAG = "ZZ_PRICE_NOTICE_SWEEP";
  let failed = 0;
  const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  " + d : ""}`); if (!ok) failed++; };

  const { data: c } = await db.from("customers").insert({ full_name: `${TAG} Test`, email: "max@uintaice.com", source: "manual" }).select("id").single();
  const { data: p } = await db.from("properties").insert({
    customer_id: c!.id, nickname: TAG, address: "Nephi, UT (TEST)", latitude: 39.7106, longitude: -111.838, geocoded_at: new Date().toISOString(),
    source: "manual", plan_status: "active", custom_price_cents: 20000,
  }).select("id").single();
  const pid = p!.id as string;
  await db.from("jobs").insert({ property_id: pid, status: "charged", scheduled_date: addDaysToISODate(today, -100), arrival_block: 3, blocks_needed: 1, quoted_price_cents: 20000, final_price_cents: 20000, access_token: crypto.randomUUID() });
  await db.from("jobs").insert({ property_id: pid, status: "scheduled", scheduled_date: addDaysToISODate(today, 80), arrival_block: 3, blocks_needed: 1, quoted_price_cents: 20000, access_token: crypto.randomUUID() });

  try {
    process.env.PRICE_NOTICE_ENABLED = "true";
    delete process.env.PRICE_NOTICE_DRY_RUN; // default must be dry-run
    const dry = await runPriceNoticeSweep();
    check("default is DRY RUN, sends nothing", dry.dryRun === true && dry.sent === 0);
    console.log("dry-run would email:", dry.due.map((d) => `${d.customerName} <${(d.recipients ?? [d.email]).join(",")}> ${d.nextVisitMonth} / ${d.followingVisitMonthYear}`));
    const onlyMine = dry.due.length === 1 && dry.due[0].propertyId === pid && dry.deferred.length === 0;
    check("safety: the test customer is the ONLY property that would be emailed", onlyMine);
    if (!onlyMine) throw new Error("ABORT before any real send: other staging customers are due");

    process.env.PRICE_NOTICE_DRY_RUN = "false";
    process.env.MAX_SENDS_PER_RUN = "5";
    const r1 = await runPriceNoticeSweep();
    check("run 1: sent exactly 1", r1.sent === 1 && r1.failed === 0, JSON.stringify({ sent: r1.sent, failed: r1.failed }));
    const prop1 = (await db.from("properties").select("price_notice_sent_at, next_price_cents, custom_price_cents").eq("id", pid).single()).data!;
    check("run 1: sent-at stamped and next_price_cents = 25000 in the same step; current price untouched", !!prop1.price_notice_sent_at && prop1.next_price_cents === 25000 && prop1.custom_price_cents === 20000, JSON.stringify(prop1));
    const del1 = (await db.from("email_deliveries").select("kind, ref_id, recipient, status, provider_id, attempts").eq("ref_id", pid)).data ?? [];
    console.log("email_deliveries rows:", JSON.stringify(del1));
    check("delivery log: one row, kind price_notice, status sent, Resend id kept", del1.length === 1 && del1[0].kind === "price_notice" && del1[0].status === "sent" && !!del1[0].provider_id);

    const r2 = await runPriceNoticeSweep();
    check("run 2: sends nothing", r2.sent === 0 && r2.due.length === 0, JSON.stringify({ sent: r2.sent, due: r2.due.length }));

    await db.from("properties").update({ price_notice_sent_at: null, next_price_cents: null }).eq("id", pid); // as if the stamp had failed
    const r3 = await runPriceNoticeSweep();
    const del3 = (await db.from("email_deliveries").select("status, provider_id, attempts").eq("ref_id", pid)).data ?? [];
    check("run 3 (stamp lost): no second email (same Resend id, one row, attempts unchanged)", del3.length === 1 && del3[0].provider_id === del1[0].provider_id && del3[0].attempts === del1[0].attempts, JSON.stringify(del3));
    console.log("run 3 result:", JSON.stringify({ sent: r3.sent, failed: r3.failed }));
    console.log("RESEND_ID_FOR_DASHBOARD", del1[0].provider_id);
  } finally {
    await db.from("email_deliveries").delete().eq("ref_id", pid);
    await db.from("customers").delete().eq("id", c!.id as string); // cascades to the property and jobs
    const left = (await raw.from("customers").select("id", { count: "exact", head: true }).like("full_name", `${TAG}%`)).count;
    const leftD = (await raw.from("email_deliveries").select("id", { count: "exact", head: true }).eq("ref_id", pid)).count;
    console.log(`cleanup: customers left ${left}, email_deliveries left ${leftD}`);
  }
  console.log(failed ? `${failed} FAILED` : "ALL PASS");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
