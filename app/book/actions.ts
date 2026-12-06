"use server";

import { headers } from "next/headers";
import { isMetaHostAllowed } from "@/lib/meta";
import { cleanMetaCookie, newMetaEventId, sendMetaLead } from "@/lib/metaCapi";
import {
  createBookingRecord,
  SlotUnavailableError,
  AgreementRequiredError,
  ContactValidationError,
  SourceRequiredError,
  InfluencerLinkError,
  MultiMachineError,
  type CreateBookingInput,
  type CreateBookingResult,
} from "@/lib/booking";

export type CreateBookingResponse =
  // metaEventId: set only when a Meta Lead event was (or should be) reported for this booking; the
  // browser fires its Pixel Lead with the same id so Meta deduplicates the two.
  | { ok: true; booking: Omit<CreateBookingResult, "metaLead"> & { metaEventId: string | null } }
  | { ok: false; error: string; slotTaken?: boolean; agreementRequired?: boolean; contactInvalid?: boolean; sourceRequired?: boolean; linkInvalid?: boolean };

// Terminal step of the booking flow (spec §1 step 7). Re-validates geocode,
// service area, and slot availability server-side, then creates the
// customer / property / job + access token. The confirmation email + .ics +
// same-day alert are step 3.
export async function createBooking(
  input: CreateBookingInput,
  // Meta browser cookies, read client-side. Untrusted: shape-checked before use.
  metaCookies?: { fbp?: unknown; fbc?: unknown }
): Promise<CreateBookingResponse> {
  try {
    const { metaLead, ...booking } = await createBookingRecord(input);
    const metaEventId = await reportMetaLead(input, metaLead, metaCookies);
    return { ok: true, booking: { ...booking, metaEventId } };
  } catch (err) {
    if (err instanceof SlotUnavailableError) {
      return { ok: false, error: err.message, slotTaken: true };
    }
    if (err instanceof AgreementRequiredError) {
      // Send the client back to the agreement step rather than leaving them
      // stuck on slots / payment with an error they can't act on there.
      return { ok: false, error: err.message, agreementRequired: true };
    }
    if (err instanceof SourceRequiredError) {
      // Missing / invalid "how did you hear about us" — back to that step, with
      // everything else they entered still in place.
      return { ok: false, error: err.message, sourceRequired: true };
    }
    if (err instanceof InfluencerLinkError) {
      return { ok: false, error: err.message, linkInvalid: true };
    }
    if (err instanceof MultiMachineError) {
      return { ok: false, error: err.message };
    }
    if (err instanceof ContactValidationError) {
      // Bad input, not a server fault — no error log; send them back to fix it.
      return { ok: false, error: err.message, contactInvalid: true };
    }
    console.error("createBooking failed", err);
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Something went wrong finishing your booking.",
    };
  }
}

// Sends the server half of the Meta Lead event for a booking that is ALREADY saved. Returns the shared
// event id (so the browser can fire its half), or null when no Lead applies. Never throws, and waits at
// most a couple of seconds (lib/metaCapi.ts), so a Meta outage cannot break a booking.
async function reportMetaLead(
  input: CreateBookingInput,
  metaLead: CreateBookingResult["metaLead"],
  metaCookies?: { fbp?: unknown; fbc?: unknown }
): Promise<string | null> {
  try {
    if (!metaLead.eligible) {
      console.info("meta lead skipped: not eligible (returning customer, influencer link, or eligibility lookup failed)");
      return null;
    }
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host");
    // Same hostname gate as the browser Pixel: localhost, deploy previews and staging report nothing.
    if (!isMetaHostAllowed(host)) {
      console.info("meta lead skipped: host not allowed", { host });
      return null;
    }
    if (!process.env.NEXT_PUBLIC_META_PIXEL_ID) {
      console.info("meta lead skipped: NEXT_PUBLIC_META_PIXEL_ID not set");
      return null;
    }
    const eventId = newMetaEventId();
    const proto = h.get("x-forwarded-proto") ?? "https";
    const sent = await sendMetaLead({
      eventId,
      sourceUrl: `${proto}://${host}/book`,
      email: input.details.email,
      phone: input.details.phone,
      fullName: input.details.fullName,
      city: metaLead.city,
      ip: h.get("x-nf-client-connection-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
      userAgent: h.get("user-agent"),
      fbp: cleanMetaCookie(metaCookies?.fbp, "fbp"),
      fbc: cleanMetaCookie(metaCookies?.fbc, "fbc"),
    });
    console.info("meta lead reported", { capiAccepted: sent });
    return eventId;
  } catch (err) {
    console.error("meta lead report failed", err instanceof Error ? err.message : "unknown error");
    return null;
  }
}
