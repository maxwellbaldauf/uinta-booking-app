import { businessDb, businessTz } from "@/lib/tenant/business";
import { geocodeAddress } from "@/lib/geocode";
import { getSettings, getMaxOnlineMachines } from "@/lib/settings";
import { isInServiceArea } from "@/lib/serviceArea";
import {
  getOfferedSlots,
  slotStillAvailable,
  getBookingHorizon,
  getFirstOpenMonth,
  dateOutsideHorizon,
  type OfferedSlot,
} from "@/lib/scheduling";
import { signBookingContext } from "@/lib/bookingContext";
import { matchCustomerByEmailOrPhone, normalizePhone, syncCustomerContact, type MatchedCustomer } from "@/lib/customers";
import { isPlaceholderName, PLACEHOLDER_NAME } from "@/lib/quo/contacts";
import { markQuoLeadBooked } from "@/lib/quo/leads";
import { parseHeardAbout, type HeardAboutAnswer } from "@/lib/heardAbout";
import { parseAdAttribution } from "@/lib/adAttribution";
import { claimInfluencerLink, cleanInfluencerToken, finalizeInfluencerLink, releaseInfluencerLink } from "@/lib/influencerLinks";
import { getEffectivePriceCents, machineCountOf } from "@/lib/pricing";
import { agreementIsCurrentFor, agreementVersionFor, type AgreementFrequency, type FrequencyLine } from "@/lib/agreement";
import { acceptanceFields, loadCustomerAgreement } from "@/lib/agreementFrequency";
import { firstContactError } from "@/lib/contactValidation";
import { allowBookingLeadSave } from "@/lib/bookingGuard";
import {
  captureInAreaLeadBestEffort,
  findConvertibleLeadProperty,
  readLeadState,
  SAW_TIMES_NOTE,
  saveFlaggedLead,
  stripSawTimesNote,
  type LeadDetails,
} from "@/lib/leads";
import { findCustomerProperty, reuseCustomerProperty, type CustomerPropertyRow } from "@/lib/propertyReuse";
import {
  resolveConfirmedSetupIntent,
  setStripeDefaultPaymentMethod,
} from "@/lib/stripe/payments";
import { accessTokenExpiryISO, todayISODate } from "@/lib/time/zone";
import { sendBookingConfirmationEmail } from "@/lib/email/bookingConfirmation";
import { sendOwnerBookingAlert } from "@/lib/email/ownerBookingAlert";
import { subscribeToQuotesList } from "@/lib/kit";
import { sendBookingConfirmationText } from "@/lib/texts/bookingText";
import { syncJobCalendar } from "@/lib/calendarSync";
import { NAP } from "@/lib/site";

export class SlotUnavailableError extends Error {}

// The private influencer link is invalid / used / expired / revoked, or the person is already a customer. Never falls
// back to a free booking; the action maps it to a calm message with a link to book normally.
export class InfluencerLinkError extends Error {}

// More ice machines than the business takes online are not booked online (the customer calls or texts).
export class MultiMachineError extends Error {}

// Online booking covers 1..settings.max_machines_per_booking machines (Uinta 6): one arrival block per machine.
// More than that is booked by phone. Read per request via getMaxOnlineMachines().

// Untrusted client value -> a machine count of at least 1 (missing / garbage = 1).
export function parseMachineCount(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n : 1;
}

// The machine count a booking is for. A returning customer who already has a property at
// this address keeps THAT property's stored count (and, below, its stored price), but only when
// BOTH email and phone match: a single-factor match is a UX convenience and must not reveal or
// apply a customer's stored property data. A bare "saw times" lead property carries no real count:
// it is not trusted, and (leadHitId) its count is written when the booking reuses it. Otherwise
// the customer's choice.
async function resolveMachines(
  matched: MatchedCustomer | null,
  details: { email: string; phone: string; address: string },
  coords: { lat: number; lng: number },
  requested: unknown
): Promise<{ machineCount: number; existing: CustomerPropertyRow | null; leadHitId: string | null }> {
  let hit: CustomerPropertyRow | null = null;
  if (matched) {
    try {
      hit = await findCustomerProperty(matched.id, details.address, coords);
    } catch (err) {
      console.error("existing-property lookup failed; using the requested machine count", err);
    }
  }
  const isLead = !!hit && hit.plan_status === "pending" && !!hit.notes?.startsWith(SAW_TIMES_NOTE);
  const existing = hit && !isLead && matched && bothFactorsMatch(matched, details) ? hit : null;
  return {
    machineCount: existing ? machineCountOf(existing) : parseMachineCount(requested),
    existing,
    leadHitId: isLead && hit ? hit.id : null,
  };
}

// The stored property a returning customer keeps pricing from. An archived customer who comes back
// gets the CURRENT rate, not the old locked-in custom price (see wasArchived in createBookingRecord).
function storedPricing(existing: CustomerPropertyRow | null, matched: MatchedCustomer | null) {
  return existing && matched?.archived_at != null ? { ...existing, custom_price_cents: null } : existing;
}

// Same rule createBookingRecord applies: a verified (email AND phone), non-archived matched
// customer's grandfathered rate, per machine.
function verifiedGrandfatheredCents(
  matched: MatchedCustomer | null,
  details: { email: string; phone: string }
): number | null {
  if (!matched || matched.archived_at != null || matched.grandfathered_price_cents == null) return null;
  return bothFactorsMatch(matched, details) ? matched.grandfathered_price_cents : null;
}

// The customer needs to accept the current Service Agreement and the request
// didn't carry a valid acceptance. Thrown deep in createBookingRecord; the
// booking action maps it to a flag that sends the client back to the agreement
// step rather than stranding them on slots / payment.
export class AgreementRequiredError extends Error {}

