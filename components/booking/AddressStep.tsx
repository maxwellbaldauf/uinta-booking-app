"use client";

import { useState, type FormEvent } from "react";
import { Field, buttonStyle, ErrorBanner } from "@/components/ui/form";
import { validateContact } from "@/lib/contactValidation";
import { formatUsdWhole } from "@/lib/settings";
import { AddressAutocompleteField } from "./AddressAutocompleteField";
import { NAP } from "@/lib/site";
import { GoogleBadge } from "@/components/marketing/GoogleBadge";
import { bookingPageTestimonial } from "@/content/testimonials";

// "How many ice machines?" lives on the first screen: the count decides how many arrival blocks a
// visit needs, so it is asked before any times are looked up. 1..maxMachines continue online (the
// business's own limit: Uinta 6); one more tile, "<max+1> or more", is booked by phone, so it shows a
// call-or-text message and cannot be submitted. A returning customer's stored count (if they already
// have this property) is applied by the server once their contact details come in.
export type MachineChoice = number;

// Contact details, collected on the step after a window is chosen.
export type BookingDetails = {
  fullName: string;
  email: string;
  phone: string;
  address: string;
  iceMakerBrand: string;
  iceMakerModel: string;
  // Optional, unchecked by default: "Text me about my appointments and invoices."
  textOptIn: boolean;
};

export const EMPTY_DETAILS: BookingDetails = {
  fullName: "",
  email: "",
  phone: "",
  address: "",
  iceMakerBrand: "",
  iceMakerModel: "",
  textOptIn: false,
};

