// STAGING ONLY. Run from uinta-booking-app:
//   ../uinta-field-app/node_modules/.bin/tsx scripts/verify-sona-email-consent.ts --confirm-staging
// Verifies the "phone first (Sona), then book on the website" fix in lib/booking.ts against staging, through the REAL createBookingRecord
// (Stripe TEST cards). It seeds three Sona-style customer rows (source quo_inbound) and books each with a new email and the text box ticked:
//   (a) real first name, no email      -> gets the booking's email AND text consent, name untouched
//   (b) already has an email           -> keeps its email, is not opted in by a phone-only match
//   (c) texted STOP (sms_opted_out_at) -> stays opted out, no consent, no text
// NOTHING REAL IS SENT: fetches to api.quo.com and api.resend.com are stubbed, and only the one test phone is on the Quo allowlist.
// Seeds only rows it creates itself (it aborts if a test phone/email already belongs to a customer) and deletes every row it made.
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(path.resolve("../uinta-field-app/package.json"));
const dotenv = require_("dotenv") as { config: (o: { path: string; quiet: boolean }) => void };
dotenv.config({ path: path.resolve("../uinta-field-app/.env.local"), quiet: true });

const URL_ = process.env.STAGING_SUPABASE_URL ?? "";
if (!process.argv.includes("--confirm-staging") || !URL_ || URL_.includes("kmiouwsccbcevoahaybk")) {
  console.error("ABORT: pass --confirm-staging and have STAGING_* set (never production).");
  process.exit(2);
}
if (!(process.env.STRIPE_SECRET_KEY ?? "").startsWith("sk_test_")) {
  console.error("ABORT: Stripe key is not a test key.");
  process.exit(2);
}
process.env.NEXT_PUBLIC_SUPABASE_URL = URL_;
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.STAGING_SERVICE_ROLE_KEY ?? "";
for (const k of ["FIELD_APP_BASE_URL", "CALENDAR_SYNC_API_SECRET", "KIT_API_KEY", "KIT_API_SECRET", "KIT_FORM_ID", "CONTEXT", "QUO_LIVE"]) delete process.env[k];

const TAG = "ZZ_SONA_";
const MY = "5136305814"; // the owner's test phone: the only number allowed to be texted (and the text is stubbed anyway)
const PH_B = "8015550311";
const PH_C = "8015550312";
const EMAIL_A = "maxwellbbaldauf+booking@gmail.com";
const EMAIL_B_NEW = "maxwellbbaldauf+booking-b@gmail.com";
const EMAIL_B_ORIG = "maxwellbbaldauf+booking-b-orig@gmail.com";
const EMAIL_C = "maxwellbbaldauf+booking-c@gmail.com";
process.env.QUO_TEST_ALLOWLIST = MY;

