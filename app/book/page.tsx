import { BookingFlow } from "@/components/booking/BookingFlow";
import { BrandBar } from "@/components/BrandBar";
import { ClarityTag } from "@/components/ClarityTag";
import { MetaPixel } from "@/components/MetaPixel";
import { GoogleAdsTag } from "@/components/GoogleAdsTag";
import { LegalLinks } from "@/components/LegalLinks";
import { PageInfo } from "@/components/PageInfo";
import Link from "next/link";
import { NAP } from "@/lib/site";
import { formatUsdWhole, getSettings, getMaxOnlineMachines } from "@/lib/settings";
import { pageMetadata } from "@/lib/seo";
import { InfluencerLinkMessage } from "@/components/booking/InfluencerLinkMessage";
import { cleanInfluencerToken, lookupInfluencerLink } from "@/lib/influencerLinks";
import { activeBookingNote } from "@/content/booking-notes";
import { businessTz } from "@/lib/tenant/business";
import { todayISODate } from "@/lib/time/zone";

export const dynamic = "force-dynamic";

export const metadata = pageMetadata({
  title: "Book an Ice Machine Cleaning | Uinta Ice Co.",
  description:
    "Book an in-home residential ice machine cleaning with Uinta Ice Co. Choose your date and time online. Based in Lehi, serving a 75-mile radius.",
  path: "/book",
});

export default async function BookPage({ searchParams }: { searchParams: Promise<{ i?: string | string[] }> }) {
  // A private influencer link (?i=). Valid = the flow shows the complimentary first cleaning; any other state (or a
  // present-but-bad token) shows a calm message. No link at all = the normal page, unchanged.
  const rawI = (await searchParams).i;
  const iParam = Array.isArray(rawI) ? rawI[0] : rawI;
  let influencerToken: string | undefined;
  let linkProblem = false;
  if (iParam !== undefined) {
    const token = cleanInfluencerToken(iParam);
    const state = token ? await lookupInfluencerLink(token).catch(() => ({ state: "invalid" as const })) : { state: "invalid" as const };
    if (token && state.state === "valid") influencerToken = token;
    else linkProblem = true;
  }
  let basePriceCents: number | null = null;
  try {
    const settings = await getSettings();
    basePriceCents = settings.base_price_cents;
  } catch {
    // The slot step tolerates a null price (omits the price line) rather than
    // blocking booking entirely on a settings-fetch hiccup.
  }

  // Most machines taken online (Uinta 6). A failed read falls back to the old limit of 2, never wider.
  let maxMachines = 2;
  try {
    maxMachines = await getMaxOnlineMachines();
  } catch {
    maxMachines = 2;
  }

  // Dated note (content/booking-notes.ts), chosen per request in the business's timezone. A failure
  // here just means no note; it must never break the page.
  let bookingNote: string | null = null;
  try {
    bookingNote = activeBookingNote(todayISODate(await businessTz()));
  } catch {
    bookingNote = null;
  }

  return (
    <>
      <BrandBar />
      <main className="page" data-clarity-mask="true">
        {linkProblem ? <InfluencerLinkMessage /> : <BookingFlow basePriceCents={basePriceCents} influencerToken={influencerToken} bookingNote={bookingNote} maxMachines={maxMachines} />}
      </main>
      <PageInfo heading="How a cleaning works">
        <p style={{ margin: "0 0 var(--space-2)" }}>
          Pick a date and time, add your details, and book. A confirmation email
          with a calendar invite is on its way once you do. We come to your home,
          and a visit takes about an hour per machine.
          {basePriceCents != null
            ? ` A cleaning is ${formatUsdWhole(basePriceCents)} per machine, per visit, all supplies included.`
            : ""}
        </p>
        <p style={{ margin: 0 }}>
          We’re based in Lehi and serve anywhere within 75 miles of Lehi. Questions
          first? Call or text{" "}
          <a href={NAP.phoneHref} style={{ color: "inherit" }}>
            {NAP.phoneDisplay}
          </a>
          , see <Link href="/ice-machine-cleaning" style={{ color: "inherit" }}>what a
          visit includes</Link>, or check <Link href="/service-areas" style={{ color: "inherit" }}>where
          we work</Link>.
        </p>
      </PageInfo>
      <LegalLinks />
      <GoogleAdsTag />
      <ClarityTag />
      <MetaPixel />
    </>
  );
}