// A contact field (name / email / phone / address) failed the shared rules in
// lib/contactValidation. The booking action maps it to a flag that sends the
// client back to the details step, where the fields can actually be fixed.
export class ContactValidationError extends Error {}

// The "How did you hear about us?" answer is required for this customer and the
// request carried none, or carried an invalid one. The booking action maps it to
// a flag that sends the client back to that step with their other data intact.
export class SourceRequiredError extends Error {}

// Is the attribution question owed by this person? Asked once per customer, and
// only of first-time bookers: nobody matched, or a matched record that is still
// a bare lead (a contact-form / "saw times" lead with no real property, job,
// card or agreement — the same readLeadState test the lead paths use) AND has no
// stored answer. Legacy / imported / owner-entered customers and anyone who has
// already answered are never asked and never backfilled. Decided server-side in
// both the availability check and the booking itself; the client only reflects it.
async function heardAboutRequired(matched: MatchedCustomer | null): Promise<boolean> {
  if (!matched) return true;
  if (matched.heard_about_source) return false;
  // ignoreStripeId: the payment step stamps a lead's row with a Stripe customer
  // before booking, which must not flip them to "real" between the availability
  // check and the booking itself (the answer would be silently dropped).
  return !(await readLeadState(matched, { ignoreStripeId: true })).real;
}

// ---- availability check (spec §1 steps 2–5, §2) --------------------------

export type AvailabilityResult =
  | { status: "geocode_failed" }
  | { status: "out_of_area" }
  | { status: "no_availability" }
  | { status: "multi_machine" }
  | {
      status: "ok";
      // The machine count this visit is for (a returning customer's stored count wins) and the
      // per-visit total it comes to, for display only - the booking re-derives both.
      machineCount: number;
      priceCents: number;
      slots: { slotDate: string; arrivalBlock: number; blockLabel: string }[];
      // Present only when the business has a booking horizon set: the month
      // picker's signed context + the month `slots` belongs to + its range.
      monthly?: { ctx: string; month: string; minMonth: string; maxMonth: string };
      matchedCustomer: {
        hasPaymentMethod: boolean;
        paymentDisplay: string | null;
        payByLink: boolean;
        // Annual service: the frequency the agreement this customer signs states.
        agreementFrequency: AgreementFrequency;
        agreementLines: FrequencyLine[];
      } | null;
      // true = show the service-agreement step. Once-per-customer: false only for
      // a matched customer who has already accepted the current version.
      agreementRequired: boolean;
      // true = matched customer accepted an OLDER version and must re-accept
      // (drives the "we've updated the agreement" notice, not the gate itself).
      agreementStale: boolean;
      // true = show the "How did you hear about us?" step (first-time booker).
      sourceRequired: boolean;
      // true = THIS request saved a new in-area lead row. The UI ignores it; the
      // route turns it into `saved` and strips it from the response.
      leadCaptured?: boolean;
    };

type MonthlyContext = { ctx: string; month: string; minMonth: string; maxMonth: string };

// Horizon set: open on the first month that has anything (one month of SQL per
// step, no Route Matrix). Not set: the legacy lookahead window, untouched.
async function lookupOpenSlots(
  geo: { lat: number; lng: number },
  blocksNeeded: number
): Promise<{ slots: OfferedSlot[]; monthly?: MonthlyContext }> {
  if ((await getBookingHorizon()).months != null) {
    const first = await getFirstOpenMonth(geo.lat, geo.lng, blocksNeeded);
    return {
      slots: first?.slots ?? [],
      monthly: first
        ? {
            ctx: signBookingContext({ lat: geo.lat, lng: geo.lng, blocks: blocksNeeded }),
            month: first.month,
            minMonth: first.minMonth,
            maxMonth: first.maxMonth,
          }
        : undefined,
    };
  }
  return { slots: await getOfferedSlots(geo.lat, geo.lng, blocksNeeded) };
}

export type AnonymousAvailabilityResult =
  | { status: "geocode_failed" }
  | { status: "out_of_area" }
  | { status: "no_availability" }
  | { status: "multi_machine" }
  | {
      status: "ok";
      machineCount: number;
      // Base price x machines. A returning customer's stored count / grandfathered rate is only
      // known once they give their contact details, so the contact step re-derives both.
      priceCents: number;
      slots: { slotDate: string; arrivalBlock: number; blockLabel: string }[];
      monthly?: MonthlyContext;
    };

// First screen of /book: the address and machine count alone. Geocode, service-area check and
// open-window lookup, and nothing else - no customer match, no lead saved (there is no contact yet;
// the "saw open times" lead is captured when the contact details come in, via checkAvailability).
export async function checkAnonymousAvailability(
  address: string,
  requestedMachines: unknown
): Promise<AnonymousAvailabilityResult> {
  const geo = await geocodeAddress(address);
  if (!geo) return { status: "geocode_failed" };
  if (!(await isInServiceArea(geo.lat, geo.lng))) return { status: "out_of_area" };

  const machineCount = parseMachineCount(requestedMachines);
  if (machineCount > (await getMaxOnlineMachines())) return { status: "multi_machine" };

  const { slots, monthly } = await lookupOpenSlots(geo, machineCount);
  if (slots.length === 0) return { status: "no_availability" };

  const tiers = await getSettings();
  return {
    status: "ok",
    machineCount,
    priceCents: tiers.base_price_cents * machineCount,
    slots: slots.map((s) => ({
      slotDate: s.slotDate,
      arrivalBlock: s.arrivalBlock,
      blockLabel: s.blockLabel,
    })),
    ...(monthly ? { monthly } : {}),
  };
}

