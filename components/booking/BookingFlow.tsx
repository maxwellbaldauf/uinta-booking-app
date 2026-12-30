"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PaymentSetup, type PaymentSetupResult } from "@/components/payment/PaymentSetup";
import { createBooking, type CreateBookingResponse } from "@/app/book/actions";
import { ErrorBanner, buttonStyle, secondaryButtonStyle } from "@/components/ui/form";
import { AddressStep, EMPTY_DETAILS, type BookingDetails, type MachineChoice } from "./AddressStep";
import { ContactStep } from "./ContactStep";
import { AgreementStep } from "./AgreementStep";
import { HeardAboutStep, type HeardAboutDraft } from "./HeardAboutStep";
import type { HeardAboutAnswer } from "@/lib/heardAbout";
import { readStoredAttribution } from "@/lib/adAttribution";
import { trackBookingStep, type BookingEvent } from "@/lib/clarityEvents";
import { readMetaCookies, trackMetaLead } from "@/components/MetaPixel";
import { InfluencerLinkMessage } from "./InfluencerLinkMessage";
import { SlotStep, type OfferedSlotView } from "./SlotStep";
import { DeadEndNotice, type DeadEndKind } from "./DeadEndNotice";
import { BookedConfirmation } from "./BookedConfirmation";
import { formatUsdWhole } from "@/lib/settings";
import { agreementVersionFor, type AgreementFrequency, type FrequencyLine } from "@/lib/agreement";

// New public bookings are residential, one block - the server enforces the same.
const SERVICE_TYPE = "residential" as const;

// Order: address + machines -> open windows -> (pick one) -> contact details holding that window ->
// how did you hear (first-timers) -> agreement -> card choice (returning, card on file) -> payment.
type Step =
  | "address"
  | "slots"
  | "contact"
  | "source"
  | "agreement"
  | "card"
  | "payment"
  | "submitting"
  | "done"
  | "dead_end";

// Screens that count as reaching a booking step (see lib/clarityEvents.ts).
const STEP_EVENTS: Partial<Record<Step, BookingEvent>> = {
  slots: "book_times_shown",
  contact: "book_time_picked",
  source: "book_source_shown",
  agreement: "book_agreement_shown",
  card: "book_card_shown",
  payment: "book_card_shown",
  done: "book_booked",
};

type Availability = {
  slots: OfferedSlotView[];
  // The machine count this visit is for (a returning customer's stored count wins) and the
  // per-visit total, as the server worked them out.
  machineCount: number;
  priceCents: number;
  // Set when the business has a booking horizon: month picker + its signed context.
  monthly?: { ctx: string; month: string; minMonth: string; maxMonth: string };
  // The three fields below are only known once the contact details are in (the contact step);
  // before that the customer is anonymous.
  matchedCustomer: {
    hasPaymentMethod: boolean;
    paymentDisplay: string | null;
    payByLink?: boolean;
    agreementFrequency?: AgreementFrequency;
    agreementLines?: FrequencyLine[];
  } | null;
  agreementRequired: boolean;
  agreementStale: boolean;
  sourceRequired: boolean;
};

type Chosen = { slot: OfferedSlotView; useExistingCard: boolean };

