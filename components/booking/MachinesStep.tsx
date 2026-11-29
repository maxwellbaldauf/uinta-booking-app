"use client";

import { useState } from "react";
import { buttonStyle, secondaryButtonStyle } from "@/components/ui/form";
import { NAP } from "@/lib/site";

// "How many ice machines?" - shown right after the contact details, before any
// times are looked up (the number of machines decides how many arrival blocks a
// visit needs). 1 and 2 continue online; "3 or more" is booked by phone, so it
// ends here with a call-or-text message and nothing is booked or saved.
// A returning customer's stored count (if they already have this property) is
// applied by the server regardless of the choice made here.
export type MachineChoice = 1 | 2 | 3;

const OPTIONS: { value: MachineChoice; label: string }[] = [
  { value: 1, label: "1" },
  { value: 2, label: "2" },
  { value: 3, label: "3 or more" },
];

export function MachinesStep({
  initial,
  busy,
  error,
  onBack,
  onContinue,
}: {
  initial: MachineChoice | null;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onContinue: (choice: 1 | 2) => void;
}) {
  const [choice, setChoice] = useState<MachineChoice | null>(initial);
  const [callToBook, setCallToBook] = useState(initial === 3);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (choice == null) return;
    if (choice === 3) {
      setCallToBook(true);
      return;
    }
    onContinue(choice);
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}
    >
      <fieldset
        style={{
          border: "none",
          margin: 0,
          padding: 0,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-3)",
        }}
      >
        <legend style={{ padding: 0, marginBottom: "var(--space-3)" }}>
          <span style={{ fontSize: 22, fontWeight: 600 }}>How many ice machines?</span>
        </legend>

        {error && (
          <div role="alert" style={{ fontSize: 14, fontWeight: 600 }}>
            <span aria-hidden="true">! </span>
            {error}
          </div>
        )}

        {OPTIONS.map((o) => {
          const selected = choice === o.value;
          return (
            <label
              key={o.value}
              style={{
                display: "flex",
                gap: 12,
                alignItems: "center",
                minHeight: 48,
                padding: "10px var(--space-4)",
                cursor: "pointer",
                fontSize: 16,
                border: `1px solid ${selected ? "var(--color-primary)" : "var(--color-border)"}`,
                background: selected ? "var(--color-bg-subtle)" : "var(--color-bg)",
                borderRadius: "var(--radius)",
              }}
            >
              <input
                type="radio"
                name="machines"
                value={o.value}
                checked={selected}
                onChange={() => {
                  setChoice(o.value);
                  setCallToBook(false);
                }}
                style={{ width: 20, height: 20, flexShrink: 0, margin: 0 }}
              />
              <span>{o.label}</span>
            </label>
          );
        })}
      </fieldset>

      {callToBook && (
        <p role="status" style={{ margin: 0, color: "var(--color-fg-muted)" }}>
          For three or more machines, we book directly. Call or text{" "}
          <a href={NAP.phoneHref}>{NAP.phoneDisplay}</a> and we&apos;ll set it up with you.
        </p>
      )}

      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <button
          type="button"
          onClick={onBack}
          style={{
            ...secondaryButtonStyle,
            width: "auto",
            flex: "0 0 auto",
            padding: "14px 16px",
          }}
        >
          Back
        </button>
        {!callToBook && (
          <button type="submit" style={buttonStyle} disabled={choice == null || busy}>
            {busy ? "Checking availability…" : "Continue"}
          </button>
        )}
      </div>
    </form>
  );
}
