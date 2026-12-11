// STAGING ONLY. Run from uinta-booking-app:
//   ../uinta-field-app/node_modules/.bin/tsx scripts/verify-quo-booking-texts.ts --confirm-staging
// Books test visits through the real createBookingRecord (Stripe TEST card; emails go to +zztext plus-addresses only) and checks the
// text consent + booking-confirmation text. Real Quo is used for the refusal case; the success case stubs Quo's fetch so no real text
// is sent. Only QUO_TEST_ALLOWLIST numbers can ever be texted (CONTEXT is never "production" here).
// Leaves its data for ../uinta-field-app/scripts/verify-quo-texts.ts cleanup (ZZ_TEXT_ names) and deletes its Stripe test customers itself.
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
if (!(process.env.STRIPE_SECRET_KEY ?? "").startsWith("sk_test_")) {
  console.error("ABORT: Stripe key is not a test key.");
  process.exit(2);
}
process.env.NEXT_PUBLIC_SUPABASE_URL = URL_;
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.STAGING_SERVICE_ROLE_KEY ?? "";
for (const k of ["FIELD_APP_BASE_URL", "CALENDAR_SYNC_API_SECRET", "KIT_API_KEY", "KIT_API_SECRET", "KIT_FORM_ID", "CONTEXT", "QUO_LIVE"]) delete process.env[k];

const TAG = "ZZ_TEXT_";
const MY = "5136305814";
let fails = 0;
const check = (n: string, ok: boolean, x: unknown = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " - " + JSON.stringify(x)}`);
};

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const raw = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { data: biz } = await raw.from("businesses").select("id").eq("slug", "uinta").single();
  process.env.BUSINESS_ID = biz!.id as string;
  await raw.from("settings").update({ texts_enabled: true, booking_texts: true, invoice_texts: true, reminder_texts: true }).eq("business_id", biz!.id);

  const booking = await import("../lib/booking");
  const { agreementVersionFor } = await import("../lib/agreement");
  const { getStripe } = await import("../lib/stripe/client");
  const stripe = getStripe();
  const stripeIds: string[] = [];
  const realFetch = globalThis.fetch;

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

  async function book(n: string, phone: string, address: string, textOptIn: boolean) {
    const details = { fullName: `${TAG}${n} Tester`, email: `maxwellbbaldauf+zztext${n.toLowerCase()}@gmail.com`, phone, address, iceMakerBrand: "Test", iceMakerModel: "Test" };
    const av = await booking.checkAvailability(details, "residential", { machineCount: 1 });
    if (av.status !== "ok") throw new Error("availability: " + JSON.stringify(av));
    const slot = av.slots[0];
    const res = await booking.createBookingRecord({
      details, serviceType: "residential", machineCount: 1, chosenSlot: { slotDate: slot.slotDate, arrivalBlock: slot.arrivalBlock },
      useExistingCard: false, payment: await newCard(details.email), agreement: agreementOk, quotesOptIn: false, textOptIn, heardAbout: heard,
    });
    const { data: job } = await raw.from("jobs").select("id, property:properties(customer_id)").eq("access_token", res.token).single();
    const customerId = (Array.isArray((job as any).property) ? (job as any).property[0] : (job as any).property).customer_id as string;
    const { data: cust } = await raw.from("customers").select("sms_consent, sms_consent_at, sms_consent_source").eq("id", customerId).single();
    const { data: texts } = await raw.from("text_messages").select("kind, status, reason, provider_id").eq("job_id", (job as any).id);
    const { data: emails } = await raw.from("email_deliveries").select("status").eq("ref_id", (job as any).id).like("kind", "booking_confirmation%");
    return { res, cust: cust as any, texts: (texts ?? []) as any[], emails: (emails ?? []) as any[] };
  }

  // 3. Box UNCHECKED: no consent saved, no text, the email still goes out.
  console.log("\n=== unchecked box (phone 801 555 0142 — not texted either way) ===");
  const u = await book("BookOff", "8015550142", "100 N 100 E, Lehi, UT 84043", false);
  check("3 unchecked: consent stays off, no timestamp", u.cust.sms_consent === false && u.cust.sms_consent_at === null, u.cust);
  check("3 unchecked: no text sent (skipped, 'no consent')", u.texts.length === 1 && u.texts[0].status === "skipped" && u.texts[0].reason === "no consent", u.texts);
  check("3 unchecked: confirmation email still sent", u.emails.some((e) => e.status === "sent"), u.emails);

  // SECURITY: someone books with the BookOff customer's email but a different phone and ticks the box. The match is single-factor
  // (email only), so it must NOT opt that customer in, and no text may be sent.
  console.log("\n=== single-factor match + ticked box (must not opt a stranger in) ===");
  const x = await book("BookOff", "8015550177", "400 W 400 N, Lehi, UT 84043", true);
  check("SEC: single-factor match does not set consent", x.cust.sms_consent === false && x.cust.sms_consent_at === null, x.cust);
  check("SEC: single-factor match sends no text", x.texts.length === 0 || x.texts.every((t) => t.status !== "sent" && t.status !== "pending"), x.texts);

  // 2 (real Quo, pre-approval): box CHECKED -> consent saved with timestamp/source; Quo refuses (carriers not approved); email still sent.
  console.log("\n=== checked box, REAL Quo (allowlisted phone) ===");
  const c = await book("BookOn", MY, "200 N 200 E, American Fork, UT 84003", true);
  check("2 checked: consent saved with timestamp + source booking_form", c.cust.sms_consent === true && !!c.cust.sms_consent_at && c.cust.sms_consent_source === "booking_form", c.cust);
  check("2 checked: text attempted; real Quo says not yet approved by carriers (or sent)", c.texts.length === 1 && (c.texts[0].status === "sent" || c.texts[0].reason === "not yet approved by carriers"), c.texts);
  check("2 checked: confirmation email still sent", c.emails.some((e) => e.status === "sent"), c.emails);

  // 2 (stubbed Quo): same flow with a pretend-approved Quo, to see the exact text.
  console.log("\n=== checked box, STUBBED Quo (other allowlisted number) ===");
  process.env.QUO_TEST_ALLOWLIST = `${MY},8015550199`;
  const bodies: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith("https://api.quo.com/")) return realFetch(input, init);
    bodies.push(JSON.parse(String(init?.body)).content);
    return new Response(JSON.stringify({ data: { id: "ACstubbooking" } }), { status: 202 });
  }) as typeof fetch;
  const s = await book("BookStub", "8015550199", "300 S Main St, Pleasant Grove, UT 84062", true);
  globalThis.fetch = realFetch;
  check("2 stub: booking text sent with a Quo message id", s.texts.length === 1 && s.texts[0].status === "sent" && s.texts[0].provider_id === "ACstubbooking", s.texts);
  console.log("BOOKING TEXT AS SENT:\n" + (bodies[0] ?? "(none)") + "\n");
  check("2 stub: right name, date, arrival window, plain hyphen, ASCII", /^Hey ZZ_TEXT_BookStub! This is Uinta Ice Co\. We just got your booking for [A-Z][a-z]+day, [A-Z][a-z]{2} \d{1,2}, arrival window \d{1,2}:\d{2}( AM| PM)?-\d{1,2}:\d{2} (AM|PM)\./.test(bodies[0] ?? "") && /^[\x20-\x7E]*$/.test(bodies[0] ?? ""), bodies[0]);

  for (const id of stripeIds) await stripe.customers.del(id).catch(() => undefined);
  console.log(`\nstripe test customers deleted: ${stripeIds.length}`);
  console.log(fails ? `\n${fails} FAILED` : "\nall passed");
  process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exit(1); });
