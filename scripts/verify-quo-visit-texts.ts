// STAGING ONLY. Run from uinta-booking-app:
//   ../uinta-field-app/node_modules/.bin/tsx scripts/verify-quo-visit-texts.ts --confirm-staging
// Sends the REAL pre-visit reminder texts (7-day, 24-hour, 30-day annual) through the real sendReminder, for fixture customers, and
// fetches the real calendar-invite route. Real Quo, but only to QUO_TEST_ALLOWLIST (Max's own cell); CONTEXT/QUO_LIVE are never set.
// Reminder emails go only to a +zztext plus-address. Data is ZZ_TEXT_-named: clean with ../uinta-field-app/scripts/verify-quo-texts.ts cleanup.
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(path.resolve("../uinta-field-app/package.json"));
const dotenv = require_("dotenv") as { config: (o: { path: string; quiet: boolean }) => void };
dotenv.config({ path: path.resolve("../uinta-field-app/.env.local"), quiet: true });
dotenv.config({ path: path.resolve(".env.local"), quiet: true });

const URL_ = process.env.STAGING_SUPABASE_URL ?? "";
if (!process.argv.includes("--confirm-staging") || !URL_ || URL_.includes("kmiouwsccbcevoahaybk")) {
  console.error("ABORT: pass --confirm-staging and have STAGING_* set (never production).");
  process.exit(2);
}
process.env.NEXT_PUBLIC_SUPABASE_URL = URL_;
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.STAGING_SERVICE_ROLE_KEY ?? "";
for (const k of ["CONTEXT", "QUO_LIVE"]) delete process.env[k];
process.env.APP_BASE_URL = "https://uintaice.com";

