import { businessDb, getBusiness } from "@/lib/tenant/business";
import { syncCustomerQuietly } from "@/lib/quo/contacts";
import { normalizePhone } from "@/lib/contactValidation";

// Keeps the customer's Quo contact in step (Uinta only; production only; never throws or blocks the booking).
export async function syncCustomerContact(customerId: string): Promise<void> {
  try {
    await syncCustomerQuietly(businessDb(), (await getBusiness()).slug, customerId);
  } catch {
    /* the Quo sync never blocks a booking */
  }
}

export type ImportedCustomer = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  stripe_customer_id: string | null;
  payment_display: string | null;
  service_agreement_accepted_at: string | null;
  service_agreement_version: string | null;
};

// Resolve the customer behind a payment_setup_token (spec §6 — the imported-
// customer payment page). Returns null for an unknown or expired token; the
// caller shows a friendly "link expired" page, never a raw error.
export async function findCustomerByPaymentSetupToken(
  token: string
): Promise<ImportedCustomer | null> {
  if (!token || token.length < 16) return null;

  const supabase = businessDb();
  const { data, error } = await supabase
    .from("customers")
    .select(
      "id, full_name, email, phone, stripe_customer_id, payment_display, payment_mode, payment_setup_token_expires_at, service_agreement_accepted_at, service_agreement_version"
    )
    .eq("payment_setup_token", token)
    .maybeSingle();

  if (error || !data) return null;
  // One-time-payment-link customers never save a card, so a card-setup token
  // is never valid for them (the field app also clears it when switching mode).
  if (data.payment_mode === "one_time_link") return null;

  const expiresAt = data.payment_setup_token_expires_at as string | null;
  if (expiresAt && new Date(expiresAt).getTime() < Date.now()) return null;

  return {
    id: data.id,
    full_name: data.full_name,
    email: data.email,
    phone: data.phone,
    stripe_customer_id: data.stripe_customer_id,
    payment_display: data.payment_display,
    service_agreement_accepted_at: data.service_agreement_accepted_at,
    service_agreement_version: data.service_agreement_version,
  };
}

// normalizePhone lives in lib/contactValidation.ts (shared with the booking form).
export { normalizePhone };

export type MatchedCustomer = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  stripe_customer_id: string | null;
  default_payment_method_id: string | null;
  default_payment_method_type: string | null;
  payment_display: string | null;
  service_agreement_accepted_at: string | null;
  service_agreement_version: string | null;
  grandfathered_price_cents: number | null;
  archived_at: string | null;
  heard_about_source: string | null;
  payment_mode: string | null;
  source: string | null;
};

const MATCH_COLS =
  "id, full_name, email, phone, stripe_customer_id, default_payment_method_id, " +
  "default_payment_method_type, payment_display, service_agreement_accepted_at, " +
  "service_agreement_version, grandfathered_price_cents, archived_at, heard_about_source, payment_mode, source";

// ILIKE treats %, _, and \ as pattern metacharacters — escaping them makes a
// raw string behave as an exact (case-insensitive) match instead of a
// wildcard pattern. Without this, submitting e.g. "%" as an email would match
// an arbitrary customer row with zero knowledge of any real customer's
// details — a real concern now that a match drives grandfathered_price_cents,
// a real monetary value, not just UX conveniences like agreement-gating.
function escapeIlike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

// Repeat-customer match (spec §1.4): by email OR phone, no extra verification.
// Two targeted queries rather than a PostgREST .or() so an email with a "+" in
// it can't break the filter grammar. Email match wins if both hit.
export async function matchCustomerByEmailOrPhone(
  email: string,
  phone: string | null | undefined
): Promise<MatchedCustomer | null> {
  const supabase = businessDb();

  const trimmedEmail = email.trim();
  if (trimmedEmail) {
    const { data, error } = await supabase
      .from("customers")
      .select(MATCH_COLS)
      .ilike("email", escapeIlike(trimmedEmail))
      .limit(1);
    // A select error here (e.g. a MATCH_COLS column the shared schema doesn't
    // have yet) would otherwise look identical to "no match" and silently treat
    // every returning customer as brand-new — fail loud instead.
    if (error) throw new Error(`customer match by email failed: ${error.message}`);
    if (data && data[0]) return data[0] as unknown as MatchedCustomer;
  }

  const digits = normalizePhone(phone);
  if (digits) {
    const { data, error } = await supabase
      .from("customers")
      .select(MATCH_COLS)
      .eq("phone", digits)
      .limit(1);
    if (error) throw new Error(`customer match by phone failed: ${error.message}`);
    if (data && data[0]) return data[0] as unknown as MatchedCustomer;
  }

  return null;
}

// Match a repeat customer, or create a fresh row. Shared by the booking flow,
// the lead paths, and the contact form so "match by email OR phone" is
// implemented once.
export async function matchOrCreateCustomer(
  input: { fullName?: string; email: string; phone?: string },
  source: "booking" | "contact_form",
  extra?: { stripeCustomerId?: string | null }
): Promise<{ id: string; matched: MatchedCustomer | null }> {
  const matched = await matchCustomerByEmailOrPhone(input.email, input.phone);
  if (matched) return { id: matched.id, matched };

  const supabase = businessDb();
  const { data, error } = await supabase
    .from("customers")
    .insert({
      full_name: (input.fullName ?? "").trim() || null,
      email: input.email.trim() || null,
      phone: normalizePhone(input.phone) ?? ((input.phone ?? "").trim() || null),
      source,
      ...(extra?.stripeCustomerId ? { stripe_customer_id: extra.stripeCustomerId } : {}),
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`create customer failed: ${error?.message}`);
  return { id: (data as { id: string }).id, matched: null };
}

export type AgreementCustomer = {
  id: string;
  full_name: string | null;
  service_agreement_version: string | null;
  payment_mode: "card_on_file" | "one_time_link";
};

// Resolve the customer behind an agreement_token (the agreement-only page used
// by one-time-payment-link customers, who have no card step to sign in).
// Unknown / expired tokens and customers who are NOT one-time-link return null;
// the caller shows a calm "link isn't valid" page.
export async function findCustomerByAgreementToken(token: string): Promise<AgreementCustomer | null> {
  if (!token || token.length < 16) return null;
  const { data, error } = await businessDb()
    .from("customers")
    .select("id, full_name, payment_mode, service_agreement_version, agreement_token_expires_at")
    .eq("agreement_token", token)
    .maybeSingle();
  if (error || !data) return null;
  const expiresAt = data.agreement_token_expires_at as string | null;
  if (expiresAt && new Date(expiresAt).getTime() < Date.now()) return null;
  return {
    id: data.id,
    full_name: data.full_name,
    service_agreement_version: data.service_agreement_version,
    payment_mode: data.payment_mode === "one_time_link" ? "one_time_link" : "card_on_file",
  };
}
