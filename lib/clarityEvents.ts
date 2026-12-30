// Booking-step markers for Microsoft Clarity. Every step lives on /book, so without these Clarity
// cannot show where people stop. Names only: never pass anything a visitor typed.
export type BookingEvent =
  | "book_address_submitted"
  | "book_times_shown"
  | "book_time_picked"
  | "book_contact_submitted"
  | "book_source_shown"
  | "book_agreement_shown"
  | "book_agreement_accepted"
  | "book_card_shown"
  | "book_booked"
  | "book_outside_area"
  | "book_no_times";

// A no-op when Clarity is not loaded (not configured, opted out, or a Stripe 3DS return).
export function trackBookingStep(name: BookingEvent) {
  if (typeof window === "undefined") return;
  window.clarity?.("event", name);
}
