import Link from "next/link";
import { NAP, PAGE_UPDATED } from "@/lib/site";
import { pageMetadata } from "@/lib/seo";
import { breadcrumbSchema, webPageSchema } from "@/lib/schema";
import { getSettings, formatUsdWhole } from "@/lib/settings";
import { JsonLd } from "@/components/marketing/JsonLd";

// The price comes from settings.base_price_cents, as on the home page, so it
// can't drift from what is actually charged.
export const dynamic = "force-dynamic";

// Optional video: paste a YouTube video ID (the 11 characters after "v=") to
// show it on the page. Empty renders nothing at all.
const VIDEO_ID: string = "";

export const metadata = pageMetadata({
  title: "Ice Machine Clean Light On? What It Means | Uinta Ice Co.",
  description:
    "Your ice machine's clean light is a reminder, not a breakdown. What it means, what you can do yourself, and when to have it cleaned in Utah.",
  path: "/clean-light",
});

const schema = [
  breadcrumbSchema([
    { name: "Home", path: "/" },
    { name: "Clean Light", path: "/clean-light" },
  ]),
  webPageSchema({
    path: "/clean-light",
    dateModified: PAGE_UPDATED.cleanLight.iso,
  }),
];

export default async function CleanLightPage() {
  let price: string | null = null;
  try {
    price = formatUsdWhole((await getSettings()).base_price_cents);
  } catch {
    price = null;
  }

  return (
    <div className="mkt-wrap mkt-prose">
      <JsonLd graph={schema} />
      <header className="mkt-pagehead">
        <h1>Your clean light is on. Here’s what it means.</h1>
        <p className="mkt-updated">
          Last updated: {PAGE_UPDATED.cleanLight.display}
        </p>
        <p className="mkt-lead">
          The light is a reminder, not a breakdown. On most home ice machines it
          comes on after a set number of hours or cycles. Your machine is asking
          to be descaled and sanitized.
        </p>
      </header>

      <section className="mkt-section">
        <h2>Can you keep using it?</h2>
        <p>
          The machine will usually keep running. The buildup keeps growing too.
          If you see slime, or the ice tastes or smells off, stop using the ice
          until the machine is clean.
        </p>
      </section>

      <section className="mkt-section">
        <h2>Can you turn the light off yourself?</h2>
        <p>
          Usually, yes. The steps depend on the model, so follow your manual.
          Resetting the light clears the reminder. It does not clean the machine.
        </p>
        <p>
          We also have <Link href="/brands">notes on the brands we see most</Link>.
        </p>
        {/^[A-Za-z0-9_-]{11}$/.test(VIDEO_ID) && (
          <div className="mkt-video">
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${VIDEO_ID}`}
              title="Ice machine clean light video"
              loading="lazy"
              allow="accelerometer; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </div>
        )}
      </section>

      <section className="mkt-section">
        <h2>What you can do today</h2>
        <p>
          Empty the bin. Wipe it with mild soap and warm water, then rinse well.
          Clear the front vent. Use only a nickel-safe descaler, because the
          wrong one can permanently damage the plate where ice forms.
        </p>
      </section>

      <section className="mkt-section">
        <h2>Why it comes on again</h2>
        <p>
          If the light stays on after a cleaning, it was probably never reset. On
          machines that use a sensor, it can mean scale is still there.
        </p>
      </section>

      <section className="mkt-section">
        <h2>Or have it handled</h2>
        <p>
          Come home to clean ice and a light that’s off. We descale, hand clean,
          sanitize and reset your machine in about an hour.{" "}
          {price ? `${price} per machine, anywhere` : "Anywhere"} within 75 miles
          of Lehi. If you’re not satisfied, we clean it again free.
        </p>
        <div className="mkt-cta-row">
          <Link href="/book" className="mkt-btn mkt-btn--primary">
            Book a cleaning
          </Link>
          <p className="mkt-cta-row__below">
            <a href={NAP.phoneHref}>Call or text {NAP.phoneDisplay}</a>
          </p>
        </div>
      </section>
    </div>
  );
}
