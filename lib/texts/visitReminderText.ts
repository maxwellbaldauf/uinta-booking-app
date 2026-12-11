// The pre-visit reminder TEXT (30-day annual, 7-day, 24-hour), sent alongside the reminder email by the pre-visit sweep.
// Same content as the email: the visit, address, the reschedule/manage link (NO price: owner rule, no text ever states a price), and (30-day) the expiring-card update link.
// Independent of the email, so a text-only customer is reminded too. Never throws; see lib/texts/quo.ts.
// Relative imports only: the sweep is bundled as a Netlify function.
import { businessDb, getBusiness } from "../tenant/business";
import { sendCustomerText, visitReminderText, type TextResult } from "./quo";

export async function sendVisitReminderText(a: {
  kind: "30day" | "7day" | "24hr";
  customerId: string;
  jobId: string;
  name: string | null;
  visitDate: string;
  window: string;
  address: string;
  manageLink: string;
  card: { label: string; link: string } | null;
}): Promise<TextResult> {
  try {
    const business = await getBusiness();
    return await sendCustomerText({
      db: businessDb(),
      businessSlug: business.slug,
      customerId: a.customerId,
      jobId: a.jobId,
      kind: "visit_reminder",
      // One per reminder type per visit date: a reschedule to a new date earns fresh reminders, like the emails.
      dedupeKey: `visitrem:${a.kind}:${a.jobId}:${a.visitDate}`,
      build: (first) =>
        visitReminderText({ kind: a.kind, name: a.name, visitDate: a.visitDate, window: a.window, address: a.address, manageLink: a.manageLink, card: a.card, first }),
    });
  } catch (err) {
    console.error("texts: visit reminder text failed", err, { jobId: a.jobId });
    return { status: "failed", reason: "failed (unexpected error)" };
  }
}
