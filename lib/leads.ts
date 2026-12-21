import { businessDb } from "@/lib/tenant/business";
import { matchOrCreateCustomer, normalizePhone, type MatchedCustomer } from "@/lib/customers";
import { sendLeadAlert } from "@/lib/email/leadAlert";
import { recordLead } from "@/lib/leadRecord";
import { sameAddress } from "@/lib/addressMatch";
import { findCustomerProperty } from "@/lib/propertyReuse";
import { parseAdAttribution } from "@/lib/adAttribution";

// Saves the ad tags on a lead's customer, once: only when none are stored yet, so a later visit never
// overwrites the first click. Best effort (logged, never thrown): tags are not worth losing a lead over.
export async function saveLeadAdAttribution(customerId: string, raw: unknown): Promise<void> {
  const tags = parseAdAttribution(raw);
  if (!tags) return;
  try {
    const { error } = await businessDb()
      .from("customers")
      .update({ ad_attribution: tags })
      .eq("id", customerId)
      .is("ad_attribution", null);
    if (error) console.error("could not save lead ad attribution", error.message);
  } catch (err) {
    console.error("could not save lead ad attribution", err);
  }
}

export type LeadDetails = {
  fullName: string;
  email: string;
  phone: string;
  address: string;
  iceMakerBrand: string;
  iceMakerModel: string;
};

export type LeadFlags = {
  out_of_service_area?: boolean;
  needs_followup?: boolean;
};

// Save a booking that couldn't be completed as a lead on Project A's dashboard
// (spec §1.3). Used for the out-of-area and no-availability dead ends — NOT
// geocode_failed (that falls through to the contact form only if the person
// actually submits it). Best-effort dedupe on (customer, exact address).
export async function saveFlaggedLead(
  details: LeadDetails,
  coords: { lat: number; lng: number; city?: string | null } | null,
  flags: LeadFlags,
  adAttribution?: unknown
): Promise<{ customerId: string; propertyId: string }> {
  const supabase = businessDb();

  const { id: customerId, matched } = await matchOrCreateCustomer(
    { fullName: details.fullName, email: details.email, phone: details.phone },
    "booking"
  );

  const propertyPatch = {
    ice_maker_brand: details.iceMakerBrand || null,
    ice_maker_model: details.iceMakerModel || null,
    latitude: coords?.lat ?? null,
    longitude: coords?.lng ?? null,
    city: coords?.city ?? null,
    geocoded_at: coords ? new Date().toISOString() : null,
    geocode_failed: !coords,
    out_of_service_area: flags.out_of_service_area ?? false,
    needs_followup: flags.needs_followup ?? false,
  };

  // Tags first, so they are kept even when this repeats an address the customer already has (guarded: never overwrites).
  await saveLeadAdAttribution(customerId, adAttribution);

  // Normalized match (St/Street, case, punctuation; a different unit never matches).
  const existingRow = await findCustomerProperty(customerId, details.address, coords ? { lat: coords.lat, lng: coords.lng } : null);

  if (existingRow) {
    const { id: propertyId, notes } = existingRow;
    // A dead end now describes this property, so drop a stale "saw open times"
    // marker (keeping any text the owner added after it).
    const { error } = await supabase
      .from("properties")
      .update({ ...propertyPatch, notes: stripSawTimesNote(notes) })
      .eq("id", propertyId);
    if (error) throw new Error(`lead: update property failed: ${error.message}`);
    return { customerId, propertyId };
  }

  const { data: property, error } = await supabase
    .from("properties")
    .insert({
      customer_id: customerId,
      address: details.address,
      source: "booking",
      // 'pending', not the 'active' default: a lead is not a paying plan, so it
      // must stay out of the field app's MRR / active-client counts.
      plan_status: "pending",
      ...propertyPatch,
    })
    .select("id")
    .single();
  if (error || !property) throw new Error(`lead: create property failed: ${error?.message}`);

  // Record the lead and alert the owner, for a NEW dead-end lead only; a repeat
  // at a known address (the update branch above) is not recorded again.
  const propertyId = (property as { id: string }).id;
  const channel = flags.out_of_service_area ? "booking_out_of_area" : "booking_no_availability";
  const leadId = await recordLead({ channel, customerId, propertyId });
  await sendLeadAlert({
    channel,
    leadId,
    existingCustomer: () => isRealCustomer(matched),
    customerId,
    name: details.fullName,
    email: details.email,
    phone: details.phone,
    address: details.address,
    city: coords?.city ?? null,
  });

  return { customerId, propertyId };
}