// First screen: property address and machine count only. Submitting looks up open windows.
export function AddressStep({
  initialAddress,
  busy,
  error,
  machineChoice,
  onMachineChoice,
  maxMachines,
  basePriceCents,
  complimentary,
  bookingNote,
  onSubmit,
}: {
  initialAddress?: string;
  busy: boolean;
  error: string | null;
  machineChoice: MachineChoice | null;
  onMachineChoice: (choice: MachineChoice) => void;
  // Most machines this business books online; choosing maxMachines + 1 means "more than that".
  maxMachines: number;
  basePriceCents: number | null;
  complimentary?: boolean;
  bookingNote?: string | null;
  onSubmit: (address: string, machineCount: number) => void;
}) {
  const quote = bookingPageTestimonial();
  const [address, setAddress] = useState(initialAddress ?? "");
  // A field's message shows after its first blur, then clears live as the value becomes valid.
  // A prefilled address (coming back from a later step) is validated right away.
  const [touched, setTouched] = useState(!!initialAddress);

  const addressError =
    validateContact({ fullName: "x", email: "x@x.co", phone: "8015550100", address }).address ?? null;
  const machinesOk = machineChoice != null && machineChoice >= 1 && machineChoice <= maxMachines;
  // A business that takes at most 2 machines online keeps the original two-radios-plus-"3 or more" look unchanged.
  const legacyPicker = maxMachines <= 2;
  const tooMany = machineChoice != null && machineChoice > maxMachines;
  const options = Array.from({ length: maxMachines + 1 }, (_, i) => i + 1);
  const canSubmit = !addressError && machinesOk && !busy;
  const shownError = touched ? addressError : null;

  const missing: string[] = [];
  if (addressError) missing.push("your street address");
  if (machineChoice == null) missing.push("how many ice machines");
  const missingLine =
    missing.length === 0 ? null : `Add ${missing.join(" and ")} to continue`;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit || machineChoice == null) return;
    onSubmit(address.trim(), machineChoice);
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}
    >
      <div>
        <h1 style={{ fontSize: 22, margin: 0 }}>Book an ice machine cleaning</h1>
        {/* Same facts as "How a cleaning works" below the form: keep them in step. */}
        <p style={{ color: "var(--color-fg-muted)", margin: "4px 0 0", fontSize: 14 }}>
          At your home, about an hour per machine. Questions? Call or text{" "}
          <a href={NAP.phoneHref} style={{ color: "inherit", whiteSpace: "nowrap" }}>
            {NAP.phoneDisplay}
          </a>
          .
        </p>
        {basePriceCents != null && (
          <p style={{ color: "var(--color-fg-muted)", margin: "4px 0 0", fontSize: 14 }}>
            {complimentary
              ? `Your first cleaning is complimentary. After that, cleanings are ${formatUsdWhole(basePriceCents)} per machine per visit.`
              : `${formatUsdWhole(basePriceCents)} per machine. Nothing charged today.`}
          </p>
        )}
        <div className="book-trust">
          {bookingNote && <p className="book-trust__note">{bookingNote}</p>}
          {/* Same guarantee as the home page ("Why Homeowners Call Us"): keep the wording in step if it changes. */}
          <p>Not satisfied? We come back and clean it again at no charge.</p>
          <GoogleBadge />
        </div>
      </div>

      <Field
        label="Property address"
        htmlFor="book-address"
        hint="Start typing and pick your address from the list"
        error={shownError}
        errorId="book-address-error"
      >
        <AddressAutocompleteField
          id="book-address"
          value={address}
          onChange={setAddress}
          onBlur={() => setTouched(true)}
          invalid={!!shownError}
          describedBy={shownError ? "book-address-error" : undefined}
        />
      </Field>

      <fieldset
        style={{ border: "none", margin: 0, padding: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
      >
        <legend style={{ padding: 0, marginBottom: "var(--space-2)", fontSize: 14, fontWeight: 600 }}>
          How many ice machines?
        </legend>
        {legacyPicker ? (
          <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
            {options.map((n) => {
              const selected = machineChoice === n;
              return (
                <label
                  key={n}
                  htmlFor={`book-machines-${n}`}
                  style={{
                    display: "flex",
                    gap: 10,
                    alignItems: "center",
                    minHeight: 48,
                    padding: "10px var(--space-4)",
                    cursor: "pointer",
                    fontSize: 16,
                    flex: "1 1 0",
                    border: `1px solid ${selected ? "var(--color-primary)" : "var(--color-border)"}`,
                    background: selected ? "var(--color-bg-subtle)" : "var(--color-bg)",
                    borderRadius: "var(--radius)",
                  }}
                >
                  <input
                    id={`book-machines-${n}`}
                    type="radio"
                    name="machines"
                    value={n}
                    checked={selected}
                    onChange={() => onMachineChoice(n)}
                    style={{ width: 20, height: 20, flexShrink: 0, margin: 0 }}
                  />
                  <span style={{ whiteSpace: "nowrap" }}>{n === maxMachines + 1 ? `${n} or more` : n}</span>
                </label>
              );
            })}
          </div>
        ) : (
          <div className="machine-picker">
            {options.map((n) => {
              const more = n === maxMachines + 1;
              const selected = machineChoice === n;
              return (
                <label
                  key={n}
                  htmlFor={`book-machines-${n}`}
                  className={`machine-picker__tile${selected ? " machine-picker__tile--on" : ""}`}
                >
                  <input
                    id={`book-machines-${n}`}
                    type="radio"
                    name="machines"
                    value={n}
                    checked={selected}
                    onChange={() => onMachineChoice(n)}
                    className="machine-picker__input"
                  />
                  <span aria-hidden="true">{more ? `${n}+` : n}</span>
                  <span className="machine-picker__sr">{more ? `${n} or more machines` : n === 1 ? "1 machine" : `${n} machines`}</span>
                </label>
              );
            })}
          </div>
        )}
        {tooMany && (
          <p role="status" style={{ margin: 0, color: "var(--color-fg-muted)" }}>
            {legacyPicker ? "For three or more machines" : `For ${machineChoice} or more machines`}, we book directly. Call or text{" "}
            <a href={NAP.phoneHref}>{NAP.phoneDisplay}</a> and we&apos;ll set it up with you.
          </p>
        )}
      </fieldset>

      {error && <ErrorBanner>{error}</ErrorBanner>}

      {missingLine && (
        <p style={{ margin: 0, fontSize: 13, color: "var(--color-fg-muted)" }}>{missingLine}</p>
      )}

      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <button type="submit" disabled={!canSubmit} style={{ ...buttonStyle, opacity: canSubmit ? 1 : 0.6 }}>
          {busy ? "Checking availability…" : "See available times"}
        </button>
      </div>

      {quote && (
        <figure className="book-quote">
          <blockquote>{quote.quote}</blockquote>
          <figcaption>{quote.displayName}</figcaption>
        </figure>
      )}
    </form>
  );
}
