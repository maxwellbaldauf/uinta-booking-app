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
// visit needs, so it is asked before any times are looked up. 1 and 2 continue online; "3 or more"
// is booked by phone, so it shows a call-or-text message and cannot be submitted. A returning
// customer's stored count (if they already have this property) is applied by the server once their
// contact details come in.
export type MachineChoice = 1 | 2 | 3;
const MACHINE_OPTIONS: { value: MachineChoice; label: string }[] = [
  { value: 1, label: "1" },
  { value: 2, label: "2" },
  { value: 3, label: "3 or more" },
];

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
  basePriceCents: number | null;
  complimentary?: boolean;
  bookingNote?: string | null;
  onSubmit: (address: string, machineCount: 1 | 2) => void;
}) {
  const quote = bookingPageTestimonial();
  const [address, setAddress] = useState(initialAddress ?? "");
  // A field's message shows after its first blur, then clears live as the value becomes valid.
  // A prefilled address (coming back from a later step) is validated right away.
  const [touched, setTouched] = useState(!!initialAddress);

  const addressError =
    validateContact({ fullName: "x", email: "x@x.co", phone: "8015550100", address }).address ?? null;
  const machinesOk = machineChoice === 1 || machineChoice === 2;
  const canSubmit = !addressError && machinesOk && !busy;
  const shownError = touched ? addressError : null;

  const missing: string[] = [];
  if (addressError) missing.push("your street address");
  if (machineChoice == null) missing.push("how many ice machines");
  const missingLine =
    missing.length === 0 ? null : `Add ${missing.join(" and ")} to continue`;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit || (machineChoice !== 1 && machineChoice !== 2)) return;
    onSubmit(address.trim(), machineChoice);
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}
    >
      <div>
        <h1 style={{ fontSize: 22, margin: 0 }}>Book a cleaning</h1>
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
        <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
          {MACHINE_OPTIONS.map((o) => {
            const selected = machineChoice === o.value;
            return (
              <label
                key={o.value}
                htmlFor={`book-machines-${o.value}`}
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
                  id={`book-machines-${o.value}`}
                  type="radio"
                  name="machines"
                  value={o.value}
                  checked={selected}
                  onChange={() => onMachineChoice(o.value)}
                  style={{ width: 20, height: 20, flexShrink: 0, margin: 0 }}
                />
                <span style={{ whiteSpace: "nowrap" }}>{o.label}</span>
              </label>
            );
          })}
        </div>
        {machineChoice === 3 && (
          <p role="status" style={{ margin: 0, color: "var(--color-fg-muted)" }}>
            For three or more machines, we book directly. Call or text{" "}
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
