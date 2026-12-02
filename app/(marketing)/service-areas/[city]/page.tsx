import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { NAP, PAGE_UPDATED } from "@/lib/site";
import { pageMetadata } from "@/lib/seo";
import { getCityPage, getPublishedCityPages } from "@/lib/cityPages";
import { getPublishedBlogPosts } from "@/lib/blogPosts";
import { getSettings, formatUsdWhole } from "@/lib/settings";
import { longDate } from "@/lib/cityFacts";
import type { FaqItem } from "@/lib/faq";
import { breadcrumbSchema, faqPageSchema, webPageSchema } from "@/lib/schema";
import { JsonLd } from "@/components/marketing/JsonLd";
import { Accordion, AccordionItem } from "@/components/marketing/Accordion";
import { Sources } from "@/components/marketing/Sources";
import { mentionsCity } from "@/components/marketing/LinkedText";

// Published only when lib/cityPages.ts finds real data for the city; any
// other slug is a 404. Refreshes hourly (the data layer's cache window).
export const revalidate = 3600;
export const dynamicParams = true;

type Params = { city: string };

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { city } = await params;
  const page = await getCityPage(city);
  if (!page) return { title: "Not found", robots: { index: false } };
  return pageMetadata({
    title: `Ice Machine Cleaning in ${page.name}, Utah | Uinta Ice Co.`,
    description:
      page.content?.description ??
      `In-home residential ice machine cleaning in ${page.name}, Utah. Based in Lehi, we descale, deep clean, and sanitize undercounter ice machines. Book online.`,
    path: `/service-areas/${page.slug}`,
  });
}

