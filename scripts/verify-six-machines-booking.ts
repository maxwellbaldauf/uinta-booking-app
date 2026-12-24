// STAGING ONLY (up to 6 machines). Run from uinta-booking-app:  ../uinta-field-app/node_modules/.bin/tsx scripts/verify-six-machines-booking.ts --confirm-staging
// Test rows use ZZ_SIX_ / maxwellbbaldauf+six...; the field app's scripts/verify-six-machines.ts cleanup removes them.
// Books the test visits (real createBookingRecord, Stripe TEST card; emails go to +booking-mm plus-addresses only), writes their
// ids to SIX_TEST_IDS (default: $TMP/six-test-ids.json), and does NOT clean up: run the field app's
// scripts/cleanup-machine-count.ts (CLAUDE.md standing rule) afterwards.
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";

import os from "node:os";
const IDS_FILE = process.env.SIX_TEST_IDS ?? path.join(os.tmpdir(), "six-test-ids.json");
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

const TAG = "ZZ_SIX_";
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
    email: `maxwellbbaldauf+six${n}0@gmail.com`,
    phone: `80155502${n}0`,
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

  // ---------- availability + price for 1..7 machines at one address ----------
  const dAvail = mkDetails(1, A2);
  for (let n = 1; n <= 7; n++) {
    const av = await booking.checkAnonymousAvailability(A2, n);
    if (n <= 6) {
      check(`${n} machine(s): ok, price ${n * 250}`, av.status === "ok" && av.priceCents === 25000 * n && av.machineCount === n, av.status === "ok" ? `price=${av.priceCents}` : av.status);
      if (av.status === "ok") {
        const widest = Math.max(...av.slots.map((s) => {
          const m = s.blockLabel.match(/(\d+):(\d+)\s*(AM|PM)?\s*[\u2013-]\s*(\d+):(\d+)\s*(AM|PM)/);
          if (!m) return 0;
          const t = (h: string, mi: string, ap: string) => ((Number(h) % 12) + (ap === "PM" ? 12 : 0)) * 60 + Number(mi);
          return t(m[4], m[5], m[6]) - t(m[1], m[2], m[3] ?? m[6]);
        }));
        check(`${n} machine(s): widest offered arrival window <= 180 min`, widest <= 180, `${widest} min over ${av.slots.length} slots`);
      }
    } else {
      check("7 machines: not bookable online (multi_machine)", av.status === "multi_machine", av.status);
    }
  }
  let threw = false;
  try {
    await booking.createBookingRecord({
      details: dAvail, serviceType: "residential", machineCount: 7, chosenSlot: { slotDate: "2027-02-01", arrivalBlock: 2 },
      useExistingCard: false, payment: await newCard(dAvail.email), agreement: agreementOk, quotesOptIn: false, heardAbout: heard,
    });
  } catch (e) {
    threw = e instanceof booking.MultiMachineError;
    console.log("  server message:", (e as Error).message);
  }
  check("7 machines: direct booking call rejected (MultiMachineError)", threw);

  // ---------- 5 machines, real booking ----------
  console.log("\n=== 5 machines (new customer 5) ===");
  const d5 = mkDetails(5, A3);
  const av5 = await booking.checkAvailability(d5, "residential", { machineCount: 5 });
  if (av5.status !== "ok") throw new Error("availability failed: " + JSON.stringify(av5));
  check("5 machines: priceCents 125000", av5.priceCents === 125000, `price=${av5.priceCents}`);
  const s5 = av5.slots[0];
  const pay5 = await newCard(d5.email);
  const b5 = await booking.createBookingRecord({
    details: d5, serviceType: "residential", machineCount: 5, chosenSlot: { slotDate: s5.slotDate, arrivalBlock: s5.arrivalBlock },
    useExistingCard: false, payment: pay5, agreement: agreementOk, quotesOptIn: false, heardAbout: heard,
  });
  const j5 = await jobRow(b5.token);
  ids.jobs["5"] = j5.id; ids.props["5"] = j5.property_id; ids.customers.push(j5.property.customer_id);
  console.log("  job:", JSON.stringify({ date: j5.scheduled_date, block: j5.arrival_block, blocks_needed: j5.blocks_needed, quoted: j5.quoted_price_cents, machines: j5.property.machine_count, window: b5.blockLabel }));
  check("5 machines: 5 blocks, $1250 quoted, machine_count=5", j5.blocks_needed === 5 && j5.quoted_price_cents === 125000 && j5.property.machine_count === 5);
  const ov5 = await overlaps(j5.scheduled_date);
  check("5-machine booking: no overlapping jobs that day", ov5.n === 0, `${ov5.rows.length} jobs, overlaps=${ov5.n}`);
  const av5b = await booking.checkAvailability(d5, "residential", { machineCount: 1 });
  check("booked blocks are no longer offered to 1 machine (stored count 5 wins on re-check)", av5b.status === "ok" && av5b.machineCount === 5);

  // ---------- custom price stays the TOTAL for a 4-machine property ----------
  console.log("\n=== 4-machine property with custom price $700 keeps $700 total ===");
  await raw.from("properties").update({ custom_price_cents: 70000, machine_count: 4 }).eq("id", j5.property_id);
  const avC = await booking.checkAvailability(d5, "residential", { machineCount: 1 });
  if (avC.status !== "ok") throw new Error("availability failed");
  check("custom price total unchanged ($700), count 4", avC.priceCents === 70000 && avC.machineCount === 4, `price=${avC.priceCents} count=${avC.machineCount}`);
  const sC = avC.slots[0];
  const bC = await booking.createBookingRecord({
    details: d5, serviceType: "residential", machineCount: 1, chosenSlot: { slotDate: sC.slotDate, arrivalBlock: sC.arrivalBlock },
    useExistingCard: true, quotesOptIn: false,
  });
  const jC = await jobRow(bC.token);
  ids.jobs["C"] = jC.id;
  check("custom-price booking quoted $700, 4 blocks", jC.quoted_price_cents === 70000 && jC.blocks_needed === 4);
  await raw.from("properties").update({ custom_price_cents: null, machine_count: 5 }).eq("id", j5.property_id);

  // ---------- grandfathered $200 customer, new 3-machine property: $200 x 3 ----------
  console.log("\n=== grandfathered ($200/machine) customer books a NEW 3-machine property ===");
  const d6 = mkDetails(6, A4);
  const pay6 = await newCard(d6.email);
  const { data: c6 } = await raw.from("customers").insert({ full_name: d6.fullName, email: d6.email, phone: d6.phone, source: "booking", stripe_customer_id: pay6.stripeCustomerId, grandfathered_price_cents: 20000, business_id: bid }).select("id").single();
  ids.customers.push(c6!.id as string);
  const av6 = await booking.checkAvailability(d6, "residential", { machineCount: 3 });
  if (av6.status !== "ok") throw new Error("availability failed: " + JSON.stringify(av6));
  check("grandfathered display: $600 for 3 machines", av6.priceCents === 60000, `price=${av6.priceCents}`);
  const s6 = av6.slots[0];
  const b6 = await booking.createBookingRecord({
    details: d6, serviceType: "residential", machineCount: 3, chosenSlot: { slotDate: s6.slotDate, arrivalBlock: s6.arrivalBlock },
    useExistingCard: false, payment: pay6, agreement: agreementOk, quotesOptIn: false, heardAbout: heard,
  });
  const j6 = await jobRow(b6.token);
  ids.jobs["6"] = j6.id; ids.props["6"] = j6.property_id;
  check("grandfathered 3-machine: custom_price 60000 (total), quoted 60000, 3 blocks", j6.property.custom_price_cents === 60000 && j6.quoted_price_cents === 60000 && j6.blocks_needed === 3);

  fs.writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
  console.log(`\n${fails === 0 ? "ALL PASS" : fails + " FAILED"}`);
  if (fails) process.exitCode = 1;
}

main().catch((e) => {
  fs.writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
  console.error("ERROR", e);
  process.exit(1);
});