export async function checkAvailability(
  details: LeadDetails,
  serviceType: ServiceType,
  // Asked right before a lead row would actually be written; false (e.g. the
  // per-IP cap) skips the lead save and nothing else — availability is never blocked.
  opts?: { allowLeadCapture?: () => boolean; machineCount?: unknown; adAttribution?: unknown }
): Promise<AvailabilityResult> {
  const geo = await geocodeAddress(details.address);

  // Geocode failure: keep it a dead end but DON'T auto-persist (decision — a
  // non-geocoding address is usually a typo; it's captured only if the person
  // submits the contact form).
  if (!geo) return { status: "geocode_failed" };

  if (!(await isInServiceArea(geo.lat, geo.lng))) {
    // Over this IP's hourly limit: keep the normal answer, skip the lead save (lib/bookingGuard.ts).
    if (await allowBookingLeadSave("booking_out_of_area", details)) {
      await saveFlaggedLead(details, geo, { out_of_service_area: true }, opts?.adAttribution);
    }
    return { status: "out_of_area" };
  }

  const matched = await matchCustomerByEmailOrPhone(details.email, details.phone);
  const { machineCount, existing } = await resolveMachines(
    matched,
    details,
    { lat: geo.lat, lng: geo.lng },
    opts?.machineCount
  );
  // 3+ machines are booked by phone: nothing is looked up or saved here.
  if (machineCount > (await getMaxOnlineMachines())) return { status: "multi_machine" };
  const blocksNeeded = machineCount;

  const { slots, monthly } = await lookupOpenSlots(geo, blocksNeeded);
  if (slots.length === 0) {
    if (await allowBookingLeadSave("booking_no_availability", details)) {
      await saveFlaggedLead(details, geo, { needs_followup: true }, opts?.adAttribution);
    }
    return { status: "no_availability" };
  }

  const tiers = await getSettings();
  const grandfathered = verifiedGrandfatheredCents(matched, details);
  const stored = storedPricing(existing, matched);
  const priceCents = stored
    ? getEffectivePriceCents(stored, {
        basePriceCents: tiers.base_price_cents,
        commercialPriceCents: tiers.commercial_price_cents,
      })
    : grandfathered != null
      ? grandfathered * machineCount
      : tiers.base_price_cents * machineCount;

  // In-area visitor who sees times: keep them as a lead in case they leave.
  // Best effort and time-capped — never blocks or fails the availability check.
  let leadCaptured = false;
  if (opts?.allowLeadCapture) {
    leadCaptured = await captureInAreaLeadBestEffort(
      details,
      geo,
      serviceType,
      matched,
      opts.allowLeadCapture,
      opts.adAttribution
    );
  }

  // Once-per-customer agreement: required for a brand-new customer, or a matched
  // one whose stored version isn't the current text. Compared by version string,
  // not just "has a timestamp" — a wording change re-prompts everyone.
  // A requested frequency switch is never signed or applied from this public flow (it is
  // customer-facing only through the token links), so pending requests are not counted here.
  const matchedAgreement = matched ? await loadCustomerAgreement(matched.id, { includePending: false }) : null;
  const matchedFrequency = matchedAgreement?.frequency ?? "semi_annual";
  const matchedLines = matchedAgreement?.lines ?? [];
  const agreementRequired =
    !matched || !agreementIsCurrentFor(matched.service_agreement_version, matched.payment_mode, matchedFrequency, matchedLines);
  const agreementStale =
    !!matched &&
    matched.service_agreement_accepted_at != null &&
    !agreementIsCurrentFor(matched.service_agreement_version, matched.payment_mode, matchedFrequency, matchedLines);

  // If the lookup itself hiccups, ask anyway: the server re-decides at booking
  // and ignores an answer it doesn't need, so over-asking is the safe default.
  const sourceRequired = await heardAboutRequired(matched).catch((err) => {
    console.error("heardAboutRequired failed; asking", err);
    return true;
  });

  return {
    status: "ok",
    machineCount,
    priceCents,
    // is_fallback is deliberately dropped here — the customer must see no
    // difference between a route-matched and a fallback date. createBooking
    // re-derives it server-side.
    slots: slots.map((s) => ({
      slotDate: s.slotDate,
      arrivalBlock: s.arrivalBlock,
      blockLabel: s.blockLabel,
    })),
    ...(monthly ? { monthly } : {}),
    matchedCustomer: matched
      ? {
          hasPaymentMethod: !!matched.default_payment_method_id,
          paymentDisplay: matched.payment_display,
          // One-time payment link: no card step, ever. They pay each visit by link.
          payByLink: matched.payment_mode === "one_time_link",
          agreementFrequency: matchedFrequency,
          // Street addresses only for a stranger-proof match (email AND phone), never on one factor.
          agreementLines: matched && bothFactorsMatch(matched, details) ? matchedLines : [],
        }
      : null,
    agreementRequired,
    agreementStale,
    sourceRequired,
    leadCaptured,
  };
}

// Email AND phone both agree with the matched row (the single-factor email-OR-phone match is only
// a UX convenience; anything revealing a customer's property addresses needs both).
function bothFactorsMatch(
  matched: MatchedCustomer,
  details: { email: string; phone: string }
): boolean {
  return (
    matched.email != null &&
    matched.email.trim().toLowerCase() === details.email.trim().toLowerCase() &&
    matched.phone != null &&
    matched.phone === normalizePhone(details.phone)
  );
}

// ---- booking creation (spec §1 steps 6–7) -------------------------------

// New public bookings are residential, one block - nothing else. Existing
// commercial jobs keep their own stored blocks_needed everywhere (portal
// reschedule, cluster consent, invoices); this guard is for creation only.
export type ServiceType = "residential";