const TAG = "ZZ_TEXT_";
const MY = "5136305814";
let fails = 0;
const check = (n: string, ok: boolean, x: unknown = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " - " + JSON.stringify(x)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isoDay = (offset: number) => new Date(Date.now() + offset * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Denver" });

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const raw = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { data: biz } = await raw.from("businesses").select("id").eq("slug", "uinta").single();
  const BIZ = biz!.id as string;
  process.env.BUSINESS_ID = BIZ;
  await raw.from("settings").update({ texts_enabled: true, visit_reminder_texts: true, change_texts: true }).eq("business_id", BIZ);

  const sweep = await import("../lib/jobs/runPrevisitReminderSweep");
  const tiers = { basePriceCents: 25000, commercialPriceCents: 25000 };

  async function fixture(n: string, o: { email: string | null; consent: boolean; days: number; interval?: number }) {
    const { data: c, error: ce } = await raw.from("customers").insert({
      business_id: BIZ, full_name: `${TAG}${n} Tester`, email: o.email, phone: MY, source: "manual", sms_consent: o.consent,
      ...(o.consent ? { sms_consent_at: new Date().toISOString(), sms_consent_source: "owner" } : {}),
    }).select("id").single();
    if (ce || !c) throw new Error("customer " + ce?.message);
    const { data: p, error: pe } = await raw.from("properties").insert({
      business_id: BIZ, customer_id: c.id, address: `${TAG}${n} 1 Test St, Provo UT`, latitude: 40.23, longitude: -111.66, plan_status: "active",
      source: "manual", service_type: "residential", ...(o.interval ? { service_interval_months: o.interval } : {}),
    }).select("id").single();
    if (pe || !p) throw new Error("property " + pe?.message);
    const date = isoDay(o.days);
    const { data: j, error: je } = await raw.from("jobs").insert({
      business_id: BIZ, property_id: p.id, blocks_needed: 1, status: "scheduled", scheduled_date: date, arrival_block: 2, quoted_price_cents: 25000,
      access_token: `zztext${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`, access_token_expires_at: new Date(Date.now() + 20 * 864e5).toISOString(),
    }).select("id, access_token").single();
    if (je || !j) throw new Error("job " + je?.message);
    const { data: row } = await raw.from("jobs").select(sweep.JOB_COLUMNS).eq("id", j.id).single();
    return { customerId: c.id as string, jobId: j.id as string, token: j.access_token as string, row: row as unknown as import("../lib/jobs/runPrevisitReminderSweep").ReminderJobRow };
  }
  const texts = async (customerId: string) => ((await raw.from("text_messages").select("kind,status,reason,provider_id,dedupe_key").eq("customer_id", customerId)).data ?? []);
  const emails = async (jobId: string) => ((await raw.from("email_deliveries").select("kind,status").eq("ref_id", jobId)).data ?? []);
  const cardLinks = new Map();
  const run = (kind: "30day" | "7day" | "24hr", row: import("../lib/jobs/runPrevisitReminderSweep").ReminderJobRow) =>
    sweep.sendReminder({ kind, job: row, appBaseUrl: "https://uintaice.com", tiers, cardLinks });

  // A: text-only customer (no email), 24-hour.
  const A = await fixture("VisitTextOnly", { email: null, consent: true, days: 1 });
  const okA = await run("24hr", A.row);
  const tA = await texts(A.customerId);
  check("24hr text-only: text sent via Quo (no email on file)", tA.length === 1 && tA[0].status === "sent" && !!tA[0].provider_id && tA[0].kind === "visit_reminder", tA);
  check("24hr text-only: sendReminder reports done (no email needed)", okA === true);
  check("24hr text-only: no email attempted", (await emails(A.jobId)).length === 0);
  await run("24hr", A.row);
  check("24hr again: no duplicate text", (await texts(A.customerId)).length === 1);
  await sleep(4000);

  // B: customer WITH email, 7-day: text AND email.
  const B = await fixture("VisitBoth", { email: "maxwellbbaldauf+zztextvisitboth@gmail.com", consent: true, days: 7 });
  const okB = await run("7day", B.row);
  const tB = await texts(B.customerId);
  check("7day with email: text sent", tB.length === 1 && tB[0].status === "sent", tB);
  check("7day with email: reminder email still sent", okB === true && (await emails(B.jobId)).some((e) => e.kind.startsWith("reminder_7day")), await emails(B.jobId));
  await sleep(4000);

  // C: annual (12-month) 30-day heads-up, text-only.
  const C = await fixture("VisitAnnual", { email: null, consent: true, days: 30, interval: 12 });
  await run("30day", C.row);
  const tC = await texts(C.customerId);
  check("30day annual: text sent", tC.length === 1 && tC[0].status === "sent", tC);
  await sleep(2000);

  // D: no consent: no text, email still goes.
  const D = await fixture("VisitNoConsent", { email: "maxwellbbaldauf+zztextvisitnoconsent@gmail.com", consent: false, days: 7 });
  const okD = await run("7day", D.row);
  check("no consent: no text, email still sent", okD === true && (await texts(D.customerId)).every((t) => t.status !== "sent") && (await emails(D.jobId)).some((e) => e.kind.startsWith("reminder_7day")));

  // F: reschedule + cancellation texts (real Quo to my cell), text-only customer.
  const chg = await import("../lib/texts/changeTexts");
  const F = await fixture("ChangeTextOnly", { email: null, consent: true, days: 9 });
  await sleep(3000);
  const r1 = await chg.sendRescheduleText(F.jobId, "rescheduled");
  const r1b = await chg.sendRescheduleText(F.jobId, "rescheduled");
  check("reschedule text sent (customer reschedule), repeat for same slot blocked", r1.status === "sent" && r1b.reason === "already attempted", [r1, r1b]);
  await sleep(3000);
  await raw.from("jobs").update({ arrival_block: 4 }).eq("id", F.jobId);
  const r2 = await chg.sendRescheduleText(F.jobId, "owner_rescheduled");
  check("owner reschedule to a new window texts again", r2.status === "sent", r2);
  await sleep(3000);
  const r3 = await chg.sendRescheduleText(F.jobId, "cluster_matched").catch((e) => e);
  check("cluster move (same slot as before) is not doubled", r3.status === "skipped" && r3.reason === "already attempted", r3);
  const c1 = await chg.sendCancellationText(F.jobId, { planCancelled: false });
  const c1b = await chg.sendCancellationText(F.jobId, { planCancelled: false });
  check("cancellation text sent once", c1.status === "sent" && c1b.reason === "already attempted", [c1, c1b]);
  const tF = await texts(F.customerId);
  check("logged as reschedule x2 + cancellation x1, all via Quo", tF.filter((t) => t.kind === "reschedule" && t.status === "sent").length === 2 && tF.filter((t) => t.kind === "cancellation" && t.status === "sent").length === 1 && tF.every((t) => !!t.provider_id), tF);
  const G = await fixture("ChangeNoConsent", { email: "maxwellbbaldauf+zztextchange@gmail.com", consent: false, days: 9 });
  check("no consent: no reschedule/cancellation text", (await chg.sendRescheduleText(G.jobId, "rescheduled")).status === "skipped" && (await chg.sendCancellationText(G.jobId, { planCancelled: true })).status === "skipped");
  await raw.from("settings").update({ change_texts: false }).eq("business_id", BIZ);
  const H = await fixture("ChangeOff", { email: null, consent: true, days: 9 });
  const off = await chg.sendRescheduleText(H.jobId, "rescheduled");
  await raw.from("settings").update({ change_texts: true }).eq("business_id", BIZ);
  check("change switch off -> no text", off.status === "skipped" && off.reason === "texts are off", off);

  // E: the calendar-invite route the texts link to.
  const route = await import("../app/visit/[token]/calendar.ics/route");
  const res = await route.GET(new Request("https://x/"), { params: Promise.resolve({ token: A.token }) });
  const ics = await res.text();
  check("calendar link: serves a valid invite", res.status === 200 && (res.headers.get("content-type") ?? "").startsWith("text/calendar") && ics.includes("BEGIN:VEVENT") && ics.includes(`UID:job-${A.jobId}@`) && ics.includes("DTSTART:") && ics.includes("LOCATION:"), ics.slice(0, 300));
  const bad = await route.GET(new Request("https://x/"), { params: Promise.resolve({ token: "doesnotexist-doesnotexist" }) });
  check("calendar link: unknown token is a 404", bad.status === 404);
  console.log(`\n${fails ? "FAILED" : "all passed"}`);
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
