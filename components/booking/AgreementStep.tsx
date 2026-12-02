"use client";

import { useState } from "react";
import { buttonStyle, secondaryButtonStyle, ErrorBanner } from "@/components/ui/form";
import { AgreementText } from "./AgreementText";
import type { AgreementFrequency, FrequencyLine } from "@/lib/agreement";

// Wording lives here (not lib/agreement.data.json) — it's UI consent copy that
// summarizes the agreement, not part of the agreement text itself.
const CONSENT_LABEL =
  "I have read and agree to the Uinta Ice Co. Service Agreement, including " +
  "recurring semi-annual service, charges to my card on file after each visit, " +
  "and the $50 fee if we can't safely get in.";

// One-time payment link customers never have a card on file, so the consent line
// must not say they do.
const CONSENT_LABEL_PAY_BY_LINK =
  "I have read and agree to the Uinta Ice Co. Service Agreement, including " +
  "recurring semi-annual service, paying for each visit by card through the payment link " +
  "emailed to me after the visit (my card details are not saved), and the $50 fee if we cannot safely get in.";

export function AgreementStep({
  staleAcceptance,
  error,
  onBack,
  onContinue,
  payByLink = false,
  frequency = "semi_annual",
  lines = [],
}: {
  // true = a matched customer who accepted an older version and must re-accept.
  staleAcceptance: boolean;
  error: string | null;
  onBack: () => void;
  onContinue: () => void;
  // One-time payment link customer: no card on file, so different consent wording.
  payByLink?: boolean;
  // The frequency the customer is signing for (see lib/agreement.ts). Defaults to
  // semi-annual, which is the text and consent wording every existing flow shows.
  frequency?: AgreementFrequency;
  lines?: readonly FrequencyLine[];
}) {
  // The checkbox is available from the start: the whole agreement is on screen
  // (a bordered, scrollable box on wider screens, plain page flow on phones) and
  // Continue stays locked until the box is ticked. The version and acceptance
  // timestamp are recorded by the booking action exactly as before.
  const [agreed, setAgreed] = useState(false);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <div>
        <h1 style={{ fontSize: 22, margin: 0 }}>Service agreement</h1>
        <p style={{ color: "var(--color-fg-muted)", margin: "4px 0 0" }}>
          Please read the agreement below. It covers the recurring service, how
          your card is used, and what happens if we can&apos;t get in.
        </p>
      </div>

      {staleAcceptance && (
        <div
          role="status"
          style={{
            background: "var(--color-warning-bg)",
            color: "var(--color-warning)",
            padding: "var(--space-3)",
            borderRadius: "var(--radius)",
            fontSize: 14,
            lineHeight: 1.5,
          }}
        >
          We&apos;ve updated our Service Agreement since your last visit. Please
          review the current version and accept it to continue.
        </div>
      )}

      <div
        className="agreement-box"
        tabIndex={0}
        role="region"
        aria-label="Service agreement"
        style={{
          border: "1px solid var(--color-border)",
          borderRadius: "var(--radius)",
          padding: "var(--space-4)",
          background: "var(--color-bg)",
        }}
      >
        <AgreementText mode={payByLink ? "one_time_link" : "card_on_file"} frequency={frequency} lines={lines} />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <label
          style={{
            display: "flex",
            gap: 10,
            alignItems: "flex-start",
            fontSize: 14,
            lineHeight: 1.5,
            color: "var(--color-fg)",
            cursor: "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            style={{ marginTop: 3, width: 18, height: 18, flexShrink: 0 }}
          />
          <span>
            {(payByLink ? CONSENT_LABEL_PAY_BY_LINK : CONSENT_LABEL).replace(
              // Only the semi-annual wording names a frequency; annual/mixed say just "recurring service".
              "recurring semi-annual service",
              frequency === "semi_annual"
                ? "recurring semi-annual service"
                : frequency === "one_time"
                  ? "a one-time service visit"
                  : "recurring service"
            )}
          </span>
        </label>
      </div>

      {error && <ErrorBanner>{error}</ErrorBanner>}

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
        <button
          type="button"
          disabled={!agreed}
          onClick={onContinue}
          style={{ ...buttonStyle, opacity: agreed ? 1 : 0.6 }}
        >
          Continue
        </button>
      </div>
    </div>
  );
}
