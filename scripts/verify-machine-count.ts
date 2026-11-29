// STAGING ONLY. Run from uinta-booking-app:  ../uinta-field-app/node_modules/.bin/tsx scripts/verify-machine-count.ts --confirm-staging
// Books the test visits (real createBookingRecord, Stripe TEST card; emails go to +booking-mm plus-addresses only), writes their
// ids to MACHINE_TEST_IDS (default: $TMP/machine-test-ids.json), and does NOT clean up: run the field app's
// scripts/cleanup-machine-count.ts (CLAUDE.md standing rule) afterwards.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";

import os from "node:os";
const IDS_FILE = process.env.MACHINE_TEST_IDS ?? path.join(os.tmpdir(), "machine-test-ids.json");
const require_ = createRequire(path.resolve("../uinta-field-app/package.json"));
const dotenv = require_("dotenv") as { config: (o: { path: string; quiet: boolean }) => void };
dotenv.config({ path: path.resolve("../uinta-field-app/.env.local"), quiet: true });
dotenv.config({ path: path.resolve(".env.local"), quiet: true }); // keys only (override:false by default)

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
for (const k of ["FIELD_APP_BASE_URL", "CALENDAR_SYNC_API_SECRET", "KIT_API_KEY", "KIT_API_SECRET", "KIT_FORM_ID"]) delete process.env[k];

