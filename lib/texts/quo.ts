// Automatic customer texts through Quo (booking confirmation, invoice, invoice reminder).
// One shared place for all three: switches, consent, phone validation, the staging allowlist,
// duplicate protection, the first-text intro, the Quo call, and the log. NEVER throws, and a
// text failing never blocks the booking, the invoice or the email that goes with it.
//
// Uinta only: Camelback must never send from Uinta's number, so this refuses any other business.
// The same file lives in uinta-field-app/lib/texts/quo.ts (the two apps share no code) — change both.
//
// Relative imports only (kept identical to the field app copy).
import type { ScopedAdmin } from "../tenant/scoped";

export type TextKind = "booking" | "invoice" | "reminder" | "receipt" | "visit_reminder" | "reschedule" | "cancellation";
export type TextResult = { status: "sent" | "failed" | "skipped"; reason: string };

const QUO_URL = "https://api.quo.com/messages";
const QUO_API_VERSION = "2026-03-30";
const TIMEOUT_MS = 5000;
const UINTA_SLUG = "uinta";

const SWITCH: Record<TextKind, "booking_texts" | "invoice_texts" | "reminder_texts" | "receipt_texts" | "visit_reminder_texts" | "change_texts"> = {
  booking: "booking_texts",
  invoice: "invoice_texts",
  reminder: "reminder_texts",
  receipt: "receipt_texts",
  visit_reminder: "visit_reminder_texts",
  reschedule: "change_texts",
  cancellation: "change_texts",
};

// 10 digits in, "+1XXXXXXXXXX" out; null if it isn't a plausible US number (area code and exchange
// start 2-9, which also rejects 555-fake and 000 junk).
export function toE164(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = phone.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) return null;
  return `+1${d}`;
}

// Only the production sites may text real customers: they alone have QUO_LIVE=true (set on Netlify for the production
// context only). Everything else — local runs, staging, deploy previews, branch deploys — may text only the allowlist
// (QUO_TEST_ALLOWLIST, comma-separated).
function isLiveProduction(): boolean {
  return process.env.QUO_LIVE === "true";
}
function allowlisted(e164: string): boolean {
  const list = (process.env.QUO_TEST_ALLOWLIST ?? "")
    .split(",")
    .map((s) => toE164(s.trim()))
    .filter(Boolean);
  return list.includes(e164);
}

// Plain GSM-ish text only: one special character (curly quote, en dash, emoji, accent) makes the
// whole message bill at 70 characters per segment instead of 160.
export function plainText(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/ /g, " ")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7E\n]/g, "")
    .replace(/[ ]{2,}/g, " ")
    .trim();
}

type Db = Pick<ScopedAdmin, "from" | "businessId">;

type SendParams = {
  db: Db;
  businessSlug: string;
  customerId: string;
  jobId: string | null;
  kind: TextKind;
  // Unique while pending/sent: "booking:<job>" or "reminder:<job>:<local date>". Null = no duplicate guard (invoice sends).
  dedupeKey: string | null;
  // Builds the message; `first` = this phone number has never been texted by us (adds the intro paragraph).
  build: (first: boolean) => string;
};

async function log(
  db: Db,
  row: { customer_id: string; job_id: string | null; kind: TextKind; to_phone: string | null; status: string; reason: string | null; dedupe_key?: string | null }
) {
  try {
    await db.from("text_messages").insert(row);
  } catch (err) {
    console.error("texts: could not write the text log", err);
  }
}

function skip(reason: string): TextResult {
  return { status: "skipped", reason };
}

