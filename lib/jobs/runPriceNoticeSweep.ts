// The price-notice sweep: emails each eligible customer, ONCE per property, that their next visit
// stays at $200 per machine and the one after is $250. Called from netlify/functions/price-notice.mts
// (a thin scheduled entry point, like pre-visit-reminders) and from scripts/price-notice.ts.
// Netlify bundles functions standalone, so every import here is a plain relative path.
//
// SAFETY, in order:
//   1. Inert unless PRICE_NOTICE_ENABLED === "true".
//   2. PRICE_NOTICE_DRY_RUN defaults to TRUE: only the literal "false" turns real sending on. A dry
//      run performs no writes and sends nothing; it returns who WOULD be emailed.
//   3. At most MAX_SENDS_PER_RUN (default 5) properties are emailed per run.
//   4. Once per property: email_deliveries (kind 'price_notice', ref = property id) skips any
//      address already sent; on success price_notice_sent_at + next_price_cents are written in ONE update.
//   5. Real sends are refused unless migration 047 is on the database.
//
// Audience (all of it must hold): residential, active, not one-time, customer not archived, has an
// email, pays by card on file, ONE property only, effective interval 6 months, price exactly
// 20000 x machines, nothing pending/sent yet, AND the next scheduled job exists and is quoted that
// same total. Due when today >= halfway between the last completed visit and the next visit
// (no completed visit yet = not due, listed as "waiting"). A next visit less than 14 days away
// goes on a "send by hand" list instead.
import { businessDb, businessTz } from "../tenant/business";
import { getEmailBrand } from "../email/brand";
import { getResend } from "../email/resend";
import { getSettings } from "../settings";
import { loadRecipients, deliverToRecipients, toOutcome } from "../email/recipients";
import { buildPriceNoticeContent } from "../email/priceNotice";
import { addDaysToISODate, addMonthsToISODate, diffISODays, todayISODate } from "../time/zone";

export const OLD_PER_MACHINE_CENTS = 20000;
export const NEW_PER_MACHINE_CENTS = 25000;
export const MIN_DAYS_BEFORE_NEXT_VISIT = 14;
export const PRICE_NOTICE_KIND = "price_notice";

