"use client";

import { useState, type FormEvent } from "react";
import {
  Field,
  inputStyle,
  invalidInputStyle,
  buttonStyle,
  secondaryButtonStyle,
  ErrorBanner,
} from "@/components/ui/form";
import { validateContact, type ContactFields } from "@/lib/contactValidation";
import { formatSlotDate, type OfferedSlotView } from "./SlotGrid";
import type { BookingDetails } from "./AddressStep";

// Second screen of /book, shown right after a window is chosen: who the chosen window is for.
// The address was already given on the first screen; only name, email, phone and the optional
// ice maker brand / model are asked here.
export function ContactStep({
  slot,
  leadCapture,
  initial,
  busy,
  error,
  onBack,
  onSubmit,
}: {
  // Set at an out-of-area / no-openings dead end: no window is held, the details are asked for
  // so we can follow up (the server saves them as a flagged lead).
  slot?: OfferedSlotView;
  leadCapture?: boolean;
  initial: BookingDetails;
  busy: boolean;
  error: string | null;
  // Passes back what has been typed so far, so going back and forward keeps it.
  onBack: (current: BookingDetails) => void;
  onSubmit: (details: BookingDetails) => void;
}) {
  const [d, setD] = useState<BookingDetails>(initial);
  const set =
    (k: Exclude<keyof BookingDetails, "textOptIn">) =>
    (e: { target: { value: string } }) =>
      setD((prev) => ({ ...prev, [k]: e.target.value }));

  // A field's message shows after its first blur, then clears live as the value becomes valid.
  // Prefilled values (coming back from a later step) are validated right away, so a server-side
  // rejection points at the offending field.
  const hadValues = !!(initial.fullName || initial.email || initial.phone);
  const [touched, setTouched] = useState<
    Partial<Record<keyof ContactFields, boolean>>
  >(hadValues ? { fullName: true, email: true, phone: true } : {});
  const touch = (k: keyof ContactFields) => () =>
    setTouched((t) => ({ ...t, [k]: true }));

  const errors = validateContact(d);
  const contactValid = !errors.fullName && !errors.email && !errors.phone;
  const canSubmit = contactValid && !busy;
  const shown = (k: "fullName" | "email" | "phone") =>
    touched[k] ? (errors[k] ?? null) : null;
  const fieldProps = (k: "fullName" | "email" | "phone") => {
    const msg = shown(k);
    return {
      id: `contact-${k}`,
      onBlur: touch(k),
      "aria-invalid": msg ? true : undefined,
      "aria-describedby": msg ? `contact-${k}-error` : undefined,
      style: msg ? { ...inputStyle, ...invalidInputStyle } : inputStyle,
    };
  };

  const missing: string[] = [];
  if (errors.fullName) missing.push("your name");
  if (errors.email) missing.push("a valid email");
  if (errors.phone) missing.push("a valid phone number");
  const missingLine =
    missing.length === 0
      ? null
      : `Add ${missing.length > 1 ? `${missing.slice(0, -1).join(", ")} and ${missing[missing.length - 1]}` : missing[0]} to continue`;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit({
      ...d,
      fullName: d.fullName.trim(),
      email: d.email.trim(),
      phone: d.phone.trim(),
      iceMakerBrand: d.iceMakerBrand.trim(),
      iceMakerModel: d.iceMakerModel.trim(),
    });
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-4)",
      }}
    >
      <div>
        <h1 style={{ fontSize: 22, margin: 0 }}>
          {slot ? "Your time" : "Leave your details"}
        </h1>
        <p style={{ color: "var(--color-fg-muted)", margin: "4px 0 0" }}>
          {slot
            ? `${formatSlotDate(slot.slotDate)}, ${slot.blockLabel}. Add your details and you're nearly booked. Nothing charged today.`
            : "Add your details and we'll reach out."}
        </p>
      </div>

      <Field
        label="Your name"
        htmlFor="contact-fullName"
        error={shown("fullName")}
        errorId="contact-fullName-error"
      >
        <input
          {...fieldProps("fullName")}
          value={d.fullName}
          onChange={set("fullName")}
          autoComplete="name"
        />
      </Field>
      <Field
        label="Email"
        htmlFor="contact-email"
        error={shown("email")}
        errorId="contact-email-error"
      >
        <input
          {...fieldProps("email")}
          type="email"
          inputMode="email"
          value={d.email}
          onChange={set("email")}
          autoComplete="email"
        />
      </Field>
      <Field
        label="Phone"
        htmlFor="contact-phone"
        error={shown("phone")}
        errorId="contact-phone-error"
      >
        <input
          {...fieldProps("phone")}
          type="tel"
          inputMode="tel"
          value={d.phone}
          onChange={set("phone")}
          autoComplete="tel"
        />
      </Field>
      {!leadCapture && (
        <label
          htmlFor="contact-textOptIn"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 10,
            fontSize: 14,
            lineHeight: 1.4,
            color: "var(--color-fg-muted)",
            marginTop: -8,
            minHeight: 44,
          }}
        >
          <input
            id="contact-textOptIn"
            type="checkbox"
            checked={d.textOptIn}
            onChange={(e) =>
              setD((prev) => ({ ...prev, textOptIn: e.target.checked }))
            }
            style={{ marginTop: 3, width: 20, height: 20, flex: "0 0 auto" }}
          />
          <span>
            Text me about my appointments and invoices. Msg &amp; data rates may
            apply. Reply STOP to opt out.
          </span>
        </label>
      )}
      {!leadCapture && (
        <>
          <Field
            label="Ice maker brand"
            htmlFor="contact-brand"
            hint="Optional"
          >
            <input
              id="contact-brand"
              style={inputStyle}
              value={d.iceMakerBrand}
              onChange={set("iceMakerBrand")}
            />
          </Field>
          <Field
            label="Ice maker model"
            htmlFor="contact-model"
            hint="Optional"
          >
            <input
              id="contact-model"
              style={inputStyle}
              value={d.iceMakerModel}
              onChange={set("iceMakerModel")}
            />
          </Field>
        </>
      )}

      {error && <ErrorBanner>{error}</ErrorBanner>}

      {missingLine && (
        <p style={{ margin: 0, fontSize: 13, color: "var(--color-fg-muted)" }}>
          {missingLine}
        </p>
      )}

      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <button
          type="button"
          onClick={() => onBack(d)}
          style={{
            ...secondaryButtonStyle,
            width: "auto",
            flex: "0 0 auto",
            padding: "14px 16px",
          }}
        >
          Back
        </button>
        <button
          type="submit"
          disabled={!canSubmit}
          style={{ ...buttonStyle, opacity: canSubmit ? 1 : 0.6 }}
        >
          {busy
            ? leadCapture
              ? "Saving…"
              : "Checking…"
            : leadCapture
              ? "Save my details"
              : "Book this time"}
        </button>
      </div>
    </form>
  );
}
