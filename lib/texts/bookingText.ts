// The "we got your booking" text for an online booking, sent alongside the confirmation email.
// Never throws and never blocks the booking; see lib/texts/quo.ts.
import { businessDb, getBusiness } from "@/lib/tenant/business";
import { getAppBaseUrl } from "@/lib/url";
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
    // The same manage link and calendar invite the confirmation email carries, as links.
    const { data: job } = await businessDb().from("jobs").select("access_token").eq("id", a.jobId).maybeSingle();
    const baseUrl = job?.access_token ? await getAppBaseUrl() : null;
    return await sendCustomerText({
      db: businessDb(),
      businessSlug: business.slug,
      customerId: a.customerId,
      jobId: a.jobId,
      kind: "booking",
      dedupeKey: `booking:${a.jobId}`,
      build: (first) =>
        bookingText({
          name: a.name,
          visitDate: a.visitDate,
          window: a.window,
          manageLink: baseUrl ? `${baseUrl}/visit/${job?.access_token}` : null,
          calendarLink: baseUrl ? `${baseUrl}/visit/${job?.access_token}/calendar.ics` : null,
          first,
        }),
    });
  } catch (err) {
    console.error("texts: booking text failed", err, { jobId: a.jobId });
    return { status: "failed", reason: "failed (unexpected error)" };
  }
}