export function isServiceType(v: unknown): v is ServiceType {
  return v === "residential";
}

export type CreateBookingInput = {
  details: LeadDetails;
  serviceType: ServiceType;
  // Ice machines the customer chose (untrusted; a returning customer's stored count wins).
  machineCount?: number;
  chosenSlot: { slotDate: string; arrivalBlock: number };
  // true = a matched customer chose to reuse the card already on file.
  useExistingCard: boolean;
  // present unless useExistingCard: a just-confirmed SetupIntent from PaymentSetup.
  payment?: { setupIntentId: string; stripeCustomerId: string };
  // present when the agreement step was shown and the customer accepted it this
  // session. The server re-derives whether acceptance was actually required and
  // rejects the booking if it was and this is missing / the wrong version.
  agreement?: { accepted: boolean; version: string };
  // true = ticked the opt-in box for the separate "daily quotes" email list
  // (Kit, not Resend). Purely marketing — no bearing on the booking or any
  // transactional email.
  quotesOptIn: boolean;
  // true = ticked the (optional, unchecked-by-default) "Text me about my appointments and invoices" box.
  // Recorded on the customer with a timestamp only once the booking is real. Unticked never changes an existing choice.
  textOptIn?: boolean;
  // The "How did you hear about us?" answer. Untrusted: re-validated, and only
  // used when the server finds this customer owes one (see heardAboutRequired).
  heardAbout?: unknown;
  // Ad-click tags (utm_* / fbclid) from the landing URL. Untrusted: re-parsed to the five known keys.
  // Saved once on the customer; never changes anything the customer sees.
  adAttribution?: unknown;
  // Private influencer link token (?i= on /book). Present = the first cleaning is complimentary, but ONLY if the server
  // claims the link (single use, unexpired, unrevoked) and this is a new customer.
  influencerToken?: unknown;
};

export type CreateBookingResult = {
  token: string;
  scheduledDate: string;
  arrivalBlock: number;
  blockLabel: string;
  // Server-only hint for the Meta Lead event (stripped before it reaches the browser, see app/book/actions.ts).
  // Eligible only for a first-time customer booking WITHOUT an influencer link.
  metaLead: { eligible: boolean; city: string | null };
};

// Wrapper: a booking through an influencer link first CLAIMS the link atomically (two racing bookings cannot both get it),
// and releases the claim if the booking then fails for any reason. Without a token this is exactly the normal booking.
export async function createBookingRecord(input: CreateBookingInput): Promise<CreateBookingResult> {
  if (input.influencerToken === undefined || input.influencerToken === null || input.influencerToken === "") {
    return createBookingRecordInner(input, null);
  }
  const token = cleanInfluencerToken(input.influencerToken);
  const linkId = token ? await claimInfluencerLink(token) : null;
  if (!linkId) {
    throw new InfluencerLinkError("This booking link has already been used or is no longer valid. You can book a cleaning normally.");
  }
  try {
    return await createBookingRecordInner(input, linkId);
  } catch (err) {
    await releaseInfluencerLink(linkId);
    throw err;
  }
}

