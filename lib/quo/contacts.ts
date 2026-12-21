// Keeps Uinta customers in sync with Quo contacts, so Quo (and Sona) recognise an existing customer instead of treating
// them as a new lead.
//
// !! THIS FILE IS A COPY. It lives identically in uinta-field-app/lib/quo/contacts.ts and uinta-booking-app/lib/quo/contacts.ts
// !! (the two apps share no code). Change both, and keep lib/texts/quo.ts (also a copy) in sync with it.
//
// Rules, from the owner:
//  - Uinta only, and only with UINTA_ICE_QUO_API_KEY. Any other business is refused.
//  - A contact is "ours" only if THIS sync created it (source = CONTACT_SOURCE and externalId = the customer id). Those we keep
//    in step (name, role, phone, email). A contact that already existed in Quo (e.g. synced from the owner's phone) is only
//    LINKED (customers.quo_contact_id) and gets missing phone/email properties added: never renamed, overwritten or deleted.
//  - Only real clients sync: inquiry-only rows (contact form, chat, "saw open times", out of area) are skipped, so Sona keeps
//    treating those people as new leads. A client = added by the owner (source manual/import/backlog), OR has a job, OR has a
//    property that is not a lead property (lead property = pending + source booking/contact_form; lib/clientCustomers.ts).
//  - Writes only happen on production (QUO_LIVE=true) or when QUO_CONTACTS_ALLOW_WRITE=true is set on purpose.
//    Reads (the dry run) are always allowed.
//  - Creating a contact is two+ calls (the contact, then phone/email properties). If a property call fails the contact still
//    exists; the next sync finds it again by source + externalId and adds what's missing, so there are never duplicates.
//  - NEVER throws, never logs full phone numbers, emails, names, or the API key.
//
// Relative imports only: it can be bundled into Netlify functions, which can't resolve "@/".
import type { ScopedAdmin } from "../tenant/scoped";
import { toE164 } from "../texts/quo";

const BASE = "https://api.quo.com";
const VERSION = "2026-03-30";
export const CONTACT_SOURCE = "uinta-field-app";
const UINTA_SLUG = "uinta";
const PHONE_LABEL = "Mobile";
const EMAIL_LABEL = "Email";
const ROLE_ACTIVE = "Customer";
const ROLE_ARCHIVED = "Former customer";
const MIN_GAP_MS = 150; // ~6 requests/second, under Quo's 10/second per key
const MAX_TRIES = 5;
const TIMEOUT_MS = 10_000;

type Db = Pick<ScopedAdmin, "from" | "businessId">;

export type ContactAction = "created" | "linked" | "updated" | "unchanged" | "skipped" | "failed";
export type ContactOutcome = {
  action: ContactAction;
  reason: string;
  quoContactId: string | null;
  // What would be / was added or changed (names only: "name", "role", "phone", "email").
  changes: string[];
};

type QuoProp = { id: string; type: string; name?: string | null; value?: unknown };
type QuoContact = {
  id: string;
  externalId?: string | null;
  source?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  role?: string | null;
  createdAt?: string;
  properties?: QuoProp[];
};

export function writesAllowed(): boolean {
  return process.env.QUO_LIVE === "true" || process.env.QUO_CONTACTS_ALLOW_WRITE === "true";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let nextSlot = 0;
async function pace() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + MIN_GAP_MS;
  if (at > now) await sleep(at - now);
}

class QuoError extends Error {
  constructor(public status: number, what: string) {
    super(`Quo ${what} -> ${status}`);
  }
}

