// The "we got your booking" text for an online booking, sent alongside the confirmation email.
// Never throws and never blocks the booking; see lib/texts/quo.ts.
import { businessDb, getBusiness } from "@/lib/tenant/business";
import { bookingText, sendCustomerText, type TextResult } from "@/lib/texts/quo";

export async function sendBookingConfirmationText(a: {
  customerId: string;
  jobId: string;
  name: string | null;
  visitDate: string;
  window: string;
}): Promise<TextResult> {
  try {
    const business = await getBusiness();
    return await sendCustomerText({
      db: businessDb(),
      businessSlug: business.slug,
      customerId: a.customerId,
      jobId: a.jobId,
      kind: "booking",
      dedupeKey: `booking:${a.jobId}`,
      build: (first) => bookingText({ name: a.name, visitDate: a.visitDate, window: a.window, first }),
    });
  } catch (err) {
    console.error("texts: booking text failed", err, { jobId: a.jobId });
    return { status: "failed", reason: "failed (unexpected error)" };
  }
}