// Customers who already know the new price (Max told them directly): never emailed, whatever their
// prices say. Belt and braces on top of the price filter. Comma-separated customer ids in
// PRICE_NOTICE_EXCLUDE_CUSTOMER_IDS; missing or empty means no extra exclusions (logged, not an error).
export function extraExcludedCustomerIds(): Set<string> {
  const ids = (process.env.PRICE_NOTICE_EXCLUDE_CUSTOMER_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  console.log(`price-notice: ${ids.length} extra customer exclusion(s) active (PRICE_NOTICE_EXCLUDE_CUSTOMER_IDS)`);
  return new Set(ids);
}

export type NoticeCandidate = {
  propertyId: string;
  customerId: string;
  customerName: string;
  email: string;
  machines: number;
  lastServiceDate: string | null;
  nextServiceDate: string;
  halfwayDate: string | null;
  nextVisitMonth: string;
  followingVisitMonthYear: string;
  subject: string;
  recipients?: string[];
};
export type NoticeSkip = { propertyId: string; customerName: string; email: string | null; reason: string };

export type PriceNoticeSweepResult = {
  enabled: boolean;
  dryRun: boolean;
  migrationApplied: boolean;
  today: string;
  poolSize: number;
  due: NoticeCandidate[]; // due now, within this run's cap
  deferred: NoticeCandidate[]; // due, but over MAX_SENDS_PER_RUN: next run
  sendByHand: NoticeCandidate[]; // next visit less than 14 days away
  notYetDue: NoticeCandidate[];
  waiting: NoticeCandidate[]; // no completed visit yet, so no halfway date
  skipped: NoticeSkip[];
  sent: number;
  failed: number;
};

type Row = Record<string, unknown>;
const flat = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (iso: string) => MONTHS[Number(iso.slice(5, 7)) - 1];
export const monthYear = (iso: string) => `${monthName(iso)} ${iso.slice(0, 4)}`;

export function envFlags() {
  const enabled = process.env.PRICE_NOTICE_ENABLED === "true";
  const dryRun = process.env.PRICE_NOTICE_DRY_RUN !== "false"; // default true
  const n = Number(process.env.MAX_SENDS_PER_RUN);
  const maxSends = Number.isInteger(n) && n > 0 ? n : 5;
  return { enabled, dryRun, maxSends };
}

// Halfway between the last completed visit and the next one (whole days, rounded down).
export function halfwayDate(last: string, next: string): string {
  return addDaysToISODate(last, Math.floor(diffISODays(last, next) / 2));
}

const PROPERTY_COLUMNS =
  "id, customer_id, address, machine_count, custom_price_cents, service_interval_months, " +
  "customer:customers(id, full_name, email, archived_at, payment_mode)";

// Builds every bucket. READ-ONLY. `force` ignores the enabled switch (used by the dry-run script).
export async function selectPriceNoticeAudience(opts: { today?: string; withRecipients?: boolean } = {}) {
  const db = businessDb();
  const today = opts.today ?? todayISODate(await businessTz());
  const settings = await getSettings();
  const brand = await getEmailBrand();

  // New columns may not exist yet (migration 047 not applied): read without them, report it.
  let migrationApplied = true;
  let props: Row[] = [];
  {
    const res = await db
      .from("properties")
      .select(`${PROPERTY_COLUMNS}, next_price_cents, price_notice_sent_at`)
      .eq("plan_status", "active")
      .eq("service_type", "residential")
      .eq("one_time_service", false);
    if (res.error) {
      if (!/next_price_cents|price_notice_sent_at/.test(res.error.message)) throw new Error(`price-notice: properties query failed: ${res.error.message}`);
      migrationApplied = false;
      const retry = await db.from("properties").select(PROPERTY_COLUMNS).eq("plan_status", "active").eq("service_type", "residential").eq("one_time_service", false);
      if (retry.error) throw new Error(`price-notice: properties query failed: ${retry.error.message}`);
      props = (retry.data ?? []) as unknown as Row[];
    } else {
      props = (res.data ?? []) as unknown as Row[];
    }
  }

  // Properties per customer, ANY non-cancelled property (a customer with several gets no automatic notice).
  const { data: allProps, error: allErr } = await db.from("properties").select("customer_id").neq("plan_status", "cancelled");
  if (allErr) throw new Error(`price-notice: property count query failed: ${allErr.message}`);
  const perCustomer = new Map<string, number>();
  for (const r of allProps ?? []) perCustomer.set(r.customer_id as string, (perCustomer.get(r.customer_id as string) ?? 0) + 1);

  const extraExcluded = extraExcludedCustomerIds();
  const skipped: NoticeSkip[] = [];
  const pool: { p: Row; c: Row; machines: number; total: number }[] = [];
  for (const p of props) {
    const c = flat(p.customer as Row | Row[] | null);
    const name = (c?.full_name as string) ?? "(unknown)";
    const skip = (reason: string) => skipped.push({ propertyId: p.id as string, customerName: name, email: (c?.email as string) ?? null, reason });
    if (!c || c.archived_at) continue; // archived customers are simply not in the pool
    if (extraExcluded.has(c.id as string)) { skip("customer already told (excluded by id)"); continue; }
    const machines = Number.isInteger(p.machine_count) && (p.machine_count as number) >= 1 ? (p.machine_count as number) : 1;
    const total = (p.custom_price_cents as number | null) ?? settings.base_price_cents * machines;
    const interval = (p.service_interval_months as number | null) ?? settings.service_interval_months;
    if (interval !== 6) { skip(`interval is ${interval} months, not 6`); continue; }
    if (total !== OLD_PER_MACHINE_CENTS * machines) { skip(`price ${total} is not 20000 x ${machines}`); continue; }
    if (c.payment_mode !== "card_on_file") { skip(`payment mode ${String(c.payment_mode)}`); continue; }
    if (!(c.email as string | null)?.trim()) { skip("no email on file"); continue; }
    if ((perCustomer.get(c.id as string) ?? 0) > 1) { skip(`customer has ${perCustomer.get(c.id as string)} properties`); continue; }
    if (p.price_notice_sent_at != null || p.next_price_cents != null) { skip("notice already sent / price already pending"); continue; }
    pool.push({ p, c, machines, total });
  }

  // Jobs for the pool: next scheduled visit, last completed visit.
  const ids = pool.map((x) => x.p.id as string);
  const next = new Map<string, { date: string; quote: number | null }>();
  const last = new Map<string, string>();
  if (ids.length) {
    const { data: jobs, error } = await db
      .from("jobs")
      .select("property_id, status, scheduled_date, quoted_price_cents, is_complimentary")
      .in("property_id", ids)
      .in("status", ["scheduled", "completed", "charged"]);
    if (error) throw new Error(`price-notice: jobs query failed: ${error.message}`);
    for (const j of jobs ?? []) {
      const pid = j.property_id as string;
      const d = j.scheduled_date as string;
      if (!d) continue;
      if (j.status === "scheduled") {
        const cur = next.get(pid);
        if (!cur || d < cur.date) next.set(pid, { date: d, quote: j.quoted_price_cents as number | null });
      } else if (!j.is_complimentary) {
        const cur = last.get(pid);
        if (!cur || d > cur) last.set(pid, d);
      }
    }
  }

  const buckets = { due: [] as NoticeCandidate[], sendByHand: [] as NoticeCandidate[], notYetDue: [] as NoticeCandidate[], waiting: [] as NoticeCandidate[] };
  for (const x of pool) {
    const pid = x.p.id as string;
    const name = x.c.full_name as string;
    const email = (x.c.email as string).trim();
    const n = next.get(pid);
    if (!n) { skipped.push({ propertyId: pid, customerName: name, email, reason: "no next scheduled job" }); continue; }
    if (n.quote !== x.total) { skipped.push({ propertyId: pid, customerName: name, email, reason: `next-job quote ${n.quote} differs from property price ${x.total}` }); continue; }
    const lastDate = last.get(pid) ?? null;
    const following = addMonthsToISODate(n.date, 6);
    const content = buildPriceNoticeContent({ nextVisitMonth: monthName(n.date), followingVisitMonthYear: monthYear(following), brand });
    const cand: NoticeCandidate = {
      propertyId: pid, customerId: x.c.id as string, customerName: name, email, machines: x.machines,
      lastServiceDate: lastDate, nextServiceDate: n.date,
      halfwayDate: lastDate ? halfwayDate(lastDate, n.date) : null,
      nextVisitMonth: monthName(n.date), followingVisitMonthYear: monthYear(following), subject: content.subject,
    };
    if (!cand.halfwayDate) buckets.waiting.push(cand);
    else if (today < cand.halfwayDate) buckets.notYetDue.push(cand);
    else if (diffISODays(today, n.date) < MIN_DAYS_BEFORE_NEXT_VISIT) buckets.sendByHand.push(cand);
    else buckets.due.push(cand);
  }
  const byDate = (a: NoticeCandidate, b: NoticeCandidate) => a.nextServiceDate.localeCompare(b.nextServiceDate) || a.customerName.localeCompare(b.customerName);
  for (const k of Object.keys(buckets) as (keyof typeof buckets)[]) buckets[k].sort(byDate);

  if (opts.withRecipients) {
    for (const cand of [...buckets.due, ...buckets.sendByHand, ...buckets.notYetDue, ...buckets.waiting]) {
      cand.recipients = (await loadRecipients(db, cand.customerId, cand.email)).map((r) => r.email);
    }
  }
  return { today, poolSize: pool.length, migrationApplied, skipped, ...buckets };
}

export async function runPriceNoticeSweep(): Promise<PriceNoticeSweepResult> {
  const { enabled, dryRun, maxSends } = envFlags();
  const empty: PriceNoticeSweepResult = {
    enabled, dryRun, migrationApplied: false, today: "", poolSize: 0, due: [], deferred: [], sendByHand: [], notYetDue: [], waiting: [], skipped: [], sent: 0, failed: 0,
  };
  if (!enabled) return empty; // inert: nothing read, nothing sent
  try {
    const audience = await selectPriceNoticeAudience({ withRecipients: dryRun });
    const result: PriceNoticeSweepResult = {
      ...empty, migrationApplied: audience.migrationApplied, today: audience.today, poolSize: audience.poolSize,
      due: audience.due.slice(0, maxSends), deferred: audience.due.slice(maxSends),
      sendByHand: audience.sendByHand, notYetDue: audience.notYetDue, waiting: audience.waiting, skipped: audience.skipped,
    };
    if (dryRun) return result; // nothing sent, nothing written
    if (!audience.migrationApplied) {
      console.error("price-notice: migration 047 is not on this database; refusing to send");
      return result;
    }

    const db = businessDb();
    const brand = await getEmailBrand();
    const resend = await getResend();
    if (!resend) { console.error("price-notice: Resend not configured"); return result; }
    const replyTo = brand.replyTo ?? (await getSettings().catch(() => null))?.business_email ?? null;

    for (const cand of result.due) {
      try {
        const content = buildPriceNoticeContent({ nextVisitMonth: cand.nextVisitMonth, followingVisitMonthYear: cand.followingVisitMonthYear, brand });
        const recipients = await loadRecipients(db, cand.customerId, cand.email);
        const delivery = await deliverToRecipients({
          supabase: db, kind: PRICE_NOTICE_KIND, refId: cand.propertyId, recipients, fresh: false,
          send: async (r) =>
            toOutcome(await resend.client.emails.send({
              from: resend.from, ...(replyTo ? { replyTo } : {}), to: r.email, subject: content.subject, html: content.html, text: content.text,
            })),
        });
        if (!delivery.settled) { result.failed++; console.error("price-notice: not delivered", cand.propertyId, delivery.failed); continue; }
        // ONE update: the sent time and the pending price together (only if still unset).
        const { error } = await db
          .from("properties")
          .update({ price_notice_sent_at: new Date().toISOString(), next_price_cents: NEW_PER_MACHINE_CENTS * cand.machines })
          .eq("id", cand.propertyId)
          .is("price_notice_sent_at", null);
        if (error) console.error("price-notice: email SENT but stamping the property failed (the delivery log still prevents a second send)", cand.propertyId, error);
        result.sent++;
      } catch (err) {
        result.failed++;
        console.error("price-notice: unexpected error", cand.propertyId, err);
      }
    }
    return result;
  } catch (err) {
    console.error("price-notice: sweep failed before sending anything", err);
    return empty;
  }
}