// ---- in-area "saw times, didn't book" leads ------------------------------
//
// Saved when availability returns open times. NO schema change: the lead is a
// property with plan_status 'pending' (excluded from MRR / active counts and
// never auto-scheduled — scheduleNextRecurring requires 'active'. The field app
// also uses 'pending' for backlog properties and shows it as "Awaiting first
// payment"; handleJobCharged flips pending -> active on the first successful
// charge, which is the intended path if the owner turns a lead into a customer
// from the field app),
// needs_followup true (the field app's follow-up list) and a human-readable
// marker in notes. There is no automatic outreach: nothing here emails, texts,
// or charges anyone, and every reminder / invoice / clustering automation keys
// on jobs.
//
// SAW_TIMES_NOTE doubles as the conversion key: createBookingRecord turns a
// property whose notes START WITH it (so an owner appending a follow-up note
// doesn't break it), still pending, with no jobs, into the normal booked
// property instead of inserting a duplicate. A dedicated column would be the
// sturdier key, but the shared schema is owned by the field app.
export const SAW_TIMES_NOTE = "Saw open times online but didn't book.";

// What an owner's own text becomes once the marker is stripped off the front.
export function stripSawTimesNote(notes: string | null | undefined): string | null {
  if (!notes || !notes.startsWith(SAW_TIMES_NOTE)) return notes ?? null;
  return notes.slice(SAW_TIMES_NOTE.length).trim() || null;
}

const LEAD_CAPTURE_TIMEOUT_MS = 1500;
// One bare lead record can't be fed an unbounded pile of addresses.
const MAX_LEAD_PROPERTIES_PER_CUSTOMER = 3;

type LeadProperty = {
  address: string;
  notes: string | null;
  needs_followup: boolean;
  out_of_service_area: boolean;
  jobs: { id: string }[] | null;
};

// One round trip: is this matched customer a real one, and if it is a bare lead,
// what lead properties does it already hold? Leads must never touch real
// customers' records.
export async function readLeadState(
  matched: MatchedCustomer,
  // The booking flow's payment step writes stripe_customer_id onto a matched
  // lead's row BEFORE the booking exists, so for "has this person ever actually
  // booked?" (the how-did-you-hear question) a Stripe id alone proves nothing.
  opts?: { ignoreStripeId?: boolean }
): Promise<{ real: true } | { real: false; addresses: string[] }> {
  if (matched.archived_at) return { real: true }; // the owner archived them on purpose
  if (
    matched.default_payment_method_id ||
    (matched.stripe_customer_id && !opts?.ignoreStripeId) ||
    matched.service_agreement_accepted_at
  ) {
    return { real: true };
  }
  const { data, error } = await businessDb()
    .from("customers")
    .select("source, properties(address, notes, needs_followup, out_of_service_area, jobs(id))")
    .eq("id", matched.id)
    .maybeSingle();
  if (error) throw new Error(`lead: read customer failed: ${error.message}`);
  const row = data as unknown as { source: string; properties: LeadProperty[] | null } | null;
  if (!row) return { real: true };
  // Only customers that came in through the booking site, the contact form or an inbound call/text (Quo) can be bare
  // leads; anything the owner created or imported is a real record.
  if (row.source !== "booking" && row.source !== "contact_form" && row.source !== "quo_inbound") return { real: true };
  const props = row.properties ?? [];
  // A property that is neither flagged nor carrying our marker (the owner may
  // have cleared the follow-up flag on a lead) is a real one, and so is any job.
  const isLead = (p: LeadProperty) =>
    p.needs_followup || p.out_of_service_area || (p.notes ?? "").startsWith(SAW_TIMES_NOTE);
  if (props.some((p) => !isLead(p))) return { real: true };
  if (props.some((p) => (p.jobs ?? []).length > 0)) return { real: true };
  return { real: false, addresses: props.map((p) => p.address) };
}

// True when a matched customer is a real one (paying, agreed, or archived), as
// opposed to a bare lead or no match. Used only to word the owner alert, so any
// error reads as "not a customer" rather than affecting the lead save.
export async function isRealCustomer(matched: MatchedCustomer | null): Promise<boolean> {
  if (!matched) return false;
  try {
    // ignoreStripeId: the payment step stamps a Stripe id on a lead before any
    // booking exists, so it alone doesn't make someone a customer.
    return (await readLeadState(matched, { ignoreStripeId: true })).real;
  } catch {
    return false;
  }
}