const TAG = "ZZ_MM_TEST_";
const ids: { customers: string[]; stripeCustomers: string[]; jobs: Record<string, string>; props: Record<string, string> } = {
  customers: [], stripeCustomers: [], jobs: {}, props: {},
};
let fails = 0;
const check = (n: string, ok: boolean, x = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${x ? " - " + x : ""}`);
};

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const raw = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { data: biz } = await raw.from("businesses").select("id").eq("slug", "uinta").single();
  const bid = biz!.id as string;
  process.env.BUSINESS_ID = bid;

  const booking = await import("../lib/booking");
  const { agreementVersionFor } = await import("../lib/agreement");
  const { getStripe } = await import("../lib/stripe/client");
  const stripe = getStripe();

  const mkDetails = (n: number, address: string) => ({
    fullName: `${TAG}${n}`,
    email: `maxwellbbaldauf+booking-mm${n}@gmail.com`,
    phone: `801555010${n}`,
    address,
    iceMakerBrand: "Test",
    iceMakerModel: "Test",
  });
  const A1 = "100 N 100 E, Lehi, UT 84043";
  const A2 = "200 N 200 E, American Fork, UT 84003";
  const A3 = "300 S Main St, Pleasant Grove, UT 84062";
  const A4 = "500 W Center St, Orem, UT 84057";

  async function newCard(email: string) {
    const cust = await stripe.customers.create({ email, name: TAG + "stripe", metadata: { test: TAG } });
    ids.stripeCustomers.push(cust.id);
    const si = await stripe.setupIntents.create({
      customer: cust.id,
      payment_method: "pm_card_visa",
      confirm: true,
      usage: "off_session",
      automatic_payment_methods: { enabled: true, allow_redirects: "never" },
    });
    return { setupIntentId: si.id, stripeCustomerId: cust.id };
  }
  const agreementOk = { accepted: true, version: agreementVersionFor("card_on_file", "semi_annual", []) };
  const heard = { source: "google_search", detail: null };

  async function jobRow(jobToken: string) {
    const { data } = await raw
      .from("jobs")
      .select("id, scheduled_date, arrival_block, blocks_needed, quoted_price_cents, property_id, status, property:properties(machine_count, custom_price_cents, customer_id)")
      .eq("access_token", jobToken)
      .single();
    return data as any;
  }
  const overlaps = async (date: string) => {
    const { data } = await raw.from("jobs").select("id, arrival_block, blocks_needed").eq("scheduled_date", date).eq("business_id", bid).neq("status", "cancelled");
    const rows = (data ?? []) as { id: string; arrival_block: number; blocks_needed: number }[];
    let n = 0;
    for (let i = 0; i < rows.length; i++)
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i], b = rows[j];
        if (a.arrival_block <= b.arrival_block + b.blocks_needed - 1 && b.arrival_block <= a.arrival_block + a.blocks_needed - 1) n++;
      }
    return { n, rows };
  };

  // ---------- 1 machine ----------
  console.log("\n=== 1 machine (new customer 1) ===");
  const d1 = mkDetails(1, A1);
  const av1 = await booking.checkAvailability(d1, "residential", { machineCount: 1 });
  check("availability ok", av1.status === "ok");
  if (av1.status !== "ok") throw new Error("availability failed: " + JSON.stringify(av1));
  check("1 machine: priceCents 20000, machineCount 1", av1.priceCents === 20000 && av1.machineCount === 1, `price=${av1.priceCents}`);
  const slot1 = av1.slots[0];
  const pay1 = await newCard(d1.email);
  const b1 = await booking.createBookingRecord({
    details: d1, serviceType: "residential", machineCount: 1, chosenSlot: { slotDate: slot1.slotDate, arrivalBlock: slot1.arrivalBlock },
    useExistingCard: false, payment: pay1, agreement: agreementOk, quotesOptIn: false, heardAbout: heard,
  });
  const j1 = await jobRow(b1.token);
  ids.jobs["1"] = j1.id; ids.props["1"] = j1.property_id; ids.customers.push(j1.property.customer_id);
  console.log("  job:", JSON.stringify({ date: j1.scheduled_date, block: j1.arrival_block, blocks_needed: j1.blocks_needed, quoted: j1.quoted_price_cents, machines: j1.property.machine_count, window: b1.blockLabel }));
  check("1 machine: 1 block, $200 quoted, property.machine_count=1", j1.blocks_needed === 1 && j1.quoted_price_cents === 20000 && j1.property.machine_count === 1);

  // ---------- 2 machines ----------
  console.log("\n=== 2 machines (new customer 2) ===");
  const d2 = mkDetails(2, A2);
  const av2 = await booking.checkAvailability(d2, "residential", { machineCount: 2 });
  if (av2.status !== "ok") throw new Error("availability failed: " + JSON.stringify(av2));
  check("2 machines: priceCents 40000, machineCount 2", av2.priceCents === 40000 && av2.machineCount === 2, `price=${av2.priceCents}`);
  console.log("  offered window labels (first 3):", av2.slots.slice(0, 3).map((s) => `${s.slotDate} ${s.blockLabel}`).join(" | "));
  const slot2 = av2.slots[0];
  const pay2 = await newCard(d2.email);
  const b2 = await booking.createBookingRecord({
    details: d2, serviceType: "residential", machineCount: 2, chosenSlot: { slotDate: slot2.slotDate, arrivalBlock: slot2.arrivalBlock },
    useExistingCard: false, payment: pay2, agreement: agreementOk, quotesOptIn: false, heardAbout: heard,
  });
  const j2 = await jobRow(b2.token);
  ids.jobs["2"] = j2.id; ids.props["2"] = j2.property_id; ids.customers.push(j2.property.customer_id);
  console.log("  job:", JSON.stringify({ date: j2.scheduled_date, block: j2.arrival_block, blocks_needed: j2.blocks_needed, quoted: j2.quoted_price_cents, machines: j2.property.machine_count, window: b2.blockLabel }));
  check("2 machines: 2 blocks, $400 quoted, property.machine_count=2", j2.blocks_needed === 2 && j2.quoted_price_cents === 40000 && j2.property.machine_count === 2);
  const ov = await overlaps(j2.scheduled_date);
  check("2-machine booking: no overlapping jobs on that day", ov.n === 0, `${ov.rows.length} jobs that day, overlaps=${ov.n}`);

  // the slot just booked is no longer offered
  const av2b = await booking.checkAvailability(d2, "residential", { machineCount: 2 });
  check("booked slot no longer offered", av2b.status === "ok" && !av2b.slots.some((s) => s.slotDate === slot2.slotDate && Math.abs(s.arrivalBlock - slot2.arrivalBlock) < 2));

  // ---------- 3+ machines ----------
  console.log("\n=== 3+ machines (customer 3) ===");
  const d3 = mkDetails(3, A3);
  const av3 = await booking.checkAvailability(d3, "residential", { machineCount: 3 });
  check("3 machines: availability = multi_machine (no slots)", av3.status === "multi_machine", av3.status);
  let threw = false;
  try {
    await booking.createBookingRecord({
      details: d3, serviceType: "residential", machineCount: 3, chosenSlot: { slotDate: slot1.slotDate, arrivalBlock: slot1.arrivalBlock },
      useExistingCard: false, payment: pay1, agreement: agreementOk, quotesOptIn: false, heardAbout: heard,
    });
  } catch (e) {
    threw = e instanceof booking.MultiMachineError;
    console.log("  server message:", (e as Error).message);
  }
  check("3 machines: direct booking call rejected (MultiMachineError)", threw);
  const { data: c3 } = await raw.from("customers").select("id").eq("email", d3.email);
  const { data: l3 } = await raw.from("leads").select("id").eq("email", d3.email);
  check("3 machines: nothing booked or saved (no customer, no lead)", (c3 ?? []).length === 0 && (l3 ?? []).length === 0);

  // ---------- returning customer keeps stored count/price ----------
  console.log("\n=== returning customer 2 re-books same address, claims 1 machine ===");
  const avR = await booking.checkAvailability(d2, "residential", { machineCount: 1 });
  if (avR.status !== "ok") throw new Error("availability failed");
  check("stored count wins: 2 machines, $400", avR.machineCount === 2 && avR.priceCents === 40000, `count=${avR.machineCount} price=${avR.priceCents}`);
  const sR = avR.slots[0];
  const bR = await booking.createBookingRecord({
    details: d2, serviceType: "residential", machineCount: 1, chosenSlot: { slotDate: sR.slotDate, arrivalBlock: sR.arrivalBlock },
    useExistingCard: true, quotesOptIn: false,
  });
  const jR = await jobRow(bR.token);
  ids.jobs["R"] = jR.id;
  check("returning: same property reused, 2 blocks, $400", jR.property_id === j2.property_id && jR.blocks_needed === 2 && jR.quoted_price_cents === 40000);

  // ---------- custom price stays the total ----------
  console.log("\n=== property with custom price $150 + 2 machines keeps $150 total ===");
  await raw.from("properties").update({ custom_price_cents: 15000 }).eq("id", j2.property_id);
  const avC = await booking.checkAvailability(d2, "residential", { machineCount: 1 });
  if (avC.status !== "ok") throw new Error("availability failed");
  check("custom price total unchanged ($150), count 2", avC.priceCents === 15000 && avC.machineCount === 2, `price=${avC.priceCents}`);
  const sC = avC.slots[0];
  const bC = await booking.createBookingRecord({
    details: d2, serviceType: "residential", machineCount: 1, chosenSlot: { slotDate: sC.slotDate, arrivalBlock: sC.arrivalBlock },
    useExistingCard: true, quotesOptIn: false,
  });
  const jC = await jobRow(bC.token);
  ids.jobs["C"] = jC.id;
  check("custom-price booking quoted $150, 2 blocks", jC.quoted_price_cents === 15000 && jC.blocks_needed === 2);

  // ---------- single-factor match must not reveal or apply stored property data ----------
  console.log("\n=== email matches but phone does not (stranger with one factor) ===");
  const dStranger = { ...d2, phone: "8015559999" };
  const avS = await booking.checkAvailability(dStranger, "residential", { machineCount: 1 });
  check("single factor: stored count/price NOT applied (1 machine, $200)", avS.status === "ok" && avS.machineCount === 1 && avS.priceCents === 20000, avS.status === "ok" ? `count=${avS.machineCount} price=${avS.priceCents}` : avS.status);

  // ---------- archived customer returns: current rate, not the old custom price ----------
  console.log("\n=== archived customer re-books: current rate, not the locked-in custom price ===");
  await raw.from("customers").update({ archived_at: new Date().toISOString() }).eq("id", j2.property.customer_id);
  const avA = await booking.checkAvailability(d2, "residential", { machineCount: 1 });
  check("archived: priced at current rate x stored count ($400), not the $150 custom", avA.status === "ok" && avA.priceCents === 40000 && avA.machineCount === 2, avA.status === "ok" ? `price=${avA.priceCents}` : avA.status);
  await raw.from("customers").update({ archived_at: null }).eq("id", j2.property.customer_id);
  await raw.from("properties").update({ custom_price_cents: null }).eq("id", j2.property_id);

  // ---------- grandfathered customer, new 2-machine property ----------
  console.log("\n=== grandfathered ($150) customer 4 books a NEW 2-machine property ===");
  const d4 = mkDetails(4, A4);
  const pay4 = await newCard(d4.email);
  const { data: c4 } = await raw.from("customers").insert({ full_name: d4.fullName, email: d4.email, phone: d4.phone, source: "booking", stripe_customer_id: pay4.stripeCustomerId, grandfathered_price_cents: 15000, business_id: bid }).select("id").single();
  ids.customers.push(c4!.id as string);
  const av4 = await booking.checkAvailability(d4, "residential", { machineCount: 2 });
  if (av4.status !== "ok") throw new Error("availability failed: " + JSON.stringify(av4));
  check("grandfathered display: $300 for 2 machines", av4.priceCents === 30000, `price=${av4.priceCents}`);
  const s4 = av4.slots[0];
  const b4 = await booking.createBookingRecord({
    details: d4, serviceType: "residential", machineCount: 2, chosenSlot: { slotDate: s4.slotDate, arrivalBlock: s4.arrivalBlock },
    useExistingCard: false, payment: pay4, agreement: agreementOk, quotesOptIn: false, heardAbout: heard,
  });
  const j4 = await jobRow(b4.token);
  ids.jobs["4"] = j4.id; ids.props["4"] = j4.property_id;
  check("grandfathered 2-machine: custom_price 30000, quoted 30000, 2 blocks", j4.property.custom_price_cents === 30000 && j4.quoted_price_cents === 30000 && j4.blocks_needed === 2);

  fs.writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
  console.log(`\n${fails === 0 ? "ALL PASS" : fails + " FAILED"}`);
  if (fails) process.exitCode = 1;
}

main().catch((e) => {
  fs.writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
  console.error("ERROR", e);
  process.exit(1);
});
