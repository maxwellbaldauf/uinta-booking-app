// Price-notice dry run + one test email. Run from uinta-booking-app:
//   ../uinta-field-app/node_modules/.bin/tsx scripts/price-notice.ts                 # dry run, PRODUCTION data, read-only
//   ../uinta-field-app/node_modules/.bin/tsx scripts/price-notice.ts --staging       # same, against STAGING
//   ../uinta-field-app/node_modules/.bin/tsx scripts/price-notice.ts --send-test     # ONE email, to max@uintaice.com only
// The dry run performs only SELECTs and sends nothing. --send-test sends exactly one rendered
// template to max@uintaice.com (never a customer) and writes nothing to any database.
// With --staging the database is staging (STAGING_* from the field app's .env.local); email still
// goes through the Resend account in .env.local, and only ever to max@uintaice.com.
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(path.resolve("../uinta-field-app/package.json"));
const dotenv = require_("dotenv") as { config: (o: { path: string; quiet: boolean }) => void };
dotenv.config({ path: path.resolve(".env.local"), quiet: true });
dotenv.config({ path: path.resolve("../uinta-field-app/.env.local"), quiet: true }); // STAGING_* keys only (override: false)

const staging = process.argv.includes("--staging");
const sendTest = process.argv.includes("--send-test");
const TEST_TO = "max@uintaice.com";

if (staging) {
  const url = process.env.STAGING_SUPABASE_URL ?? "";
  if (!url || url.includes("kmiouwsccbcevoahaybk")) {
    console.error("ABORT: --staging needs STAGING_SUPABASE_URL (and it must not be production).");
    process.exit(2);
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.STAGING_SERVICE_ROLE_KEY ?? "";
}

async function main() {
  const { selectPriceNoticeAudience } = await import("../lib/jobs/runPriceNoticeSweep");
  const { buildPriceNoticeContent } = await import("../lib/email/priceNotice");
  const { getEmailBrand } = await import("../lib/email/brand");
  const a = await selectPriceNoticeAudience({ withRecipients: true });

  console.log(`\nPrice-notice dry run (${staging ? "STAGING" : "PRODUCTION"} data, read-only). Today: ${a.today}`);
  console.log(`Migration 047 on this database: ${a.migrationApplied ? "yes" : "NO (new columns missing; fine for a dry run)"}`);
  console.log(`Pool after filters: ${a.poolSize} properties\n`);
  const show = (title: string, rows: typeof a.due) => {
    console.log(`${title}: ${rows.length}`);
    if (rows.length)
      console.table(rows.map((r) => ({
        customer: r.customerName, to: (r.recipients ?? [r.email]).join(", "), machines: r.machines,
        last: r.lastServiceDate ?? "-", halfway: r.halfwayDate ?? "-", next: r.nextServiceDate,
        nextMonth: r.nextVisitMonth, followingMonth: r.followingVisitMonthYear, subject: r.subject,
      })));
    console.log();
  };
  show("DUE NOW (would be emailed, before the per-run cap)", a.due);
  show("SEND BY HAND (next visit under 14 days away)", a.sendByHand);
  show("NOT YET DUE (halfway date still ahead)", a.notYetDue);
  show("WAITING (no completed visit yet, so no halfway date)", a.waiting);
  console.log(`Skipped / excluded: ${a.skipped.length}`);
  if (a.skipped.length) console.table(a.skipped.map((s) => ({ customer: s.customerName, email: s.email, reason: s.reason })));
  console.log(`\nTotal eligible audience (due + hand + not yet due + waiting): ${a.due.length + a.sendByHand.length + a.notYetDue.length + a.waiting.length}`);

  if (sendTest) {
    const sample = a.due[0] ?? a.notYetDue[0] ?? a.waiting[0] ?? a.sendByHand[0];
    if (!sample) throw new Error("no audience row to take the two month names from");
    const brand = await getEmailBrand();
    const content = buildPriceNoticeContent({ nextVisitMonth: sample.nextVisitMonth, followingVisitMonthYear: sample.followingVisitMonthYear, brand });
    const { getResend } = await import("../lib/email/resend");
    const resend = await getResend();
    if (!resend) throw new Error("Resend is not configured (RESEND_API_KEY / from address)");
    // Same reply-to rule as the sweep and the existing reminders: the brand's, else settings.business_email.
    const { getSettings } = await import("../lib/settings");
    const replyTo = brand.replyTo ?? (await getSettings().catch(() => null))?.business_email ?? null;
    const res = await resend.client.emails.send({
      from: resend.from, to: TEST_TO, ...(replyTo ? { replyTo } : {}),
      subject: content.subject, html: content.html, text: content.text,
    });
    if (res.error) throw new Error(`Resend: ${res.error.message}`);
    console.log(`\nTEST EMAIL SENT to ${TEST_TO} only. Resend id: ${res.data?.id}. Months used: ${sample.nextVisitMonth} / ${sample.followingVisitMonthYear} (from ${sample.customerName}'s dates; no customer was emailed).`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