// One call to Quo with pacing, a timeout, and exponential backoff + jitter on 429 / 5xx / network errors.
// Returns the status and parsed JSON; 4xx other than 429 are returned (not thrown) so callers can treat 404/409 specially.
// Quo's JSON is untyped here; callers read only the fields they check.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function quo(method: string, path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; json: any }> {
  const key = process.env.UINTA_ICE_QUO_API_KEY;
  if (!key) throw new QuoError(0, "is not configured");
  const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : "";
  const what = `${method} ${path.replace(/\/[0-9a-f]{12,}/gi, "/:id")}`; // never include the query (it can hold a phone number)
  let lastStatus = 0;
  for (let i = 0; i < MAX_TRIES; i++) {
    await pace();
    try {
      const res = await fetch(`${BASE}${path}${qs}`, {
        method,
        headers: { Authorization: key, "Quo-Api-Version": VERSION, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      lastStatus = res.status;
      if (res.status !== 429 && res.status < 500) {
        const json = res.status === 204 ? null : await res.json().catch(() => null);
        return { status: res.status, json };
      }
    } catch {
      lastStatus = 0;
    }
    await sleep(Math.min(8000, 400 * 2 ** i) + Math.random() * 250);
  }
  throw new QuoError(lastStatus, what);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function must(r: { status: number; json: any }, what: string, ok: number[] = [200, 201, 204]) {
  if (!ok.includes(r.status)) throw new QuoError(r.status, what);
  return r.json;
}

export function splitName(full: string | null | undefined): { firstName: string; lastName: string | null } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: "Customer", lastName: null };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") || null };
}

const cleanEmail = (e: string | null | undefined) => {
  const v = (e ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
};

async function listProps(contactId: string): Promise<QuoProp[]> {
  const out: QuoProp[] = [];
  let after: string | null = null;
  for (let page = 0; page < 20; page++) {
    const r = await quo("GET", `/contacts/${contactId}/properties`, { query: { limit: "50", ...(after ? { after } : {}) } });
    const j = must(r, "list properties", [200]);
    out.push(...((j?.data ?? []) as QuoProp[]));
    after = j?.nextCursor ?? null;
    if (!after) break;
  }
  return out;
}

async function findByExternalId(customerId: string): Promise<QuoContact | null> {
  const r = await quo("GET", "/contacts", { query: { source: CONTACT_SOURCE, externalId: customerId, limit: "10" } });
  const j = must(r, "list contacts", [200]);
  return ((j?.data ?? []) as QuoContact[])[0] ?? null;
}

async function findByPhone(phone: string): Promise<QuoContact | null> {
  const r = await quo("GET", "/contacts/search", { query: { phoneNumber: phone, include: "properties" } });
  const j = must(r, "search contacts", [200]);
  const hits = (j?.data ?? []) as QuoContact[];
  if (!hits.length) return null;
  // Prefer a contact this sync created, else the oldest.
  return (
    hits.find((h) => h.source === CONTACT_SOURCE) ??
    [...hits].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))[0]
  );
}

const sameEmail = (v: unknown, email: string) => typeof v === "string" && v.trim().toLowerCase() === email;
const samePhone = (v: unknown, phone: string) => typeof v === "string" && toE164(v) === phone;

// The name given to a customer row made for an unknown caller/texter (source 'quo_inbound') until a real name is learned.
export const PLACEHOLDER_NAME = "Unknown caller";
export const isPlaceholderName = (n: string | null | undefined) => (n ?? "").trim().toLowerCase() === PLACEHOLDER_NAME.toLowerCase();

async function isClient(db: Db, c: { id: string; source: string | null; full_name: string | null }): Promise<boolean> {
  if (c.source === "quo_inbound") {
    // Made by the Quo webhook for someone who called/texted: NOT a client until they book (a job or a non-lead property, tested
    // below). Having a name does not make them one: the name is whatever the model pulled from a text, and can be wrong.
  } else if (c.source && c.source !== "booking" && c.source !== "contact_form") return true;
  const { data, error } = await db.from("properties").select("plan_status, source, jobs(id)").eq("customer_id", c.id);
  if (error) throw new Error("could not read the customer's properties");
  return ((data ?? []) as unknown as { plan_status: string; source: string; jobs: { id: string }[] | null }[]).some(
    (x) => (x.jobs ?? []).length > 0 || !(x.plan_status === "pending" && (x.source === "booking" || x.source === "contact_form"))
  );
}

type Cust = { source: string | null; id: string; full_name: string | null; email: string | null; phone: string | null; archived_at: string | null; quo_contact_id: string | null };

export type SyncParams = {
  db: Db;
  businessSlug: string;
  customerId: string;
  // Report what would happen; make no writes to Quo or Supabase.
  dryRun?: boolean;
  // Backfill only: phone -> contact id already used earlier in this run (customers sharing a phone share one contact).
  phoneToContact?: Map<string, string>;
};

