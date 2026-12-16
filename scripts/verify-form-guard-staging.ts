// STAGING ONLY. Exercises the REAL guard dependencies (take_form_slot RPC + spam_attempts insert) against staging.
// Run from uinta-booking-app:  ../uinta-field-app/node_modules/.bin/tsx scripts/verify-form-guard-staging.ts --confirm-staging
// Deletes every row it creates (rows are tied to a throwaway IP hash).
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
process.env.NEXT_PUBLIC_SUPABASE_URL = URL_;
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.STAGING_SERVICE_ROLE_KEY ?? "";
process.env.FORM_GUARD_SECRET = "staging-verify-secret-" + Date.now();
delete process.env.TURNSTILE_SECRET_KEY;

let fails = 0;
const check = (l: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${l}${ok ? "" : `  (${d})`}`); if (!ok) fails++; };

async function main() {
  const { createClient } = require_("@supabase/supabase-js") as typeof import("@supabase/supabase-js");
  const admin = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { data: biz } = await admin.from("businesses").select("id").eq("slug", "uinta").single();
  process.env.BUSINESS_ID = (biz as { id: string }).id;
  const { guardSubmission, productionGuardDeps, issueFormToken, hashIp } = await import("../lib/formGuard");
  const { businessDb } = await import("../lib/tenant/business");
  const db = businessDb();
  const ip = "192.0.2.77";
  const ipHash = hashIp(ip, process.env.FORM_GUARD_SECRET!);
  const cleanup = async () => {
    await db.from("spam_attempts").delete().eq("ip_hash", ipHash);
    await db.from("form_rate_events").delete().eq("ip_hash", ipHash);
  };
  await cleanup();
  const deps = await productionGuardDeps();
  const H = new Headers({ "x-nf-client-connection-ip": ip, "user-agent": "verify/1" });
  const fields = { fullName: "Pat McKenzie", email: "pat@example.com", phone: "8015550100", message: "hello there" };
  const oldTok = issueFormToken(process.env.FORM_GUARD_SECRET!, Date.now() - 60_000);

  const res: string[] = [];
  for (let i = 0; i < 6; i++) res.push((await guardSubmission({ form: "contact", fields, headers: H, formToken: oldTok }, deps)).action);
  check("contact: 5 proceed then reject (real take_form_slot)", res.slice(0, 5).every((a) => a === "proceed") && res[5] === "reject", res.join(","));
  const bot = { fullName: "kQzXpLmRtYwBvN", message: "aBcDeFgHiJkLmNoPq", email: "x@y.co" };
  const drop = await guardSubmission({ form: "contact", fields: bot, headers: new Headers({ "x-nf-client-connection-ip": ip, "user-agent": "U".repeat(300) }), honeypot: "z", formToken: oldTok }, deps);
  check("bot -> drop", drop.action === "drop");
  const { data: rows } = await db.from("spam_attempts").select("form, reasons, score, ip_hash, user_agent, fields").eq("ip_hash", ipHash);
  const r = (rows ?? []) as { form: string; reasons: string[]; ip_hash: string; user_agent: string; fields: Record<string, string> }[];
  check("spam_attempts rows were written (rate_limited + bot drop)", r.length === 2, String(r.length));
  const botRow = r.find((x) => x.reasons.includes("honeypot_filled"));
  check("bot row: reasons, hashed ip (64 hex, not raw), ua truncated to 200, fields stored", !!botRow && /^[0-9a-f]{64}$/.test(botRow.ip_hash) && botRow.user_agent.length === 200 && botRow.fields.fullName === bot.fullName);
  check("no raw ip anywhere in the stored rows", !JSON.stringify(r).includes(ip));
  const { count: custs } = await db.from("customers").select("id", { count: "exact", head: true }).eq("email", "x@y.co");
  check("bot created no customer", (custs ?? 0) === 0);
  await cleanup();
  const { count: left } = await db.from("spam_attempts").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash);
  const { count: left2 } = await db.from("form_rate_events").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash);
  check("cleanup: nothing left", (left ?? 0) === 0 && (left2 ?? 0) === 0);
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