// Returns true only when THIS call saved a new lead row, false when nothing was
// saved (already there, real customer, capped, or over budget).
async function captureInAreaLead(
  details: LeadDetails,
  coords: { lat: number; lng: number; city?: string | null },
  serviceType: "residential" | "commercial",
  matched: MatchedCustomer | null,
  allowWrite: () => boolean,
  adAttribution?: unknown
): Promise<boolean> {
  let customerId = "";
  let createdCustomer = false;

  if (matched) {
    const state = await readLeadState(matched);
    // Existing real customers are never touched. A returning customer
    // re-entering their own address must not get a flag or a second property.
    if (state.real) return false;
    // Insert-only: a second submit (or any property already at this address)
    // leaves the record exactly as it is.
    if (state.addresses.some((a) => sameAddress(a, details.address))) return false;
    if (state.addresses.length >= MAX_LEAD_PROPERTIES_PER_CUSTOMER) return false;
    customerId = matched.id;
  }

  // Spend the per-IP budget only when a write is really about to happen.
  if (!allowWrite()) return false;

  const supabase = businessDb();
  if (!matched) {
    const { data, error } = await supabase
      .from("customers")
      .insert({
        full_name: details.fullName.trim() || null,
        email: details.email.trim() || null,
        phone: normalizePhone(details.phone) ?? (details.phone.trim() || null),
        source: "booking",
      })
      .select("id")
      .single();
    if (error || !data) throw new Error(`lead: create customer failed: ${error?.message}`);
    customerId = (data as { id: string }).id;
    createdCustomer = true;
  }

  const { data: inserted, error } = await supabase.from("properties").insert({
    customer_id: customerId,
    address: details.address,
    source: "booking",
    latitude: coords.lat,
    longitude: coords.lng,
    city: coords.city ?? null,
    geocoded_at: new Date().toISOString(),
    geocode_failed: false,
    ice_maker_brand: details.iceMakerBrand || null,
    ice_maker_model: details.iceMakerModel || null,
    service_type: serviceType,
    plan_status: "pending",
    needs_followup: true,
    notes: SAW_TIMES_NOTE,
  }).select("id").single();
  if (error) {
    // Don't leave a bare customer behind that we just created for this lead.
    if (createdCustomer) {
      await supabase.from("customers").delete().eq("id", customerId);
    }
    throw new Error(`lead: create property failed: ${error.message}`);
  }

  // Record the lead, then alert the owner. The alert is sent via after() inside
  // a request; its 300 ms cap only matters in the non-request fallback, inside
  // this 1.5s best-effort window.
  await saveLeadAdAttribution(customerId, adAttribution);
  const leadId = await recordLead({
    channel: "booking_saw_times",
    customerId,
    propertyId: (inserted as { id: string } | null)?.id ?? null,
  });
  await sendLeadAlert(
    {
      channel: "booking_saw_times",
      leadId,
      customerId,
      name: details.fullName,
      email: details.email,
      phone: details.phone,
      address: details.address,
      city: coords.city ?? null,
    },
    300
  );
  return true;
}

// Same-instance guard: a double-submit (or a request that overlaps the
// abandoned-but-still-running write after the time cap) joins the capture
// already in flight for the same visitor + address instead of racing it.
// Cross-instance races can't be closed without a DB unique constraint.
const inflight = new Map<string, Promise<boolean>>();

// Best effort, capped: a failed or slow save must never block or slow the
// visitor's booking. Errors are logged and swallowed; after the cap we stop
// waiting (the write may still finish on a warm instance). Resolves to whether
// this call saved a new lead.
export async function captureInAreaLeadBestEffort(
  details: LeadDetails,
  coords: { lat: number; lng: number; city?: string | null },
  serviceType: "residential" | "commercial",
  matched: MatchedCustomer | null,
  allowWrite: () => boolean,
  adAttribution?: unknown
): Promise<boolean> {
  const key = `${details.email.trim().toLowerCase()}|${details.address}`;
  let work = inflight.get(key);
  // Only the call that started the work may report that it saved the lead; a
  // call that joins one already in flight wrote nothing itself.
  const joined = !!work;
  if (!work) {
    work = captureInAreaLead(details, coords, serviceType, matched, allowWrite, adAttribution)
      .catch((err) => {
        console.error("in-area lead capture failed", err);
        return false;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, work);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const saved = await Promise.race([
      work,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), LEAD_CAPTURE_TIMEOUT_MS);
      }),
    ]);
    return saved && !joined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// This customer's still-unconverted "saw times, didn't book" lead at this exact
// address (id + its notes, so the owner's own text can be kept), or null.
// Strict on purpose: notes starting with the marker, still pending, and not one
// job on it (the follow-up flag may have been cleared by the owner). Anything else is left alone and the caller inserts a
// fresh property as before.
export async function findConvertibleLeadProperty(
  customerId: string,
  address: string
): Promise<{ id: string; notes: string | null } | null> {
  const supabase = businessDb();
  const { data, error } = await supabase
    .from("properties")
    .select("id, address, notes, jobs(id)")
    .eq("customer_id", customerId)
    .eq("plan_status", "pending")
    .like("notes", `${SAW_TIMES_NOTE}%`);
  if (error) throw new Error(`lead: find convertible property failed: ${error.message}`);
  // Normalized match (St/Street, case, punctuation; a different unit never matches).
  const row = ((data ?? []) as unknown as { id: string; address: string | null; notes: string | null; jobs: { id: string }[] | null }[]).find(
    (r) => sameAddress(r.address, address)
  );
  if (!row || (row.jobs ?? []).length > 0) return null;
  return { id: row.id, notes: row.notes };
}
