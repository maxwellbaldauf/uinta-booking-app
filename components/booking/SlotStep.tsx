"use client";

import { useState } from "react";
import { buttonStyle, secondaryButtonStyle, ErrorBanner } from "@/components/ui/form";
import { SlotGrid, type OfferedSlotView } from "./SlotGrid";
import { MonthSlotPicker, type MonthlyInfo } from "./MonthSlotPicker";
import { formatUsdWhole } from "@/lib/settings";
import { visitDurationText } from "@/lib/schedule/blocks";

export type { OfferedSlotView };

export function SlotStep({
  slots,
  monthly,
  basePriceCents,
  machineCount,
  priceCents,
  complimentary,
  initialSelected,
  busy,
  error,
  onBack,
  onContinue,
}: {
  slots: OfferedSlotView[];
  // Present when the business has a booking horizon (month-at-a-time picker).
  monthly?: { info: MonthlyInfo; loadMonth: (month: string) => Promise<OfferedSlotView[] | null> };
  basePriceCents: number | null;
  machineCount: number;
  // The per-visit total the server worked out for this booking (preferred over basePriceCents).
  priceCents: number | null;
  // Private influencer link: the first visit is free, so the visit price shown is $0.
  complimentary?: boolean;
  // The window picked before (coming back from the contact step) stays selected.
  initialSelected?: OfferedSlotView | null;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onContinue: (slot: OfferedSlotView) => void;
}) {
  const [selected, setSelected] = useState<OfferedSlotView | null>(initialSelected ?? null);

  const totalCents = priceCents ?? (basePriceCents != null ? basePriceCents * machineCount : null);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <div>
        <h1 style={{ fontSize: 22, margin: 0 }}>Choose a time</h1>
        <p style={{ color: "var(--color-fg-muted)", margin: "4px 0 0" }}>
          {machineCount > 1
            ? "Each time shown is your arrival window (the last time of the day is a 90-minute window)."
            : "We'll give you a 90-minute arrival window."}
        </p>
        {complimentary ? (
          <p style={{ color: "var(--color-fg-muted)", margin: "4px 0 0" }}>
            Your first cleaning: $0 (complimentary), {visitDurationText(machineCount)}.
          </p>
        ) : totalCents != null && (
          <p style={{ color: "var(--color-fg-muted)", margin: "4px 0 0" }}>
            {machineCount > 1
              ? `Cleaning is ${formatUsdWhole(totalCents)} per visit for ${machineCount} machines, ${visitDurationText(machineCount)}.`
              : `Cleaning is ${formatUsdWhole(totalCents)} per visit, ${visitDurationText(1)}.`}
          </p>
        )}
      </div>

      {monthly ? (
        <MonthSlotPicker
          initialSlots={slots}
          monthly={monthly.info}
          loadMonth={monthly.loadMonth}
          selected={selected}
          onSelect={setSelected}
        />
      ) : (
        <SlotGrid slots={slots} selected={selected} onSelect={setSelected} />
      )}

      {error && <ErrorBanner>{error}</ErrorBanner>}

      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <button
          type="button"
          onClick={onBack}
          style={{ ...secondaryButtonStyle, width: "auto", flex: "0 0 auto", padding: "14px 16px" }}
        >
          Back
        </button>
        <button
          type="button"
          disabled={!selected || busy}
          onClick={() => selected && onContinue(selected)}
          style={{ ...buttonStyle, opacity: !selected || busy ? 0.6 : 1 }}
        >
          {busy ? "Working…" : "Continue"}
        </button>
      </div>
    </div>
  );
}
