// Dated notes shown on the first screen of /book. Add a note ONLY for a real, confirmed promotion or
// capacity window. A note shows from the start of `from` through the end of `through` (both inclusive,
// YYYY-MM-DD) in the BUSINESS's timezone, then disappears on its own; nothing to clean up afterwards.
// If two windows overlap, the one with the latest `from` is shown.
export type BookingNote = {
  from: string;
  through: string;
  text: string;
};

export const BOOKING_NOTES: readonly BookingNote[] = [
  { from: "2026-12-07", through: "2026-12-18", text: "Holiday openings through Dec 18." },
];

// `today` is the business-local date (todayISODate(await businessTz())), YYYY-MM-DD. ISO dates sort
// as plain strings, so no Date math is needed. Returns the note's text, or null when none is active.
export function activeBookingNote(today: string, notes: readonly BookingNote[] = BOOKING_NOTES): string | null {
  let best: BookingNote | null = null;
  for (const n of notes) {
    if (n.from <= today && today <= n.through && (!best || n.from > best.from)) best = n;
  }
  return best ? best.text : null;
}
