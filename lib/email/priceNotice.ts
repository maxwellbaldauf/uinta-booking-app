// The price-change notice: "your next cleaning stays at $200, the one after is $250".
// Content only (no sending, no database) so it can be rendered and checked without emailing anyone.
// Relative imports only: reachable from the Netlify scheduled function.
import { renderEmail, escapeHtml } from "./shell";

// Max's number, shown in the email as a tap-to-call link. Change it here only.
export const PRICE_NOTICE_PHONE = "(801) 796-2675";
export const PRICE_NOTICE_PHONE_TEL = "tel:+18017962675";

export const PRICE_NOTICE_SUBJECT = "Uinta Ice Company price update";

export type PriceNoticeContent = { subject: string; html: string; text: string };

// The copy. {placeholders} are filled from real job data by buildPriceNoticeContent, which refuses
// to produce an email if any are left unfilled. All four reasons always appear, numbered automatically.
const GREETING = "Hey Uinta Ice family,";
const PARAGRAPHS_BEFORE: string[] = [
  "After a lot of thought and research, we've decided to raise our prices. Your next cleaning, in {next_visit_month}, stays at $200 per machine, the price we previously committed to. Starting with the visit after that, around {following_visit_month_year}, the price will be $250 per machine, per visit.",
  "We wanted to give you plenty of notice and to honor the price we already communicated. Keeping our word matters to us.",
  "Here's why this is going to be awesome for you:",
];
const REASONS: string[] = [
  "We're still well below the market, and we plan to stay that way. Most other companies we've priced out for this service quote $300 to $450 per machine, so at $250 we're still $50 to $200 less than most of them. Ice machines are all we do. We don't stock repair parts, so we don't carry that overhead, and we pass the savings on to you.",
  "We want to always be a no-brainer for you, and a company you feel good about referring to friends and neighbors. We may raise prices again in the future, but our goal is to always stay below most other companies while delivering the same 17-step quality cleaning every time. We don't believe excellent service has to come with a high price tag.",
  "You get more of our focus. The increase gives us enough financial bandwidth to put our full time and attention into running Uinta Ice, finding ways to improve the quality of our service, and making things easier and more convenient for you as our customer.",
  // The fee term is checked against lib/agreement.data.json section 5 ("a $50 fee"): see the handoff note.
  "Text reminders are here. We've already added automatic text messages, including reminders before upcoming cleanings, so we're less likely to miss each other and have to reschedule, and you avoid the $50 travel fee if we arrive and can't access the property. This increase helps pay for that added service.",
];
const PARAGRAPHS_AFTER: string[] = [
  "We're assuming some customers may decide this price no longer fits. That's not what we want, but we believe it's necessary to keep improving the service for the customers we have as we build the best ice machine cleaning company in Utah. If $250 no longer works for you, we understand, and we're sorry to see you go. You're always welcome back.",
  "Feel free to reply to this email or call/text us at {phone} with any questions.",
  "Keep Utah ice clean!",
];
const SIGNATURE = "- Max Baldauf // Uinta Ice Co";

export function buildPriceNoticeContent(params: {
  // "March" (month name only)
  nextVisitMonth: string;
  // "September 2027" (month name and year)
  followingVisitMonthYear: string;
  brand: { name: string; accent: string };
  phone?: string;
}): PriceNoticeContent {
  const phone = params.phone ?? PRICE_NOTICE_PHONE;
  if (!params.nextVisitMonth?.trim() || !params.followingVisitMonthYear?.trim()) {
    throw new Error("price notice: both visit months are required (never send an example month)");
  }
  const fill = (s: string, phoneHtml?: string) =>
    s
      .replaceAll("{next_visit_month}", params.nextVisitMonth)
      .replaceAll("{following_visit_month_year}", params.followingVisitMonthYear)
      .replaceAll("{phone}", phoneHtml ?? phone);

  const textLines = [
    GREETING, "",
    ...PARAGRAPHS_BEFORE.flatMap((s) => [fill(s), ""]),
    ...REASONS.flatMap((r, i) => [`${i + 1}. ${fill(r)}`, ""]),
    ...PARAGRAPHS_AFTER.flatMap((s) => [fill(s), ""]),
    SIGNATURE,
  ];
  const text = textLines.join("\n");
  if (/\{[a-z_]+\}/i.test(text)) throw new Error("price notice: unfilled placeholder left in the copy");

  const phoneLink = `<a href="${PRICE_NOTICE_PHONE_TEL}" style="color:inherit;">${escapeHtml(phone)}</a>`;
  // Escape the copy first, then drop the (already safe) phone link in.
  const htmlFill = (s: string) => fill(escapeHtml(s), phoneLink);
  const p = (t: string) => `<p style="margin:0 0 14px;">${htmlFill(t)}</p>`;
  const inner = [
    p(GREETING),
    ...PARAGRAPHS_BEFORE.map(p),
    `<ol style="margin:0 0 14px;padding-left:22px;">${REASONS.map((r) => `<li style="margin:0 0 10px;">${htmlFill(r)}</li>`).join("")}</ol>`,
    ...PARAGRAPHS_AFTER.map(p),
    `<p style="margin:0;">${escapeHtml(SIGNATURE)}</p>`,
  ].join("\n");

  const html = renderEmail({
    brand: params.brand,
    title: PRICE_NOTICE_SUBJECT,
    preheader: `Your next cleaning, in ${params.nextVisitMonth}, stays at $200 per machine.`,
    inner,
  });
  return { subject: PRICE_NOTICE_SUBJECT, html, text };
}
