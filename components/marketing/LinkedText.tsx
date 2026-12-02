import Link from "next/link";
import type { ReactNode } from "react";

// Renders a plain-text paragraph with the first mention of each published city
// turned into a link to its /service-areas/[city] page, and the plain
// "https://uintaice.com/book" URL replaced by a link to /book reading "our
// booking page" (Semrush treats a bare URL as no anchor text). Used for the
// weekly blog posts, whose body text is generated from job records and stored
// as plain text: linking happens at render time, so the stored text is never
// edited and a city is only linked while its page is actually published.

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Whether `text` names `city` as a whole word.
export function mentionsCity(text: string, city: string): boolean {
  return new RegExp(`\\b${escapeRegExp(city)}\\b`).test(text);
}

export function LinkedText({
  text,
  cities,
}: {
  text: string;
  cities: { name: string; slug: string }[];
}) {
  const names = cities
    .map((c) => c.name)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  const parts = [escapeRegExp("https://uintaice.com/book")];
  if (names.length) parts.push(`\\b(?:${names.join("|")})\\b`);
  const re = new RegExp(parts.join("|"), "g");
  const bySlug = new Map(cities.map((c) => [c.name, c.slug]));

  const out: ReactNode[] = [];
  const seen = new Set<string>();
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(re)) {
    const hit = m[0];
    const idx = m.index ?? 0;
    if (hit.startsWith("https://")) {
      out.push(text.slice(last, idx));
      out.push(
        <Link key={key++} href="/book">
          our booking page
        </Link>
      );
      last = idx + hit.length;
      continue;
    }
    if (seen.has(hit)) continue; // link each city once per paragraph
    seen.add(hit);
    const slug = bySlug.get(hit);
    if (!slug) continue;
    out.push(text.slice(last, idx));
    out.push(
      <Link key={key++} href={`/service-areas/${slug}`}>
        {hit}
      </Link>
    );
    last = idx + hit.length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}