export async function syncCustomerToQuo(p: SyncParams): Promise<ContactOutcome> {
  const out = (action: ContactAction, reason: string, quoContactId: string | null = null, changes: string[] = []): ContactOutcome => ({ action, reason, quoContactId, changes });
  try {
    if (p.businessSlug !== UINTA_SLUG) return out("skipped", "not Uinta");
    if (!p.dryRun && !writesAllowed()) return out("skipped", "writes to Quo are not allowed in this environment");
    if (!process.env.UINTA_ICE_QUO_API_KEY) return out("failed", "Quo is not configured");

    let { data: c, error: cErr } = await p.db
      .from("customers")
      .select("id, source, full_name, email, phone, archived_at, quo_contact_id")
      .eq("id", p.customerId)
      .maybeSingle();
    // A dry run can run before migration 051 reaches production: no quo_contact_id column yet, so nothing is linked yet.
    if (cErr && p.dryRun && cErr.code === "42703") {
      ({ data: c, error: cErr } = await p.db.from("customers").select("id, source, full_name, email, phone, archived_at").eq("id", p.customerId).maybeSingle());
    }
    if (cErr) return out("failed", "could not read the customer");
    if (!c) return out("skipped", "customer not found");
    const cust = { quo_contact_id: null, ...(c as object) } as Cust;

    if (!(await isClient(p.db, cust))) return out("skipped", "inquiry only (not a client yet)");

    const phone = toE164(cust.phone);
    const email = cleanEmail(cust.email);
    if (!phone && !cust.quo_contact_id) return out("skipped", cust.phone?.trim() ? "invalid phone" : "no phone");

    const { firstName, lastName } = splitName(cust.full_name);
    const role = cust.archived_at ? ROLE_ARCHIVED : ROLE_ACTIVE;
    const mine = (k: QuoContact) => k.source === CONTACT_SOURCE && k.externalId === cust.id;

    // ---- find the contact ------------------------------------------------------------------
    let contact: QuoContact | null = null;
    if (cust.quo_contact_id) {
      const r = await quo("GET", `/contacts/${cust.quo_contact_id}`);
      if (r.status === 200) contact = r.json?.data ?? null;
      else if (r.status !== 404) must(r, "get contact", [200]); // 404 = deleted in Quo: look again below
    }
    if (!contact) contact = await findByExternalId(cust.id);
    if (!contact && phone) {
      const shared = p.phoneToContact?.get(phone);
      if (shared) {
        const r = await quo("GET", `/contacts/${shared}`);
        if (r.status === 200) contact = r.json?.data ?? null;
      }
    }
    if (!contact && phone) contact = await findByPhone(phone);

    // ---- no contact yet: create ------------------------------------------------------------
    if (!contact) {
      if (!phone) return out("skipped", "no phone");
      const changes = ["contact", "phone", ...(email ? ["email"] : [])];
      if (p.dryRun) return out("created", "would create", null, changes);
      const r = await quo("POST", "/contacts", { body: { firstName, lastName, role, source: CONTACT_SOURCE, externalId: cust.id } });
      if (r.status === 409) contact = await findByExternalId(cust.id);
      else contact = must(r, "create contact", [201])?.data ?? null;
      if (!contact) return out("failed", "could not create the contact");
      // Remember the link BEFORE the property calls, so a failure after this point is picked up by the next run.
      await p.db.from("customers").update({ quo_contact_id: contact.id }).eq("id", cust.id);
      try {
        must(await quo("POST", `/contacts/${contact.id}/properties`, { body: { type: "phone-number", name: PHONE_LABEL, value: phone } }), "add phone", [200, 201]);
        if (email) must(await quo("POST", `/contacts/${contact.id}/properties`, { body: { type: "email", name: EMAIL_LABEL, value: email } }), "add email", [200, 201]);
      } catch (err) {
        console.error(`quo contacts: contact ${contact.id} created but a property is missing; the next sync will add it:`, err instanceof Error ? err.message : "error");
        return out("failed", "contact created but phone/email not added yet", contact.id, changes);
      }
      return out("created", "", contact.id, changes);
    }

    // ---- contact exists: link / update --------------------------------------------------------
    const ours = mine(contact);
    const newlyLinked = cust.quo_contact_id !== contact.id;
    const changes: string[] = [];

    if (ours) {
      if ((contact.firstName ?? "") !== firstName || (contact.lastName ?? null) !== lastName) changes.push("name");
      if ((contact.role ?? "") !== role) changes.push("role");
    }

    const props = contact.properties ?? (await listProps(contact.id));
    const phoneProps = props.filter((x) => x.type === "phone-number");
    const emailProps = props.filter((x) => x.type === "email");
    let phoneFix: { kind: "add" } | { kind: "edit"; id: string } | null = null;
    let emailFix: { kind: "add" } | { kind: "edit"; id: string } | null = null;
    if (phone && !phoneProps.some((x) => samePhone(x.value, phone))) {
      // On a contact we made, a changed number edits the number we added; otherwise it's added next to what's there.
      const mineProp = ours ? phoneProps.find((x) => x.name === PHONE_LABEL) : undefined;
      phoneFix = mineProp ? { kind: "edit", id: mineProp.id } : { kind: "add" };
      changes.push("phone");
    }
    if (email && !emailProps.some((x) => sameEmail(x.value, email))) {
      const mineProp = ours ? emailProps.find((x) => x.name === EMAIL_LABEL) : undefined;
      emailFix = mineProp ? { kind: "edit", id: mineProp.id } : { kind: "add" };
      changes.push("email");
    }

    const action: ContactAction = newlyLinked && !ours ? "linked" : changes.length ? "updated" : "unchanged";
    const reason = newlyLinked && !ours ? "existing Quo contact" : "";
    if (p.dryRun) return out(action, reason ? `would link (${reason})` : changes.length ? "would update" : "", contact.id, changes);

    if (newlyLinked) await p.db.from("customers").update({ quo_contact_id: contact.id }).eq("id", cust.id);
    if (p.phoneToContact && phone) p.phoneToContact.set(phone, contact.id);

    try {
      if (ours && (changes.includes("name") || changes.includes("role"))) {
        // Sends every field this sync owns, so it's right whether Quo's PATCH merges or replaces.
        must(await quo("PATCH", `/contacts/${contact.id}`, { body: { firstName, lastName, role, source: CONTACT_SOURCE, externalId: cust.id } }), "update contact", [200]);
      }
      if (phone && phoneFix) {
        const r = phoneFix.kind === "edit"
          ? await quo("PATCH", `/contacts/${contact.id}/properties/${phoneFix.id}`, { body: { value: phone } })
          : await quo("POST", `/contacts/${contact.id}/properties`, { body: { type: "phone-number", name: PHONE_LABEL, value: phone } });
        must(r, "save phone", [200, 201]);
      }
      if (email && emailFix) {
        const r = emailFix.kind === "edit"
          ? await quo("PATCH", `/contacts/${contact.id}/properties/${emailFix.id}`, { body: { value: email } })
          : await quo("POST", `/contacts/${contact.id}/properties`, { body: { type: "email", name: EMAIL_LABEL, value: email } });
        must(r, "save email", [200, 201]);
      }
    } catch (err) {
      console.error(`quo contacts: could not finish updating contact ${contact.id}:`, err instanceof Error ? err.message : "error");
      return out("failed", "contact found but an update did not finish", contact.id, changes);
    }
    return out(action, reason, contact.id, changes);
  } catch (err) {
    console.error("quo contacts: unexpected error:", err instanceof Error ? err.message : "error");
    return out("failed", err instanceof Error ? err.message : "unexpected error");
  }
}

// For the app's save paths: sync one customer without ever blocking or failing the save. Capped at 8 s; if it's cut short
// the contact is simply picked up (by source + externalId) the next time that customer is synced or the backfill runs.
export async function syncCustomerQuietly(db: Db, businessSlug: string, customerId: string): Promise<void> {
  try {
    if (businessSlug !== UINTA_SLUG || !writesAllowed()) return;
    await Promise.race([syncCustomerToQuo({ db, businessSlug, customerId }), sleep(8000)]);
  } catch (err) {
    console.error("quo contacts: sync failed:", err instanceof Error ? err.message : "error");
  }
}
