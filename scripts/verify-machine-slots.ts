// STAGING ONLY. Companion to verify-machine-count.ts: every offered 2-machine slot must be free for 2 consecutive blocks.
import { createRequire } from "node:module";
import path from "node:path";
const require_ = createRequire(path.resolve("../uinta-field-app/package.json"));
const dotenv = require_("dotenv") as { config: (o: { path: string; quiet: boolean }) => void };
dotenv.config({ path: path.resolve("../uinta-field-app/.env.local"), quiet: true });
dotenv.config({ path: path.resolve(".env.local"), quiet: true });
const URL_ = process.env.STAGING_SUPABASE_URL ?? "";
if (!process.argv.includes("--confirm-staging") || !URL_ || URL_.includes("kmiouwsccbcevoahaybk")) { console.error("ABORT"); process.exit(2); }
process.env.NEXT_PUBLIC_SUPABASE_URL = URL_;
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.STAGING_SERVICE_ROLE_KEY ?? "";
async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const raw = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { data: biz } = await raw.from("businesses").select("id").eq("slug", "uinta").single();
  const bid = biz!.id as string;
  process.env.BUSINESS_ID = bid;
  const booking = await import("../lib/booking");
  const d = { fullName: "ZZ_MM_TEST_2", email: "maxwellbbaldauf+booking-mm2@gmail.com", phone: "8015550102", address: "200 N 200 E, American Fork, UT 84003", iceMakerBrand: "", iceMakerModel: "" };
  const av = await booking.checkAvailability(d, "residential", { machineCount: 2 });
  if (av.status !== "ok") throw new Error(av.status);
  let bad = 0, onBookedDay = 0;
  for (const s of av.slots) {
    const { data } = await raw.from("jobs").select("arrival_block, blocks_needed").eq("business_id", bid).eq("scheduled_date", s.slotDate).neq("status", "cancelled");
    for (const r of (data ?? []) as { arrival_block: number; blocks_needed: number }[]) {
      onBookedDay++;
      if (s.arrivalBlock <= r.arrival_block + r.blocks_needed - 1 && s.arrivalBlock + 1 >= r.arrival_block) bad++;
    }
  }
  console.log(`${bad === 0 ? "PASS" : "FAIL"}  ${av.slots.length} offered 2-machine slots checked against ${onBookedDay} existing job rows on those days; overlaps=${bad}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