let fails = 0;
const check = (n: string, ok: boolean, x: unknown = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " - " + JSON.stringify(x)}`);
};

type Cust = { id: string; full_name: string | null; email: string | null; sms_consent: boolean | null; sms_consent_at: string | null; sms_consent_source: string | null; sms_opted_out_at: string | null };
const COLS = "id, full_name, email, sms_consent, sms_consent_at, sms_consent_source, sms_opted_out_at";

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const raw = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { data: biz } = await raw.from("businesses").select("id").eq("slug", "uinta").single();
  process.env.BUSINESS_ID = biz!.id as string;

  const booking = await import("../lib/booking");
  const { agreementVersionFor } = await import("../lib/agreement");
  const { getStripe } = await import("../lib/stripe/client");
  const { businessDb } = await import("../lib/tenant/business");
  const db = businessDb();
  const stripe = getStripe();
  const stripeIds: string[] = [];
  const seeded: string[] = [];
  const realFetch = globalThis.fetch;
  const quoBodies: string[] = [];
  const resendTo: string[] = [];

  // Pre-flight: refuse to run if any test phone/email already belongs to a customer (never book onto, or delete, a real row).
  const clash = await db.from("customers").select("id, full_name, phone, email").or(
    `phone.in.(${MY},${PH_B},${PH_C}),email.in.(${EMAIL_A},${EMAIL_B_NEW},${EMAIL_B_ORIG},${EMAIL_C})`
  );
  if (clash.error) throw new Error("pre-flight failed: " + clash.error.message);
  if ((clash.data ?? []).length) {
    console.error("ABORT: a test phone/email already belongs to a customer; nothing was changed:", JSON.stringify(clash.data));
    process.exit(2);
  }
  const { count: introBefore } = await db.from("text_phone_intros").select("phone", { count: "exact", head: true }).eq("phone", `+1${MY}`);

  async function newCard(email: string) {
    const cust = await stripe.customers.create({ email, name: TAG + "stripe", metadata: { test: TAG } });
    stripeIds.push(cust.id);
    const si = await stripe.setupIntents.create({
      customer: cust.id, payment_method: "pm_card_visa", confirm: true, usage: "off_session",
      automatic_payment_methods: { enabled: true, allow_redirects: "never" },
    });
    return { setupIntentId: si.id, stripeCustomerId: cust.id };
  }
  const agreementOk = { accepted: true, version: agreementVersionFor("card_on_file", "semi_annual", []) };
  const heard = { source: "google_search", detail: null };

  async function seed(row: Record<string, unknown>) {
    const { data, error } = await db.from("customers").insert({ source: "quo_inbound", ...row }).select("id").single();
    if (error || !data) throw new Error("seed failed: " + error?.message);
    seeded.push((data as { id: string }).id);
    return (data as { id: string }).id;
  }
  async function read(id: string) {
    const { data } = await db.from("customers").select(COLS).eq("id", id).single();
    return data as unknown as Cust;
  }
  async function book(tag: string, phone: string, email: string, address: string) {
    const details = { fullName: `${TAG}${tag} Booker`, email, phone, address, iceMakerBrand: "Test", iceMakerModel: "Test" };
    const av = await booking.checkAvailability(details, "residential", { machineCount: 1 });
    if (av.status !== "ok") throw new Error("availability: " + JSON.stringify(av));
    const slot = av.slots[0];
    await booking.createBookingRecord({
      details, serviceType: "residential", machineCount: 1, chosenSlot: { slotDate: slot.slotDate, arrivalBlock: slot.arrivalBlock },
      useExistingCard: false, payment: await newCard(email), agreement: agreementOk, quotesOptIn: false, textOptIn: true, heardAbout: heard,
    });
  }

  // Stub every outbound message provider: no real email or text can leave this script.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.quo.com/")) {
      try { quoBodies.push(JSON.parse(String(init?.body)).content); } catch { /* not a message */ }
      return new Response(JSON.stringify({ data: { id: "ACstubsona" } }), { status: 202 });
    }
    if (url.startsWith("https://api.resend.com/")) {
      try { const b = JSON.parse(String(init?.body)); resendTo.push(...[b.to].flat()); } catch { /* ignore */ }
      return new Response(JSON.stringify({ id: "stub-resend-id" }), { status: 200 });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  try {
    const idA = await seed({ full_name: `${TAG}Jenny`, phone: MY });
    const idB = await seed({ full_name: `${TAG}Bob`, phone: PH_B, email: EMAIL_B_ORIG });
    const idC = await seed({ full_name: `${TAG}Cara`, phone: PH_C, sms_consent: false, sms_opted_out_at: new Date().toISOString() });
    const stopStamp = (await read(idC)).sms_opted_out_at;

    console.log("=== (a) Sona row: real name, no email; booking with a new email, box ticked ===");
    await book("A", MY, EMAIL_A, "100 N 100 E, Lehi, UT 84043");
    const a = await read(idA);
    check("a: email filled from the booking form", a.email === EMAIL_A, a);
    check("a: text consent saved (source booking_form, with timestamp)", a.sms_consent === true && !!a.sms_consent_at && a.sms_consent_source === "booking_form", a);
    check("a: real name was NOT replaced", a.full_name === `${TAG}Jenny`, a.full_name);
    check("a: confirmation email was addressed to the new email", resendTo.includes(EMAIL_A), resendTo);
    check("a: confirmation text went to the (stubbed) provider", quoBodies.length >= 1, quoBodies.length);

    console.log("\n=== (b) row that already has an email; booking with a different email, box ticked ===");
    const quoBefore = quoBodies.length;
    await book("B", PH_B, EMAIL_B_NEW, "200 N 200 E, American Fork, UT 84003");
    const b = await read(idB);
    check("b: original email kept, not overwritten", b.email === EMAIL_B_ORIG, b);
    check("b: phone-only match did not opt the customer in", b.sms_consent !== true && b.sms_consent_at === null, b);
    check("b: no text sent", quoBodies.length === quoBefore, quoBodies.slice(quoBefore));

    console.log("\n=== (c) row that texted STOP; booking with a new email, box ticked ===");
    const quoBeforeC = quoBodies.length;
    await book("C", PH_C, EMAIL_C, "300 S Main St, Pleasant Grove, UT 84062");
    const c = await read(idC);
    check("c: still opted out (sms_opted_out_at unchanged)", c.sms_opted_out_at !== null && c.sms_opted_out_at === stopStamp, { c, stopStamp });
    check("c: no consent recorded", c.sms_consent !== true && c.sms_consent_at === null, c);
    check("c: no text sent", quoBodies.length === quoBeforeC, quoBodies.slice(quoBeforeC));
    console.log(`info  c: email filled from booking form = ${c.email === EMAIL_C} (expected true; consent, not email, is what STOP blocks)`);

    const { data: dup } = await db.from("customers").select("id").in("phone", [MY, PH_B, PH_C]);
    check("no duplicate customers created (3 phones -> 3 rows)", (dup ?? []).length === 3, dup);
  } finally {
    globalThis.fetch = realFetch;
    // Cleanup: every row this script made (customers it seeded, plus their properties/jobs/messages), then Stripe test customers.
    const must = async (p: PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>, what: string) => {
      const r = await p;
      if (r.error) { fails++; console.log(`FAIL  cleanup ${what}: ${r.error.message}`); }
      return r.data ?? [];
    };
    let jobsDeleted = 0, propsDeleted = 0;
    for (const cid of seeded) {
      const props = (await must(db.from("properties").select("id").eq("customer_id", cid), "properties lookup")) as { id: string }[];
      for (const p of props) {
        const jobs = (await must(db.from("jobs").select("id").eq("property_id", p.id), "jobs lookup")) as { id: string }[];
        for (const j of jobs) {
          await must(db.from("email_deliveries").delete().eq("ref_id", j.id).select("id"), "email_deliveries");
          await must(db.from("text_messages").delete().eq("job_id", j.id).select("id"), "text_messages(job)");
          await must(db.from("payments").delete().eq("job_id", j.id).select("id"), "payments");
          await must(db.from("job_notes").delete().eq("job_id", j.id).select("id"), "job_notes");
          await must(db.from("jobs").delete().eq("id", j.id).select("id"), "job");
          jobsDeleted++;
        }
        await must(db.from("properties").delete().eq("id", p.id).select("id"), "property");
        propsDeleted++;
      }
      await must(db.from("text_messages").delete().eq("customer_id", cid).select("id"), "text_messages(customer)");
      await must(db.from("customer_extra_emails").delete().eq("customer_id", cid).select("id"), "extra emails");
      await must(db.from("customers").delete().eq("id", cid).select("id"), "customer");
    }
    if (!introBefore) await must(db.from("text_phone_intros").delete().eq("phone", `+1${MY}`).select("phone"), "text_phone_intros");
    for (const id of stripeIds) await stripe.customers.del(id).catch(() => undefined);
    const left = await db.from("customers").select("id", { count: "exact", head: true }).in("id", seeded.length ? seeded : ["00000000-0000-0000-0000-000000000000"]);
    check("cleanup: no seeded customer left", (left.count ?? 0) === 0, left.count);
    console.log(`cleanup: ${seeded.length} customers, ${propsDeleted} properties, ${jobsDeleted} jobs deleted; ${stripeIds.length} Stripe test customers deleted`);
  }
  console.log(fails ? `\n${fails} FAILED` : "\nall passed");
  process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exit(1); });