export function BookingFlow({ basePriceCents, influencerToken, bookingNote, maxMachines }: { basePriceCents: number | null; influencerToken?: string; bookingNote?: string | null; maxMachines: number }) {
  const complimentary = !!influencerToken;
  const [linkBlocked, setLinkBlocked] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("address");
  const [details, setDetails] = useState<BookingDetails>(EMPTY_DETAILS);
  const [machineChoice, setMachineChoice] = useState<MachineChoice | null>(null);
  // The server-resolved machine count, for the booking call (the server re-derives it anyway).
  const machineCountRef = useRef(1);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [deadEnd, setDeadEnd] = useState<{ kind: DeadEndKind; saved: boolean } | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [payment, setPayment] = useState<PaymentSetupResult | null>(null);
  // Set true when the customer accepts on the agreement step this session. The
  // server re-derives whether acceptance was required and enforces it.
  const [agreementAccepted, setAgreementAccepted] = useState(false);
  // Mirrors availability.matchedCustomer.payByLink for use inside the memoized booking callback.
  const payByLinkRef = useRef(false);
  const frequencyRef = useRef<AgreementFrequency>("semi_annual");
  const linesRef = useRef<FrequencyLine[]>([]);
  // "How did you hear about us?" - only asked of first-time bookers; the server
  // decides (sourceRequired) and re-validates on submit.
  const [heardAbout, setHeardAbout] = useState<HeardAboutAnswer | null>(null);
  // What was on that step when the customer pressed Back, so returning shows it as they left it.
  const [heardDraft, setHeardDraft] = useState<HeardAboutDraft | null>(null);
  // True when the server bounced a finished booking back to the source step: on
  // continue, re-submit it (slot and payment are still held) instead of walking
  // the later steps again.
  const [resumeBooking, setResumeBooking] = useState(false);
  const [result, setResult] = useState<CreateBookingResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const name = STEP_EVENTS[step];
    if (name) trackBookingStep(name);
  }, [step]);

  const deadEndKind = deadEnd?.kind;
  useEffect(() => {
    if (deadEndKind === "out_of_area") trackBookingStep("book_outside_area");
    if (deadEndKind === "no_availability") trackBookingStep("book_no_times");
  }, [deadEndKind]);

  // One lookup, two shapes: the address alone (first screen, writes nothing) or the full contact
  // details (contact step: customer match, agreement / source flags, "saw open times" lead).
  const fetchAvailability = useCallback(
    async (d: { address: string } & Partial<BookingDetails>, machineCount: number) => {
      const res = await fetch("/api/booking/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...d, serviceType: SERVICE_TYPE, machineCount, adAttribution: readStoredAttribution() ?? undefined }),
      });
      return res.json();
    },
    []
  );

  // Month-picker fetch: signed context + month, nothing else (no address, no
  // geocoding). Null on any failure; the picker offers a retry.
  const monthlyCtx = availability?.monthly?.ctx;
  const loadMonth = useCallback(
    async (month: string): Promise<OfferedSlotView[] | null> => {
      if (!monthlyCtx) return null;
      try {
        const res = await fetch("/api/booking/availability/month", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ctx: monthlyCtx, month }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { slots?: OfferedSlotView[] };
        return data.slots ?? null;
      } catch {
        return null;
      }
    },
    [monthlyCtx]
  );

  function toAvailability(data: {
    machineCount: number;
    priceCents: number;
    slots: OfferedSlotView[];
    monthly?: Availability["monthly"];
    matchedCustomer?: Availability["matchedCustomer"];
    agreementRequired?: boolean;
    agreementStale?: boolean;
    sourceRequired?: boolean;
  }): Availability {
    return {
      machineCount: data.machineCount,
      priceCents: data.priceCents,
      slots: data.slots,
      monthly: data.monthly,
      matchedCustomer: data.matchedCustomer ?? null,
      agreementRequired: !!data.agreementRequired,
      agreementStale: !!data.agreementStale,
      sourceRequired: !!data.sourceRequired,
    };
  }

  // Step 1: address + machine count -> open windows.
  async function handleAddress(address: string, machineCount: number) {
    setLeadAsked(false);
    setDetails((prev) => ({ ...prev, address }));
    setMachineChoice(machineCount);
    trackBookingStep("book_address_submitted");
    setBusy(true);
    setError(null);
    try {
      const data = await fetchAvailability({ address }, machineCount);
      if (data.error) {
        setError(data.error);
        return;
      }
      if (data.status === "multi_machine") {
        setMachineChoice(maxMachines + 1);
        return;
      }
      if (data.status === "ok") {
        setAvailability(toAvailability(data));
        setChosen(null);
        setStep("slots");
      } else {
        setDeadEnd({ kind: data.status as DeadEndKind, saved: !!data.saved });
        setStep("dead_end");
      }
    } catch {
      setError("We couldn't check availability just now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const [leadAsked, setLeadAsked] = useState(false);

  // Dead-end lead capture: send the details with the address so the server saves the flagged lead
  // (and sends the same alert) exactly as before; the dead end then shows its "saved" copy.
  async function handleLeadCapture(d: BookingDetails) {
    setDetails(d);
    setBusy(true);
    setError(null);
    try {
      const data = await fetchAvailability(d, machineChoice != null && machineChoice >= 1 && machineChoice <= maxMachines ? machineChoice : 1);
      if (data.error) {
        setError(data.error);
        return;
      }
      setLeadAsked(true);
      if (data.status === "ok") {
        // A returning customer's match found times after all: carry on as a normal booking.
        setAvailability(toAvailability(data));
        setChosen(null);
        setDeadEnd(null);
        setStep("slots");
        return;
      }
      setDeadEnd({ kind: data.status as DeadEndKind, saved: !!data.saved });
    } catch {
      setError("We couldn't save your details just now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  // Consent steps still owed after the contact details, in order, then the card / payment step.
  // The submitted details are passed in explicitly: state set in the same tick is not visible to
  // the closures below yet.
  function nextAfterContact(a: Availability, d: BookingDetails) {
    if (a.sourceRequired) return setStep("source");
    if (a.agreementRequired) return setStep("agreement");
    return goToPayment(a, d);
  }

  function goToPayment(
    a: Availability,
    d: BookingDetails = details,
    c: Chosen | null = chosen,
    // Just-given consent / answer, which this render's runCreateBooking can't see yet.
    fresh?: { agreed?: boolean; answer?: HeardAboutAnswer }
  ) {
    if (!c) return setStep("slots");
    // One-time payment link customers skip the card step entirely.
    if (a.matchedCustomer?.payByLink) {
      void runCreateBooking(d, { slot: c.slot, useExistingCard: false }, null, fresh?.answer, fresh?.agreed);
      return;
    }
    setStep(a.matchedCustomer?.hasPaymentMethod ? "card" : "payment");
  }

  // Step 3: contact details for the held window -> customer match + agreement / source flags.
  async function handleContact(d: BookingDetails) {
    setDetails(d);
    setBusy(true);
    setError(null);
    try {
      const data = await fetchAvailability(d, availability?.machineCount ?? 1);
      if (data.error) {
        setError(data.error);
        return;
      }
      if (data.status === "multi_machine") {
        // A returning customer whose property has more machines on file than we take online: booked by phone.
        setMachineChoice(maxMachines + 1);
        setStep("address");
        return;
      }
      if (data.status !== "ok") {
        setDeadEnd({ kind: data.status as DeadEndKind, saved: !!data.saved });
        setStep("dead_end");
        return;
      }
      trackBookingStep("book_contact_submitted");
      const next = toAvailability(data);
      setAvailability(next);
      // Never submit an answer the server isn't asking for (e.g. the email is an existing
      // customer's), and never carry a stale acceptance.
      if (!data.sourceRequired) setHeardAbout(null);
      setAgreementAccepted(false);
      // A returning customer's stored machine count wins over what was picked on the first
      // screen. If it needs more arrival blocks, the held window may not fit: choose again.
      if (data.machineCount !== availability?.machineCount) {
        setChosen(null);
        setError(
          `Your property is set up for ${data.machineCount} ${
            data.machineCount === 1 ? "machine" : "machines"
          }, so the times below are for that. Please choose a time again.`
        );
        setStep("slots");
        return;
      }
      // A returning customer's own rate can differ from the base price shown before their details.
      // Say so before they go on, and let them re-pick (their window is kept if still open).
      if (data.priceCents !== availability?.priceCents) {
        setError(`Your rate for this visit is ${formatUsdWhole(data.priceCents)}, shown above. Choose your time again to continue.`);
        setStep("slots");
        return;
      }
      nextAfterContact(next, d);
    } catch {
      setError("We couldn't check availability just now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    payByLinkRef.current = !!availability?.matchedCustomer?.payByLink;
    frequencyRef.current = availability?.matchedCustomer?.agreementFrequency ?? "semi_annual";
    linesRef.current = availability?.matchedCustomer?.agreementLines ?? [];
    machineCountRef.current = availability?.machineCount ?? 1;
  }, [availability]);

  const runCreateBooking = useCallback(
    async (
      d: BookingDetails,
      choice: Chosen,
      pay: PaymentSetupResult | null,
      // Used when resuming right after the source step, before state has settled.
      answerOverride?: HeardAboutAnswer,
      agreedOverride?: boolean
    ) => {
      setStep("submitting");
      setError(null);
      const attribution = readStoredAttribution();
      const res = await createBooking({
        details: {
          fullName: d.fullName,
          email: d.email,
          phone: d.phone,
          address: d.address,
          iceMakerBrand: d.iceMakerBrand,
          iceMakerModel: d.iceMakerModel,
        },
        serviceType: SERVICE_TYPE,
        machineCount: machineCountRef.current,
        chosenSlot: { slotDate: choice.slot.slotDate, arrivalBlock: choice.slot.arrivalBlock },
        useExistingCard: choice.useExistingCard,
        payment: pay ? { setupIntentId: pay.setupIntentId, stripeCustomerId: pay.stripeCustomerId } : undefined,
        agreement: agreementAccepted || agreedOverride
          ? { accepted: true, version: agreementVersionFor(payByLinkRef.current ? "one_time_link" : "card_on_file", frequencyRef.current, linesRef.current) }
          : undefined,
        // The daily-quotes opt-in is no longer offered on /book.
        quotesOptIn: false,
        textOptIn: d.textOptIn,
        heardAbout: answerOverride ?? heardAbout ?? undefined,
        adAttribution: attribution ?? undefined,
        influencerToken,
      }, readMetaCookies(attribution?.fbclid));
      setResult(res);
      if (!res.ok && res.linkInvalid) {
        setLinkBlocked(res.error);
        return;
      }

      if (res.ok) {
        // Browser half of the Meta Lead (the server sent its half before returning); only when the
        // server issued an event id, i.e. a saved first-time booking, never an influencer-link one.
        if (res.booking.metaEventId) trackMetaLead(res.booking.metaEventId);
        setStep("done");
        return;
      }

      // The server says the "how did you hear about us" answer is missing or
      // invalid - back to that step; details, slot and payment are all kept.
      if (res.sourceRequired) {
        setError(res.error);
        setResumeBooking(true);
        setStep("source");
        return;
      }

      // Agreement wasn't accepted / was a stale version — back to the agreement
      // step, where the error message (incl. the "refresh" hint) is shown.
      if (res.agreementRequired) {
        setAgreementAccepted(false);
        setError(res.error);
        setStep("agreement");
        return;
      }

      // A contact field failed server validation — only the contact step can fix it.
      if (res.contactInvalid) {
        setError(res.error);
        setStep("contact");
        return;
      }

      // Slot got taken mid-flow — refresh the list and send them back to pick again.
      if (res.slotTaken) {
        const fresh = await fetchAvailability(d, machineCountRef.current);
        if (fresh.status === "ok") setAvailability(toAvailability(fresh));
        setChosen(null);
        setError(res.error);
        setStep("slots");
        return;
      }

      setError(res.error);
      setStep("slots");
    },
    [fetchAvailability, agreementAccepted, heardAbout, influencerToken]
  );

  function handleSlotContinue(slot: OfferedSlotView) {
    setChosen({ slot, useExistingCard: false });
    setError(null);
    setStep("contact");
  }

  function handleCardContinue(useExistingCard: boolean) {
    if (!chosen) return;
    const c = { slot: chosen.slot, useExistingCard };
    setChosen(c);
    if (useExistingCard) {
      void runCreateBooking(details, c, null);
    } else {
      setStep("payment");
    }
  }

  const handlePaymentComplete = useCallback(
    async (pr: PaymentSetupResult) => {
      setPayment(pr);
      if (chosen) {
        await runCreateBooking(details, chosen, pr);
      }
    },
    [details, chosen, runCreateBooking]
  );

  const paymentRequest = useMemo(
    () =>
      details.email
        ? ({
            context: "booking" as const,
            email: details.email,
            name: details.fullName,
            phone: details.phone,
          })
        : null,
    [details]
  );

  // Where "Back" goes from a given consent / payment step.
  const consentBefore = (a: Availability): Step => (a.agreementRequired ? "agreement" : a.sourceRequired ? "source" : "contact");

  // ---- render ----
  if (step === "address") {
    return (
      <AddressStep
        initialAddress={details.address || undefined}
        busy={busy}
        error={error}
        machineChoice={machineChoice}
        onMachineChoice={setMachineChoice}
        maxMachines={maxMachines}
        basePriceCents={basePriceCents}
        complimentary={complimentary}
        bookingNote={bookingNote ?? null}
        onSubmit={handleAddress}
      />
    );
  }

  // Out of area / no openings, details not saved yet (the visitor hasn't given any at this point):
  // ask for them here, then the same availability call saves the flagged lead as it always did.
  if (step === "dead_end" && deadEnd && !deadEnd.saved && (deadEnd.kind === "out_of_area" || deadEnd.kind === "no_availability") && !leadAsked) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <DeadEndNotice
          kind={deadEnd.kind}
          saved={false}
          details={{ name: "", email: "", phone: "", address: details.address, brand: "", model: "" }}
          onBack={() => {
            setDeadEnd(null);
            setError(null);
            setStep("address");
          }}
          bare
        />
        <ContactStep
          leadCapture
          initial={details}
          busy={busy}
          error={error}
          onBack={(current) => {
            setDetails(current);
            setDeadEnd(null);
            setError(null);
            setStep("address");
          }}
          onSubmit={handleLeadCapture}
        />
      </div>
    );
  }

  if (step === "dead_end" && deadEnd) {
    return (
      <DeadEndNotice
        kind={deadEnd.kind}
        saved={deadEnd.saved}
        details={{
          name: details.fullName,
          email: details.email,
          phone: details.phone,
          address: details.address,
          brand: details.iceMakerBrand,
          model: details.iceMakerModel,
        }}
        onBack={() => {
          setDeadEnd(null);
          setError(null);
          setStep("address");
        }}
      />
    );
  }

  if (linkBlocked) return <InfluencerLinkMessage message={linkBlocked} />;

  if (step === "slots" && availability) {
    return (
      <SlotStep
        slots={availability.slots}
        monthly={availability.monthly ? { info: availability.monthly, loadMonth } : undefined}
        basePriceCents={basePriceCents}
        machineCount={availability.machineCount}
        priceCents={availability.priceCents}
        complimentary={complimentary}
        initialSelected={chosen?.slot ?? null}
        busy={busy}
        error={error}
        onBack={() => {
          setError(null);
          setStep("address");
        }}
        onContinue={handleSlotContinue}
      />
    );
  }

  if (step === "contact" && availability && chosen) {
    return (
      <ContactStep
        slot={chosen.slot}
        initial={details}
        busy={busy}
        error={error}
        onBack={(current) => {
          setDetails(current);
          setError(null);
          setStep("slots");
        }}
        onSubmit={handleContact}
      />
    );
  }

  if (step === "source" && availability) {
    return (
      <HeardAboutStep
        initial={heardAbout}
        draft={heardDraft}
        error={error}
        onBack={(current) => {
          setHeardDraft(current);
          // Going back walks the later steps again instead of re-submitting a held booking.
          setResumeBooking(false);
          setError(null);
          setStep("contact");
        }}
        onContinue={(answer) => {
          setHeardAbout(answer);
          setHeardDraft(null);
          setError(null);
          if (resumeBooking && chosen) {
            setResumeBooking(false);
            void runCreateBooking(details, chosen, payment, answer);
            return;
          }
          if (availability.agreementRequired) setStep("agreement");
          else goToPayment(availability, details, chosen, { answer });
        }}
      />
    );
  }

  if (step === "agreement" && availability) {
    return (
      <AgreementStep
        payByLink={!!availability.matchedCustomer?.payByLink}
        frequency={availability.matchedCustomer?.agreementFrequency}
        lines={availability.matchedCustomer?.agreementLines}
        staleAcceptance={availability.agreementStale}
        error={error}
        onBack={() => {
          setError(null);
          setStep(availability.sourceRequired ? "source" : "contact");
        }}
        onContinue={() => {
          trackBookingStep("book_agreement_accepted");
          setAgreementAccepted(true);
          setError(null);
          goToPayment(availability, details, chosen, { agreed: true });
        }}
      />
    );
  }

  if (step === "card" && availability && chosen) {
    return (
      <CardChoice
        paymentDisplay={availability.matchedCustomer?.paymentDisplay ?? null}
        error={error}
        onBack={() => {
          setError(null);
          setStep(consentBefore(availability));
        }}
        onContinue={handleCardContinue}
      />
    );
  }

  if (step === "payment" && paymentRequest && availability) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <h1 style={{ fontSize: 22, margin: 0 }}>Payment</h1>
        <p style={{ color: "var(--color-fg-muted)", margin: 0 }}>
          {complimentary ? "Your first cleaning is complimentary. We save your card for future visits; it is not charged today." : "We charge your card after each visit — nothing now."}
        </p>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <PaymentSetup
          request={paymentRequest}
          onComplete={handlePaymentComplete}
          submitLabel="Confirm booking"
          completingLabel="Booking your visit…"
        />
        <button
          type="button"
          onClick={() => {
            setError(null);
            setStep(availability.matchedCustomer?.hasPaymentMethod ? "card" : consentBefore(availability));
          }}
          style={{ ...secondaryButtonStyle, width: "auto" }}
        >
          Back
        </button>
      </div>
    );
  }

  if (step === "submitting") {
    return <p style={{ color: "var(--color-fg-muted)" }}>Booking your visit…</p>;
  }

  if (step === "done" && result?.ok) {
    return (
      <BookedConfirmation
        scheduledDate={result.booking.scheduledDate}
        blockLabel={result.booking.blockLabel}
        address={details.address}
        token={result.booking.token}
      />
    );
  }

  return <ErrorBanner>Something went wrong. Please refresh and start over.</ErrorBanner>;
}

// A returning customer with a card on file: use it, or a different one for this property.
// (Moved here from the slot step, now that the customer is only identified after a window is chosen.)
function CardChoice({
  paymentDisplay,
  error,
  onBack,
  onContinue,
}: {
  paymentDisplay: string | null;
  error: string | null;
  onBack: () => void;
  onContinue: (useExistingCard: boolean) => void;
}) {
  const [useExisting, setUseExisting] = useState(true);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <h1 style={{ fontSize: 22, margin: 0 }}>Payment</h1>
      <p style={{ color: "var(--color-fg-muted)", margin: 0 }}>
        We charge your card after each visit — nothing now.
      </p>
      <div
        style={{
          border: "1px solid var(--color-border)",
          borderRadius: "var(--radius)",
          padding: "var(--space-3)",
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-2)",
        }}
      >
        <label htmlFor="card-existing" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
          <input id="card-existing" type="radio" name="card-choice" checked={useExisting} onChange={() => setUseExisting(true)} />
          Use my card on file {paymentDisplay ? `(${paymentDisplay})` : ""}
        </label>
        <label htmlFor="card-different" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
          <input id="card-different" type="radio" name="card-choice" checked={!useExisting} onChange={() => setUseExisting(false)} />
          Use a different card for this property
        </label>
      </div>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <button
          type="button"
          onClick={onBack}
          style={{ ...secondaryButtonStyle, width: "auto", flex: "0 0 auto", padding: "14px 16px" }}
        >
          Back
        </button>
        <button type="button" onClick={() => onContinue(useExisting)} style={buttonStyle}>
          {useExisting ? "Book this time" : "Continue to payment"}
        </button>
      </div>
    </div>
  );
}