async function createBookingRecordInner(
  input: CreateBookingInput,
  influencerLinkId: string | null
): Promise<CreateBookingResult> {
  const { details, chosenSlot } = input;

  // Contact fields: same rules as the details step, so a raw POST with a blank
  // name / bad email / short phone gets a clear message, not a DB failure.
  const contactError = firstContactError(details ?? {});
  if (contactError) throw new ContactValidationError(`${contactError}.`);

  const supabase = businessDb();

  // Re-validate everything server-side — never trust what the client carried.
  // createBooking (a Server Action) is a real POST-able endpoint independent
  // of the UI; the ServiceType type is a compile-time-only guarantee that
  // says nothing about a raw request body, so a "commercial" (or anything
  // else) here is rejected rather than allowed to create a non-residential
  // booking. Same guard the availability route applies.
  if (!isServiceType(input.serviceType)) {
    throw new Error("Invalid service type.");
  }

  const geo = await geocodeAddress(details.address);
  if (!geo) throw new Error("Could not verify that address. Please check it and try again.");
  if (!(await isInServiceArea(geo.lat, geo.lng))) {
    throw new Error("That address is outside our service area.");
  }

  const settings = await getSettings();
  const matched = await matchCustomerByEmailOrPhone(details.email, details.phone);
  // First-time customer = nobody matched, or only a bare lead (same test as heardAboutRequired). Decided
  // here, BEFORE the customer/job rows are written, because afterwards this person would look "real".
  // Analytics only: if this lookup fails, treat as "not first-time" (no Lead) rather than failing the booking.
  let firstTimeCustomer = false;
  try {
    firstTimeCustomer = !matched || !(await readLeadState(matched, { ignoreStripeId: true })).real;
  } catch (err) {
    console.error("meta lead eligibility check failed", err instanceof Error ? err.message : "unknown error");
  }
  // The free first cleaning is for NEW customers only: an existing (non-lead) customer is sent to contact us.
  if (influencerLinkId && matched && (await readLeadState(matched, { ignoreStripeId: true })).real) {
    throw new InfluencerLinkError(`This link is for new customers. It looks like you already have an account with us. Please call or text ${NAP.phoneDisplay} and we'll help.`);
  }
  const machines = await resolveMachines(matched, details, { lat: geo.lat, lng: geo.lng }, input.machineCount);
  const maxMachines = await getMaxOnlineMachines();
  if (machines.machineCount > maxMachines) {
    throw new MultiMachineError(`We book more than ${maxMachines} machines by phone. Please call or text ${NAP.phoneDisplay}.`);
  }
  const machineCount = machines.machineCount;
  const blocksNeeded = machineCount;

  // Never book past the horizon (or in the past), whatever the client sent.
  if (await dateOutsideHorizon(chosenSlot.slotDate)) {
    throw new SlotUnavailableError("That date isn't open for booking. Please choose another.");
  }

  const fresh = await slotStillAvailable(
    geo.lat,
    geo.lng,
    chosenSlot.slotDate,
    chosenSlot.arrivalBlock,
    blocksNeeded
  );
  if (!fresh) {
    throw new SlotUnavailableError("That time was just taken. Please choose another.");
  }

  const adAttribution = parseAdAttribution(input.adAttribution);

  // --- "how did you hear about us" (first-time bookers only; never overwritten) ---
  // The server decides whether it's required. If it is and the answer is missing
  // or fails the allow-list, reject before anything is written. If it isn't
  // (returning / legacy customer), whatever the client sent is ignored.
  let heardAbout: HeardAboutAnswer | null = null;
  if (await heardAboutRequired(matched)) {
    const parsed = parseHeardAbout(input.heardAbout);
    if (!parsed.ok) throw new SourceRequiredError(parsed.error);
    heardAbout = parsed.value;
  }

  // --- service agreement (spec: once per customer, re-prompted on a version
  // change; mirrors payment_authorized_at) --------------------------------
  const priorAgreementAcceptedAt = matched?.service_agreement_accepted_at ?? null;
  // The version required follows the matched customer's payment mode (one-time link
  // customers accept the variant text); a brand-new booker always gets the standard one.
  const matchedAgreement = matched ? await loadCustomerAgreement(matched.id, { includePending: false }) : null;
  const matchedFrequency = matchedAgreement?.frequency ?? "semi_annual";
  const matchedLines = matchedAgreement?.lines ?? [];
  const agreementNeeded =
    !matched || !agreementIsCurrentFor(matched.service_agreement_version, matched.payment_mode, matchedFrequency, matchedLines);
  const requiredAgreementVersion = agreementVersionFor(matched?.payment_mode, matchedFrequency, matchedLines);
  if (
    agreementNeeded &&
    !(input.agreement?.accepted && input.agreement.version === requiredAgreementVersion)
  ) {
    // Wrong / missing version can also mean the agreement was updated after this
    // page loaded — the "refresh" hint covers that case.
    throw new AgreementRequiredError(
      "Please review and accept the current Service Agreement to continue. " +
        "If you already did, refresh the page to load the latest version."
    );
  }
  // First-ever acceptance for this customer: the timestamp was null right before
  // this booking and is being set now. Drives the one-time agreement PDF on the
  // confirmation email — a re-accept after a version bump does NOT re-attach it.
  const firstAgreementAcceptance =
    agreementNeeded && priorAgreementAcceptedAt === null;
  const agreementStamp = agreementNeeded
    ? acceptanceFields(matched?.payment_mode, matchedFrequency, matchedLines)
    : null;

  // Resolve the card up front (before any DB writes) so a bad SetupIntent
  // fails with nothing created.
  let resolvedCard: { paymentMethodId: string; displayLabel: string } | null = null;
  let stripeCustomerId: string | null = null;

  if (matched?.payment_mode === "one_time_link") {
    // No card is collected or saved for this customer. Any card the client sent
    // is ignored (and never touched) rather than trusted.
    resolvedCard = null;
    stripeCustomerId = matched.stripe_customer_id;
  } else if (input.useExistingCard) {
    if (!matched?.default_payment_method_id || !matched.stripe_customer_id) {
      throw new Error("No card on file for that account.");
    }
    stripeCustomerId = matched.stripe_customer_id;
  } else {
    if (!input.payment) throw new Error("Payment details are missing.");
    stripeCustomerId = input.payment.stripeCustomerId;
    resolvedCard = await resolveConfirmedSetupIntent(
      input.payment.setupIntentId,
      stripeCustomerId
    );
  }

  // --- customer ---
  let customerId: string;
  // Captured before any unarchive write below — gates grandfatheringVerified
  // further down, so this booking's own price calculation can't read a
  // pre-unarchive grandfathered_price_cents value even for a moment.
  const wasArchived = matched?.archived_at != null;
  // A row a Sona call/text made (source 'quo_inbound') that has no email yet, matched by phone. Nothing on it can be verified
  // against what the booker typed, and nothing private is on it yet, so this booking may fill the email and (if they tick
  // the box) record text consent. Decided here, before the email fill below changes the row.
  const sonaNoEmail =
    !!matched && matched.source === "quo_inbound" && !matched.email && matched.phone === normalizePhone(details.phone);
  let sonaEmailLanded = false;
  let sonaHasConsent = false;
  let sonaOptedOut = false;
  if (matched) {
    customerId = matched.id;
    // Someone who called/texted us first has a customer row named "Unknown caller" and no email. This booking attaches to that row
    // (matched by phone, so no duplicate) and gives it the real name and email. Only ever replaces the placeholder, never a real name.
    if (isPlaceholderName(matched.full_name)) {
      const patch: Record<string, string> = {};
      if (details.fullName.trim()) patch.full_name = details.fullName.trim();
      if (!matched.email && details.email.trim()) patch.email = details.email.trim();
      if (Object.keys(patch).length) {
        const { error: idError } = await supabase.from("customers").update(patch).eq("id", customerId).eq("full_name", PLACEHOLDER_NAME);
        if (idError) console.error("booking: could not replace the placeholder name/email", idError.code);
      }
    }
    if (sonaNoEmail && details.email.trim()) {
      // A Sona row with no email: fill ONLY the email (never the name, never over an existing email — the update itself is
      // guarded on email IS NULL). Runs for placeholder-named rows too: the field app's call extraction can rename the row
      // between our read and the placeholder update above, which would then match nothing and silently drop the email.
      const bookerEmail = details.email.trim();
      const { error: emailError } = await supabase
        .from("customers")
        .update({ email: bookerEmail })
        .eq("id", customerId)
        .is("email", null);
      if (emailError) console.error("booking: could not fill the email on the phone-matched customer", emailError.code);
      // Trust the row, not the write: the email counts as filled only if the row now holds the booker's email.
      const { data: after } = await supabase
        .from("customers")
        .select("email, sms_consent, sms_opted_out_at")
        .eq("id", customerId)
        .maybeSingle();
      const row = after as { email: string | null; sms_consent: boolean | null; sms_opted_out_at: string | null } | null;
      sonaEmailLanded = (row?.email ?? "").trim().toLowerCase() === bookerEmail.toLowerCase();
      sonaHasConsent = row?.sms_consent === true;
      sonaOptedOut = row?.sms_opted_out_at != null;
    }
    // A matched customer's Stripe id may have just been created by PaymentSetup
    // (context: existing_customer). Backfill the row if it's still null.
    if (!matched.stripe_customer_id && stripeCustomerId) {
      await supabase
        .from("customers")
        .update({ stripe_customer_id: stripeCustomerId })
        .eq("id", customerId)
        .is("stripe_customer_id", null);
    }

    // A real new booking is the strongest possible signal an archived
    // customer is back — unarchive them so dispatch/calendar/tiles see this
    // job (lib/activeCustomers.ts filters all of those on archived_at). But
    // per explicit instruction, cancel-then-archive-then-return does NOT
    // preserve the old grandfathered price — they come back at whatever the
    // current rate is. Clearing grandfathered_price_cents here (not just
    // skipping it below) also closes the same leak in the field app's
    // createProperty/resolveGrandfatherPriceCents for any property added
    // after this point.
    if (wasArchived) {
      await supabase
        .from("customers")
        .update({ archived_at: null, grandfathered_price_cents: null })
        .eq("id", customerId);
    }
  } else {
    const { data, error } = await supabase
      .from("customers")
      .insert({
        full_name: details.fullName || null,
        email: details.email.trim() || null,
        phone: normalizePhone(details.phone) ?? (details.phone.trim() || null),
        source: "booking",
        stripe_customer_id: stripeCustomerId,
        ...(heardAbout
          ? { heard_about_source: heardAbout.source, heard_about_detail: heardAbout.detail }
          : {}),
        ...(adAttribution ? { ad_attribution: adAttribution } : {}),
        ...(influencerLinkId ? { influencer_link_id: influencerLinkId } : {}),
      })
      .select("id")
      .single();
    if (error || !data) throw new Error(`Could not create your account: ${error?.message}`);
    customerId = data.id;
  }

  // A matched customer with no tags yet (e.g. a lead from before this booking) gets them once; never overwritten.
  if (adAttribution && matched) {
    const { error: adError } = await supabase
      .from("customers")
      .update({ ad_attribution: adAttribution })
      .eq("id", customerId)
      .is("ad_attribution", null);
    if (adError) console.error("could not save ad attribution", adError.message);
  }

  if (influencerLinkId && matched) {
    const { error: infError } = await supabase.from("customers").update({ influencer_link_id: influencerLinkId }).eq("id", customerId).is("influencer_link_id", null);
    if (infError) console.error("could not save influencer link on customer", infError.message);
  }

  // A matched bare lead who just answered: store it now, before the job/payment
  // writes, so a later failure can't leave a booked customer with no answer
  // (they'd then count as "real" and never be asked again). Only if none is
  // stored yet — the .is() guard makes "never overwrite" true even under a
  // race. A new customer already got theirs in the insert above. A failure
  // here is logged, not fatal: the answer isn't worth losing a booking over.
  if (heardAbout && matched) {
    const { error: haError } = await supabase
      .from("customers")
      .update({ heard_about_source: heardAbout.source, heard_about_detail: heardAbout.detail })
      .eq("id", customerId)
      .is("heard_about_source", null);
    if (haError) console.error("could not save heard-about answer", haError.message);
  }

  // Where does the new card live? A different card chosen by a customer who
  // already has a default → per-property override. Otherwise → customer default.
  const asPropertyOverride =
    !!resolvedCard && !!matched && !!matched.default_payment_method_id;

  // A matched, grandfathered customer's rate gets baked into this new
  // property's custom_price_cents at creation time — same mechanism as the
  // field app's createProperty/createBacklogVisit (see
  // uinta-field-app/supabase/customer-grandfathered-price.sql). Residential
  // only: grandfathering exists for the $150 -> $200 residential increase
  // and does not touch commercial pricing.
  //
  // !wasArchived: per explicit instruction, cancelling (and being archived)
  // then rebooking later does NOT preserve the old locked-in rate — the
  // lock-in was for a continuous customer, not something that survives a
  // cancel/return cycle. grandfathered_price_cents is also cleared on the
  // customer row itself above, so this is really a belt-and-suspenders
  // check for the same instant this booking's own price gets computed.
  //
  // Requires BOTH email AND phone to independently agree with the matched
  // row, not the single-factor email-OR-phone match matchCustomerByEmailOrPhone
  // uses for everything else here (agreement gating, card-reuse eligibility).
  // Those are low-stakes UX conveniences; this now carries real, permanent
  // monetary value, so a stranger who only knows one piece of a real
  // customer's contact info can no longer get matched into their discount —
  // DetailsStep already requires both fields on every submission, so this
  // costs a legitimate returning customer nothing. If the stored record is
  // missing one of the two (an older row created with only an email or only
  // a phone), this safely falls back to the standard rate rather than
  // guessing; the owner can apply the discount manually from the field app.
  const grandfatheringVerified =
    input.serviceType === "residential" &&
    !wasArchived &&
    matched?.grandfathered_price_cents != null &&
    matched.email != null &&
    matched.email.trim().toLowerCase() === details.email.trim().toLowerCase() &&
    matched.phone != null &&
    matched.phone === normalizePhone(details.phone);
  // Per machine: a grandfathered customer's new 2-machine property is rate x 2.
  const customPriceCents = grandfatheringVerified
    ? (matched!.grandfathered_price_cents as number) * machineCount
    : null;

  // --- property ---
  const propertyFields = {
    address: details.address,
    latitude: geo.lat,
    longitude: geo.lng,
    city: geo.city,
    geocoded_at: new Date().toISOString(),
    geocode_failed: false,
    ice_maker_brand: details.iceMakerBrand || null,
    ice_maker_model: details.iceMakerModel || null,
    service_type: input.serviceType,
    plan_status: "active" as const,
    custom_price_cents: customPriceCents,
    machine_count: machineCount,
    ...(asPropertyOverride && resolvedCard
      ? {
          payment_method_id: resolvedCard.paymentMethodId,
          payment_method_type: "card" as const,
          payment_display: resolvedCard.displayLabel,
        }
      : {}),
  };
  // A "saw times, didn't book" lead at this address becomes THE property
  // (converted in place) instead of leaving a stale pending duplicate behind.
  // Only a matched customer can have one, and only an unconverted lead with no
  // jobs qualifies (see findConvertibleLeadProperty). The update re-checks the
  // customer, pending status and the marker; it can't re-check "no jobs" in the
  // same statement, so a job attached in the instant between the two is not caught.
  // A read error here must never fail a paid booking: log it and insert as usual.
  let leadProperty: { id: string; notes: string | null } | null = null;
  if (matched) {
    try {
      leadProperty = await findConvertibleLeadProperty(customerId, details.address);
    } catch (err) {
      console.error("lead conversion lookup failed; inserting a new property", err);
    }
  }
  // If the conversion matches nothing (the row changed since we looked), fall
  // back to the normal insert rather than failing a paid booking.
  let converted: { id: string } | null = null;
  if (leadProperty) {
    const res = await supabase
      .from("properties")
      // Clear the marker; anything the owner added after it is kept.
      .update({
        ...propertyFields,
        needs_followup: false,
        notes: stripSawTimesNote(leadProperty.notes),
      })
      .eq("id", leadProperty.id)
      .eq("customer_id", customerId)
      .eq("plan_status", "pending")
      .like("notes", `${SAW_TIMES_NOTE}%`)
      .select("id")
      .maybeSingle();
    if (res.error) console.error("lead conversion update failed; inserting a new property", res.error);
    converted = (res.data as { id: string } | null) ?? null;
  }
  // A returning customer booking an address they already have (ANY plan status —
  // active, or cancelled and now coming back) reuses THAT property instead of
  // inserting a duplicate: normalized-address match (St/Street, case, punctuation;
  // a different unit is a different property), geocode fallback only for unit-less
  // addresses. Reactivates it if cancelled and refreshes the geocode / machine
  // details; its existing price, interval, referral and notes are left alone.
  // Scoped to this customer only — another customer at the same address still
  // gets their own property. A read error must never fail a paid booking: log it
  // and insert as before.
  let reused: { id: string } | null = null;
  if (!converted && matched) {
    try {
      reused = await reuseCustomerProperty({
        customerId,
        address: details.address,
        coords: { lat: geo.lat, lng: geo.lng },
        fields: propertyFields,
      });
    } catch (err) {
      console.error("property reuse failed; inserting a new property", err);
    }
  }
  const { data: property, error: propertyError } = converted || reused
    ? { data: converted ?? reused, error: null }
    : await supabase
        .from("properties")
        .insert({ customer_id: customerId, source: "booking", ...propertyFields })
        .select("id")
        .single();
  if (propertyError || !property) {
    throw new Error(`Could not save the property: ${propertyError?.message}`);
  }
  // A "saw times" lead property that was reused (it had a job, so it could not be converted in
  // place) carries no real count: record what the customer chose so later visits match this one.
  if (reused && machines.leadHitId === reused.id) {
    const { error: mcError } = await supabase
      .from("properties")
      .update({ machine_count: machineCount })
      .eq("id", reused.id);
    if (mcError) console.error("could not save machine count on reused lead property", mcError.message);
  }

  // --- payment persistence ---
  if (resolvedCard) {
    await setStripeDefaultPaymentMethod(stripeCustomerId!, resolvedCard.paymentMethodId);
    const authorizedAt = new Date().toISOString();
    if (asPropertyOverride) {
      // payment_authorized_at only exists on customers — stamp it there too
      // (latest authorization wins; Stripe keeps the per-mandate record).
      await supabase
        .from("customers")
        .update({ payment_authorized_at: authorizedAt })
        .eq("id", customerId);
    } else {
      await supabase
        .from("customers")
        .update({
          default_payment_method_id: resolvedCard.paymentMethodId,
          default_payment_method_type: "card",
          payment_display: resolvedCard.displayLabel,
          payment_authorized_at: authorizedAt,
        })
        .eq("id", customerId);
    }
  }

  // --- job ---
  // Captured now (not at email time) so the owner alert's same-day flag can't
  // flip if the booking straddles local midnight.
  const today = todayISODate(await businessTz());
  const token = crypto.randomUUID();
  const { data: job, error: jobError } = await supabase
    .from("jobs")
    .insert({
      property_id: property.id,
      status: "scheduled",
      scheduled_date: chosenSlot.slotDate,
      arrival_block: chosenSlot.arrivalBlock,
      blocks_needed: blocksNeeded,
      // Via getEffectivePriceCents rather than reading settings directly —
      // must respect the property's just-set custom_price_cents (a
      // grandfathered rate, above) or the confirmation email / pre-visit
      // reminder / backlog payment would quote a different price than what
      // the property record says, since those all trust quoted_price_cents
      // as the source of truth rather than recomputing live.
      is_complimentary: !!influencerLinkId,
      quoted_price_cents: influencerLinkId ? 0 : getEffectivePriceCents(
        // A reused property keeps its stored price and machine count; a new or
        // converted one is priced from this booking.
        reused && machines.existing && reused.id === machines.existing.id
          ? storedPricing(machines.existing, matched)!
          : { service_type: input.serviceType, custom_price_cents: customPriceCents, machine_count: machineCount },
        {
          basePriceCents: settings.base_price_cents,
          commercialPriceCents: settings.commercial_price_cents,
        }
      ),
      booking_match_type: fresh.isFallback ? "fallback" : "route_matched",
      access_token: token,
      // Valid through the visit date + MAGIC_LINK_GRACE_DAYS (lib/time/zone.ts),
      // so a link in a months-ahead confirmation email still opens after the visit.
      access_token_expires_at: accessTokenExpiryISO(await businessTz(), chosenSlot.slotDate),
    })
    .select("id")
    .single();
  if (jobError || !job) {
    throw new Error(`Could not book the visit: ${jobError?.message}`);
  }
  const jobId = (job as { id: string }).id;
  if (influencerLinkId) await finalizeInfluencerLink(influencerLinkId, customerId, jobId);

  // Record the agreement acceptance (or re-acceptance, on a version bump) only
  // now that the booking is real — a job-insert failure above must not leave a
  // stamped acceptance that would suppress the one-time PDF on the retry.
  if (agreementStamp) {
    await supabase.from("customers").update(agreementStamp).eq("id", customerId);
  }

  // Confirmation email + .ics (spec §8.1), owner alert and Kit signup are
  // independent of each other, so they run together rather than one after
  // another (the customer waits on all of them). Each is non-blocking in the
  // sense that the job exists whether or not it lands:
  //  - confirmation: only stamp confirmation_sent_at on success. First-time
  //    agreement acceptance also gets a PDF copy of the agreement attached
  //    alongside the .ics (once per customer, not per booking).
  //  - owner alert: every self-serve booking; a same-day one is flagged as such
  //    inside the email. Never throws.
  //  - calendar sync: the field app creates the Google Calendar event.
  //  - Kit (daily quotes list): separate provider, separate consent, purely
  //    marketing. subscribeToQuotesList never throws and its result is
  //    deliberately ignored so nothing about the booking depends on Kit.
  // Text consent: an explicit tick is recorded (and clears an earlier STOP); an unticked box changes nothing.
  // Only for a brand-new customer or a VERIFIED match (email AND phone both agree): a single-factor match could be someone
  // else's account, and must never be opted in (or have a STOP cleared) by a stranger ticking a box.
  const consentVerified = !matched || bothFactorsMatch(matched, details);
  // A Sona row with no email on file has no email to disagree with, so a ticked box is honoured — but only once this booking's
  // email has actually landed on the row, and it can never clear a STOP (that needs the verified path above). Consent
  // already on the row (e.g. given on the call) keeps its original timestamp and source.
  const consentUnverifiedOk = !consentVerified && sonaNoEmail && sonaEmailLanded && !sonaOptedOut;
  if (!consentVerified && sonaNoEmail && input.textOptIn === true && sonaOptedOut) {
    console.error("booking: text box ticked but the customer previously texted STOP; consent not recorded", { customerId });
  }
  if (input.textOptIn === true && (consentVerified || (consentUnverifiedOk && !sonaHasConsent))) {
    const { error: consentError } = await supabase
      .from("customers")
      .update({
        sms_consent: true,
        sms_consent_at: new Date().toISOString(),
        sms_consent_source: "booking_form",
        ...(consentVerified ? { sms_opted_out_at: null } : {}),
      })
      .eq("id", customerId);
    if (consentError) console.error("could not save text consent", consentError.message);
  }

  const [sent] = await Promise.all([
    sendBookingConfirmationEmail(jobId, { attachAgreement: firstAgreementAcceptance }),
    // The confirmation TEXT: only for a customer who opted in; never blocks the booking or the email.
    consentVerified || consentUnverifiedOk
      ? sendBookingConfirmationText({ customerId, jobId, name: details.fullName, visitDate: chosenSlot.slotDate, window: fresh.blockLabel })
      : Promise.resolve(),
    sendOwnerBookingAlert(jobId, { kind: "new", today }),
    syncJobCalendar(jobId), // owner's Google Calendar (via the field app); never throws
    input.quotesOptIn ? subscribeToQuotesList(details.email) : Promise.resolve(),
  ]);
  if (sent) {
    await supabase
      .from("jobs")
      .update({ confirmation_sent_at: new Date().toISOString() })
      .eq("id", jobId);
  }

  // A real booking makes them a client: add (or refresh, or un-archive the role of) their Quo contact. Never blocks or throws.
  await syncCustomerContact(customerId);
  await markQuoLeadBooked(supabase, customerId); // a Sona call/text lead for this customer is now booked

  return {
    token,
    scheduledDate: chosenSlot.slotDate,
    arrivalBlock: chosenSlot.arrivalBlock,
    blockLabel: fresh.blockLabel,
    metaLead: { eligible: firstTimeCustomer && !influencerLinkId, city: geo.city },
  };
}

// Re-export so callers only import from lib/booking.
export type { OfferedSlot };