export default async function CityPage({ params }: { params: Promise<Params> }) {
  const { city } = await params;
  const page = await getCityPage(city);
  if (!page) notFound();

  const path = `/service-areas/${page.slug}`;
  const { content } = page;

  // Price comes from the same settings row that is charged, never a literal.
  let price: string | null = null;
  let twoMachines: string | null = null;
  try {
    const s = await getSettings();
    price = formatUsdWhole(s.base_price_cents);
    twoMachines = formatUsdWhole(2 * s.base_price_cents);
  } catch {
    price = null;
  }

  const published = await getPublishedCityPages().catch(() => []);
  const bySlug = new Map(published.map((c) => [c.slug, c]));
  const nearby = (content?.nearby ?? [])
    .map((s) => bySlug.get(s))
    .filter((c): c is NonNullable<typeof c> => Boolean(c) && c!.slug !== page.slug);

  // Weekly notes that actually mention this city (newest first, at most two).
  const posts = await getPublishedBlogPosts().catch(() => []);
  const relatedPosts = posts
    .filter((p) => mentionsCity(`${p.title} ${p.paragraphs.join(" ")}`, page.name))
    .slice(0, 2);

  // Only questions whose answer is specific to this city. The generic ones
  // (visit length, how to book, commercial) live once on the home page and on
  // /service-areas instead of being repeated on every city page.
  const faqs: FaqItem[] = content?.faqs ?? [];

  const intro =
    content?.intro?.trim() ||
    `Uinta Ice Co. cleans residential ice machines in ${page.name}, Utah${
      page.jobCount > 0 && page.firstMonth
        ? `, and has completed ${page.jobCount} ${
            page.jobCount === 1 ? "cleaning" : "cleanings"
          } there since ${page.firstMonth}`
        : ""
    }. We’re based in Lehi and come to you.`;

  const schema = [
    breadcrumbSchema([
      { name: "Home", path: "/" },
      { name: "Service Areas", path: "/service-areas" },
      { name: page.name, path },
    ]),
    webPageSchema({
      path,
      dateModified: page.lastModified ?? PAGE_UPDATED.serviceAreas.iso,
    }),
    ...(faqs.length ? [faqPageSchema(faqs)] : []),
  ];

  return (
    <div className="mkt-wrap mkt-prose">
      <JsonLd graph={schema} />
      <header className="mkt-pagehead">
        <p className="mkt-updated">
          <Link href="/service-areas">Service areas</Link> / {page.name}
        </p>
        <h1>Ice Machine Cleaning in {page.name}, Utah</h1>
        <p className="mkt-lead">{intro}</p>
        <div className="mkt-cta-row">
          <Link href="/book" className="mkt-btn mkt-btn--primary">
            Book a cleaning
          </Link>
          <a href={NAP.phoneHref} className="mkt-btn mkt-btn--secondary">
            Call or text {NAP.phoneDisplay}
          </a>
        </div>
      </header>

      {content?.localNotes?.length ? (
        <section className="mkt-section" aria-label={`About ${page.name}`}>
          <h2>Cleaning in {page.name}</h2>
          {content.localNotes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </section>
      ) : null}

      {content?.water || content?.noHardness ? (
        <section className="mkt-section" aria-label="Water">
          <h2>{page.name} water and your ice machine</h2>
          {content.water?.paragraphs.map((p) => (
            <p key={p}>{p}</p>
          ))}
          {content.noHardness ? <p>{content.noHardness}</p> : null}
          {content.water ? (
            <p>
              Hard water leaves minerals behind as scale on the parts of an ice
              machine that touch water, and the harder the water, the faster it
              builds. That is why every visit includes a nickel-safe descale.{" "}
              <Link href="/ice-machine-cleaning">What a visit includes</Link>.
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="mkt-section" aria-label="What a visit costs">
        <h2>What a cleaning costs in {page.name}</h2>
        <p>
          {price ? (
            <>
              A cleaning is {price} per machine, per visit, about an hour, all
              supplies included
              {twoMachines ? `, so two machines are ${twoMachines}` : ""}. We
              come to your home. Book online, or call or text{" "}
              <a href={NAP.phoneHref}>{NAP.phoneDisplay}</a>.
            </>
          ) : (
            <>
              We come to your home, and a visit takes about an hour. Call or
              text <a href={NAP.phoneHref}>{NAP.phoneDisplay}</a> for current
              pricing, or book online.
            </>
          )}
        </p>
      </section>

      {page.recentJobs.length > 0 && (
        <section className="mkt-section" aria-label="Recent cleanings">
          <h2>Recent cleanings in {page.name}</h2>
          <ul className="mkt-city-jobs">
            {page.recentJobs.map((j, i) => (
              <li key={i}>
                <span>{j.month}</span>
                <span>{j.machine}</span>
              </li>
            ))}
          </ul>
          <p className="mkt-city-note">
            Completed jobs only. Customer names and addresses are never shown.
          </p>
          {relatedPosts.length > 0 && (
            <p>
              From our weekly notes:{" "}
              {relatedPosts.map((p, i) => (
                <span key={p.slug}>
                  {i > 0 && ", "}
                  <Link href={`/blog/${p.slug}`}>
                    {p.title} ({longDate(p.date)})
                  </Link>
                </span>
              ))}
              .
            </p>
          )}
        </section>
      )}

      {content?.photos?.length ? (
        <section className="mkt-section" aria-label="Photos">
          <h2>From the job</h2>
          <div className="mkt-city-photos">
            {content.photos.map((p) => (
              <figure key={p.src}>
                <Image src={p.src} alt={p.alt} width={600} height={800} />
                <figcaption>{p.caption}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ) : null}

      {faqs.length > 0 && (
        <section className="mkt-section" aria-label="Questions">
          <h2>Questions about {page.name}</h2>
          <Accordion>
            {faqs.map((f, i) => (
              <AccordionItem key={f.q} id={`faq-${i + 1}`} summary={f.q}>
                <p>{f.a}</p>
              </AccordionItem>
            ))}
          </Accordion>
        </section>
      )}

      {nearby.length > 0 && (
        <section className="mkt-section" aria-label="Nearby cities">
          <h2>Nearby cities we serve</h2>
          <p>
            {nearby.map((c, i) => (
              <span key={c.slug}>
                {i > 0 && ", "}
                <Link href={`/service-areas/${c.slug}`}>{c.name}</Link>
              </span>
            ))}
            . See <Link href="/service-areas">every area we serve</Link>.
          </p>
        </section>
      )}

      <section className="mkt-section">
        <div className="mkt-cta-row">
          <Link href="/book" className="mkt-btn mkt-btn--primary">
            Book a cleaning
          </Link>
          <Link href="/service-areas" className="mkt-btn mkt-btn--secondary">
            All service areas
          </Link>
        </div>
      </section>

      {content?.water?.sources.length ? <Sources links={content.water.sources} /> : null}
    </div>
  );
}
