// Owner alert, sent the first time each day the Route Matrix daily budget
// refuses a lookup (lib/routeMatrix.ts). Says which business and which caller
// hit the limit. Customers see nothing — the slot picker falls back to the
// free ordering. Goes to ROUTE_MATRIX_ALERT_TO if set (Camelback's deployment
// points it at Uinta's owner address), else this business's own
// settings.business_email. Best-effort and never throws.
//
// Self-contained plain HTML (no shared email shell) so this file is identical
// in uinta-booking-app and camelback-ice-co.
import { getSettings } from "../settings";
import { getResend } from "./resend";
import { getBusiness } from "../tenant/business";

function escapeHtml(input: string): string {
  return input.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export async function sendRouteMatrixBudgetAlert(opts: {
  caller: string;
  requested: number;
  usedToday: number;
  budget: number;
}): Promise<boolean> {
  try {
    const [settings, resend, business] = await Promise.all([getSettings(), getResend(), getBusiness()]);
    const to = process.env.ROUTE_MATRIX_ALERT_TO?.trim() || settings.business_email;
    if (!to || !resend) {
      console.error("route matrix alert: no recipient or Resend not configured");
      return false;
    }
    const what =
      opts.caller === "booking_availability"
        ? "customer booking / reschedule lookups (booking site)"
        : opts.caller;
    const text =
      `The daily Google Route Matrix budget was reached today.\n\n` +
      `Business that hit the limit: ${business.slug}\n` +
      `Caller: ${what} (${opts.caller})\n` +
      `Used today: ${opts.usedToday} of ${opts.budget} elements; this request wanted ${opts.requested} more.\n\n` +
      `Nothing is broken: every lookup that is refused falls back to the free distance ordering, so customers and ` +
      `schedules are unaffected. Route Matrix lookups resume tomorrow (Pacific time).\n` +
      `This is the only email you get for this today.\n\n— ${business.name} website`;
    const html = `
      <div style="font-family:-apple-system,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;color:#1a1a1a;">
        <h1 style="font-size:18px;margin-bottom:4px;">Route Matrix daily budget reached</h1>
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;font-size:14px;">
          <tr><td style="color:#5b6470;padding:2px 12px 2px 0;">Business</td><td><strong>${escapeHtml(business.slug)}</strong></td></tr>
          <tr><td style="color:#5b6470;padding:2px 12px 2px 0;">Caller</td><td><strong>${escapeHtml(what)}</strong> (${escapeHtml(opts.caller)})</td></tr>
          <tr><td style="color:#5b6470;padding:2px 12px 2px 0;">Used today</td><td>${opts.usedToday} of ${opts.budget} elements</td></tr>
          <tr><td style="color:#5b6470;padding:2px 12px 2px 0;">This request</td><td>${opts.requested} more elements</td></tr>
        </table>
        <p>Nothing is broken: every lookup that is refused falls back to the free distance ordering, so customers and schedules are unaffected. Route Matrix lookups resume tomorrow (Pacific time). This is the only email you get for this today.</p>
        <p style="margin-top:24px;">&mdash; ${escapeHtml(business.name)} website</p>
      </div>`;
    const { error } = await resend.client.emails.send({
      from: resend.from,
      to,
      subject: `Route Matrix daily budget reached — ${business.slug} / ${opts.caller}`,
      html,
      text,
    });
    if (error) {
      console.error("route matrix alert: Resend send failed", error);
      return false;
    }
    return true;
  } catch (err) {
    console.error("route matrix alert: unexpected error", err);
    return false;
  }
}