export async function sendCustomerText(p: SendParams): Promise<TextResult> {
  try {
    if (p.businessSlug !== UINTA_SLUG) return skip("texts are off");
    const { db } = p;

    const { data: settings } = await db
      .from("settings")
      .select("texts_enabled, booking_texts, invoice_texts, reminder_texts, receipt_texts, visit_reminder_texts, change_texts")
      .maybeSingle();
    if (!settings?.texts_enabled || !settings[SWITCH[p.kind]]) return skip("texts are off");

    const { data: customer } = await db
      .from("customers")
      .select("id, phone, sms_consent, sms_opted_out_at")
      .eq("id", p.customerId)
      .maybeSingle();
    if (!customer) return skip("customer not found");

    const quiet = p.kind === "reminder" || p.kind === "visit_reminder"; // sweeps revisit the same no-consent customers daily: no log row each time
    const base = { customer_id: p.customerId, job_id: p.jobId, kind: p.kind };

    if (!customer.sms_consent || customer.sms_opted_out_at) {
      if (!quiet) await log(db, { ...base, to_phone: null, status: "skipped", reason: "no consent" });
      return skip("no consent");
    }
    if (!customer.phone) {
      if (!quiet) await log(db, { ...base, to_phone: null, status: "skipped", reason: "no phone number" });
      return skip("no phone number");
    }
    const to = toE164(customer.phone);
    if (!to) {
      await log(db, { ...base, to_phone: customer.phone, status: "skipped", reason: "invalid phone number" });
      return skip("invalid phone number");
    }
    if (!isLiveProduction() && !allowlisted(to)) {
      await log(db, { ...base, to_phone: to, status: "skipped", reason: "not on the test allowlist" });
      return skip("not on the test allowlist");
    }

    const apiKey = process.env.UINTA_ICE_QUO_API_KEY;
    const fromId = process.env.UINTA_ICE_QUO_PHONE_NUMBER_ID;
    if (!apiKey || !fromId) {
      await log(db, { ...base, to_phone: to, status: "failed", reason: "Quo is not configured" });
      return { status: "failed", reason: "Quo is not configured" };
    }

    // Claim the dedupe key BEFORE sending, so two concurrent runs can't both text.
    const { data: claimed, error: claimErr } = await db
      .from("text_messages")
      .insert({ ...base, to_phone: to, status: "pending", dedupe_key: p.dedupeKey })
      .select("id")
      .single();
    if (claimErr || !claimed) {
      if (claimErr?.code === "23505") return skip("already attempted");
      console.error("texts: could not claim the text", claimErr);
      return { status: "failed", reason: "failed (could not record the text)" };
    }
    const finish = async (status: "sent" | "failed", reason: string | null, providerId?: string) => {
      await db
        .from("text_messages")
        .update({ status, reason, provider_id: providerId ?? null })
        .eq("id", claimed.id);
    };

    const { data: introRow } = await db.from("text_phone_intros").select("phone").eq("phone", to).maybeSingle();
    const content = plainText(p.build(!introRow));

    let res: Response;
    try {
      res = await fetch(QUO_URL, {
        method: "POST",
        headers: { Authorization: apiKey, "Quo-Api-Version": QUO_API_VERSION, "Content-Type": "application/json" },
        body: JSON.stringify({ content, from: fromId, to: [to] }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const reason = err instanceof Error && err.name === "TimeoutError" ? "failed (Quo timed out)" : "failed (could not reach Quo)";
      await finish("failed", reason);
      return { status: "failed", reason };
    }

    if (res.status === 202) {
      const body = (await res.json().catch(() => null)) as { data?: { id?: string } } | null;
      await finish("sent", null, body?.data?.id);
      // The intro counts as delivered only now that Quo accepted the text.
      if (!introRow) await db.from("text_phone_intros").insert({ phone: to });
      return { status: "sent", reason: "" };
    }

    const err = (await res.json().catch(() => null)) as { title?: string; message?: string } | null;
    const title = err?.title ?? "";
    let reason: string;
    if (/A2P/i.test(title) || /not approved for A2P/i.test(err?.message ?? "") || /TFN/i.test(title)) {
      reason = "not yet approved by carriers";
    } else if (/opted out/i.test(title)) {
      reason = "customer opted out (STOP)";
      await db.from("customers").update({ sms_consent: false, sms_opted_out_at: new Date().toISOString() }).eq("id", p.customerId);
    } else {
      reason = `failed (Quo ${res.status}${title ? `: ${title}` : ""})`;
    }
    await finish("failed", reason);
    return { status: "failed", reason };
  } catch (err) {
    console.error("texts: unexpected error", err);
    return { status: "failed", reason: "failed (unexpected error)" };
  }
}

// ---- the messages ---------------------------------------------------------------------------

const STOP_SHORT = "Reply STOP to opt out.";
const INTRO =
  "We mainly text for booking confirmations, visit reminders, invoices, and receipts. If you'd rather get these by email only, reply STOP.";
const tail = (first: boolean) => (first ? INTRO : STOP_SHORT);

export function firstName(fullName: string | null | undefined): string {
  // Only a plain name-like first word is used (letters, digits, apostrophe, hyphen, underscore; max 20): the customer's
  // free text goes into a message from our number, so a URL or symbols fall back to "there".
  const n = (fullName ?? "").trim().split(/\s+/)[0];
  return n && n.length <= 20 && /^[\p{L}\p{N}'\u2019_-]+$/u.test(n) ? n : "there";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function parts(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return { y, m, d, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}
// "Tuesday, Dec 15" and "Dec 15" — read from the date string, never through a timezone.
export const longDate = (iso: string) => { const p = parts(iso); return `${DAYS[p.dow]}, ${MONTHS[p.m - 1]} ${p.d}`; };
export const shortDate = (iso: string) => { const p = parts(iso); return `${MONTHS[p.m - 1]} ${p.d}`; };

// Same content as the confirmation email: the visit, the manage/reschedule link, and the calendar invite (as a link, since a text can't carry the .ics).
export function bookingText(a: { name: string | null; visitDate: string; window: string; manageLink?: string | null; calendarLink?: string | null; first: boolean }): string {
  const links = `${a.manageLink ? ` If you ever need to reschedule, you can do that here: ${a.manageLink}` : ""}${a.calendarLink ? ` Add it to your calendar: ${a.calendarLink}` : ""}`;
  return `Hey ${firstName(a.name)}! This is Uinta Ice Co. We just got your booking for ${longDate(a.visitDate)}, arrival window ${a.window}.${links} Looking forward to working with you! ${tail(a.first)}`;
}
export function invoiceText(a: { name: string | null; visitDate: string; visitedToday: boolean; payLink: string; first: boolean }): string {
  return `Hi ${firstName(a.name)}, thanks for having us out${a.visitedToday ? " today" : ""}! Your Uinta Ice Co invoice from ${shortDate(a.visitDate)} is ready to review and pay: ${a.payLink} Questions? Just reply here. ${tail(a.first)}`;
}
// Same content as the "your visit was rescheduled / we've updated your appointment / your visit has been moved" emails (no price, ever).
// Paragraphs: what changed, the calendar invite as a link, and an optional "if you need to change it" reschedule link.
export function rescheduleText(a: {
  variant: "rescheduled" | "owner_rescheduled" | "cluster_matched";
  name: string | null;
  visitDate: string;
  window: string;
  address: string;
  manageLink: string | null;
  calendarLink: string | null;
  first: boolean;
}): string {
  const hi = `Hi ${firstName(a.name)},`;
  const when = `${longDate(a.visitDate)}, arrival window ${a.window}, at ${clip(a.address, 90)}`;
  const head =
    a.variant === "owner_rescheduled"
      ? `${hi} this is Uinta Ice Co. We've updated your appointment: ${when}.`
      : a.variant === "cluster_matched"
        ? `${hi} your Uinta Ice Co visit has been moved - thanks for helping us out! Your new time: ${when}.`
        : `${hi} your Uinta Ice Co visit has been rescheduled: ${when}.`;
  const change = a.variant === "owner_rescheduled" ? "If that time doesn't work for you, you can pick another one here" : "If you need to change it again, you can reschedule here";
  return [
    head,
    ...(a.calendarLink ? [`Add it to your calendar: ${a.calendarLink}`] : []),
    ...(a.manageLink ? [`${change}: ${a.manageLink}`] : []),
    tail(a.first),
  ].join("\n\n");
}

// Says what was cancelled and what happens next. Never mentions the card on file (owner rule: pointless to the customer).
export function cancellationText(a: { name: string | null; visitDate: string; window: string; planCancelled: boolean; first: boolean }): string {
  const next = a.planCancelled
    ? "We've also stopped your recurring service. You're always welcome back - just reply here if you'd like to start again."
    : "Your regular service is still active, so we'll schedule your next visit as usual.";
  return [`Hi ${firstName(a.name)}, your Uinta Ice Co visit on ${longDate(a.visitDate)} (arrival window ${a.window}) has been cancelled.`, next, tail(a.first)].join("\n\n");
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}...` : s);

// The payment receipt, same content as the receipt email except: NO text ever states a price or amount, no receipt number, and no
// reschedule link (that comes with the 7-day and 24-hour visit reminders). Laid out as separate paragraphs: the thanks and next visit,
// the calendar invite as a link, the review ask.
export function receiptText(a: {
  name: string | null;
  visitDate: string;
  isFeeCharge: boolean;
  next: { whenDisplay: string; calendarLink: string | null } | null;
  reviewUrl: string | null;
  first: boolean;
}): string {
  const hi = `Hi ${firstName(a.name)},`;
  if (a.isFeeCharge) {
    return `${hi} we received your payment for the missed-appointment fee on ${shortDate(a.visitDate)}. Questions? Just reply here. ${tail(a.first)}`;
  }
  const nextPart = a.next ? `Your next visit is ${a.next.whenDisplay}.` : "We'll be in touch to schedule your next visit.";
  const blocks = [
    `${hi} thank you! We received your payment for your ${shortDate(a.visitDate)} cleaning. ${nextPart}`,
    ...(a.next?.calendarLink ? [`Add it to your calendar: ${a.next.calendarLink}`] : []),
    ...(a.reviewUrl ? [`If we did a good job, a quick Google review helps a lot: ${a.reviewUrl}`] : []),
    tail(a.first),
  ];
  return blocks.join("\n\n");
}

// The pre-visit reminder, same content as the reminder emails (30-day is annual service only).
export function visitReminderText(a: {
  kind: "30day" | "7day" | "24hr";
  name: string | null;
  visitDate: string;
  window: string;
  address: string;
  manageLink: string;
  card: { label: string; link: string } | null;
  first: boolean;
}): string {
  const headline =
    a.kind === "30day" ? "your annual Uinta Ice Co cleaning is coming up in about a month" : a.kind === "7day" ? "your Uinta Ice Co cleaning is coming up next week" : "your Uinta Ice Co cleaning is tomorrow";
  const card = a.card ? ` The card we have on file (${a.card.label.replace(/•+/g, "ending")}) expires before this visit. Update it: ${a.card.link}` : "";
  return `Hi ${firstName(a.name)}, ${headline}: ${longDate(a.visitDate)}, arrival window ${a.window}, at ${clip(a.address, 90)}. ${a.kind === "30day" ? "If you need to make any changes, you can manage the visit here" : "If you need to reschedule, you can do that here"}: ${a.manageLink}${card} ${tail(a.first)}`;
}

export function reminderText(a: { name: string | null; visitDate: string; payLink: string; first: boolean }): string {
  return `Hi ${firstName(a.name)}, a friendly reminder that your Uinta Ice Co invoice from ${shortDate(a.visitDate)} is still open: ${a.payLink} Questions? Just reply here. ${tail(a.first)}`;
}
