import { businessDb } from "@/lib/tenant/business";
import { geocodeAddress } from "@/lib/geocode";
import { matchOrCreateCustomer } from "@/lib/customers";
import { sendLeadAlert } from "@/lib/email/leadAlert";
import { recordLead } from "@/lib/leadRecord";
import { isRealCustomer, saveLeadAdAttribution } from "@/lib/leads";
import { findCustomerProperty } from "@/lib/propertyReuse";

export type ContactInput = {
  fullName: string;
  email: string;
  phone: string;
  address: string;
  iceMakerBrand: string;
  iceMakerModel: string;
  message: string;
};

// The "not ready to book" / out-of-area / no-availability path (spec §5).
// Match-or-create the customer, create/reuse a property flagged
// needs_followup with NO job, and record the submission. Geocoding is
// best-effort — a submission is never dropped for it.
export async function submitContact(
  input: ContactInput,
  // The AI chat tool passes "ai_chat"; the contact form leaves it unset.
  // adAttribution: ad-click tags from the visitor's browser (untrusted; re-parsed, saved only if none stored yet).
  opts?: { channel?: "ai_chat"; adAttribution?: unknown }
): Promise<{ customerId: string; propertyId: string | null }> {
  const supabase = businessDb();

  const { id: customerId, matched } = await matchOrCreateCustomer(
    { fullName: input.fullName, email: input.email, phone: input.phone },
    "contact_form"
  );
  // An existing paying customer writing in didn't arrive as a new lead: don't credit an ad with them.
  if (!(await isRealCustomer(matched))) await saveLeadAdAttribution(customerId, opts?.adAttribution);

  let propertyId: string | null = null;
  let city: string | null = null;
  if (input.address.trim()) {
    const geo = await geocodeAddress(input.address).catch(() => null);
    city = geo?.city ?? null;
    const patch = {
      ice_maker_brand: input.iceMakerBrand || null,
      ice_maker_model: input.iceMakerModel || null,
      latitude: geo?.lat ?? null,
      longitude: geo?.lng ?? null,
      city: geo?.city ?? null,
      geocoded_at: geo ? new Date().toISOString() : null,
      geocode_failed: !geo,
      needs_followup: true,
    };

    // The customer's own property at this address — normalized (St/Street, case,
    // punctuation; a different unit is a different property), never exact-string.
    const existingRow = await findCustomerProperty(customerId, input.address.trim(), geo ? { lat: geo.lat, lng: geo.lng } : null);
    if (existingRow) {
      const row = existingRow;
      propertyId = row.id;
      // An existing CLIENT property writing in needs a human (field app: needs_attention); the lead flag
      // only means anything while the property is still a lead (pending + booking/contact_form).
      const isLead = row.plan_status === "pending" && (row.source === "booking" || row.source === "contact_form");
      await supabase.from("properties").update(isLead ? patch : { ...patch, needs_followup: false, needs_attention: true }).eq("id", propertyId);
    } else {
      const { data: prop } = await supabase
        .from("properties")
        // 'pending', not the 'active' default: a lead is not a paying plan, so it
        // must stay out of the field app's MRR / active-client counts.
        .insert({
          customer_id: customerId,
          address: input.address.trim(),
          source: "contact_form",
          plan_status: "pending",
          ...patch,
        })
        .select("id")
        .single();
      propertyId = (prop as { id: string } | null)?.id ?? null;
    }
  }

  const { error: submissionError } = await supabase.from("contact_submissions").insert({
    customer_id: customerId,
    property_id: propertyId,
    message: input.message.trim() || null,
    handled: false,
  });
  if (submissionError) {
    throw new Error(`contact: submission insert failed: ${submissionError.message}`);
  }

  // Record the lead, then alert the owner. Neither throws: the submission is
  // already saved, so a failed leads write or email never fails the visitor.
  const channel = opts?.channel ?? "contact_form";
  const leadId = await recordLead({ channel, customerId, propertyId, message: input.message });
  await sendLeadAlert({
    channel,
    leadId,
    existingCustomer: () => isRealCustomer(matched),
    customerId,
    name: input.fullName,
    email: input.email,
    phone: input.phone,
    address: input.address,
    city,
    message: input.message,
  });

  return { customerId, propertyId };
}
