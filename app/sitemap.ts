import type { MetadataRoute } from "next";
import { getPublishedCityPages } from "@/lib/cityPages";
import { getPublishedBlogPosts } from "@/lib/blogPosts";
import { absoluteUrl, PAGE_UPDATED } from "@/lib/site";

// The public, indexable pages. The token pages (/visit, /pay) and dev routes
// are intentionally excluded and also disallowed in robots.ts. lastModified
// comes from PAGE_UPDATED (lib/site.ts) for pages with a tracked editorial
// date; pages without one (no content-date to report) omit lastModified
// rather than stamp a build timestamp.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages: { path: string; priority: number; dateKey?: keyof typeof PAGE_UPDATED }[] = [
    { path: "/", priority: 1, dateKey: "home" },
    { path: "/ice-machine-cleaning", priority: 0.9, dateKey: "iceMachineCleaning" },
    { path: "/troubleshooting", priority: 0.9, dateKey: "troubleshooting" },
    { path: "/clean-light", priority: 0.7, dateKey: "cleanLight" },
    { path: "/brands", priority: 0.8, dateKey: "brands" },
    { path: "/service-areas", priority: 0.8, dateKey: "serviceAreas" },
    { path: "/about", priority: 0.6, dateKey: "about" },
    { path: "/reviews", priority: 0.6, dateKey: "reviews" },
    { path: "/book", priority: 0.7 },
    { path: "/blog", priority: 0.5 },
    { path: "/contact", priority: 0.5 },
    { path: "/terms", priority: 0.2, dateKey: "terms" },
    { path: "/privacy", priority: 0.2, dateKey: "privacy" },
  ];

  // Only city pages that actually publish (real jobs or supplied local info).
  // If the lookup fails, drop them rather than fail the whole sitemap.
  const cities = await getPublishedCityPages().catch(() => []);
  const posts = await getPublishedBlogPosts().catch(() => []);

  const entries: MetadataRoute.Sitemap = pages.map(({ path, priority, dateKey }) => ({
    url: absoluteUrl(path),
    ...(dateKey ? { lastModified: PAGE_UPDATED[dateKey].iso } : {}),
    changeFrequency: "monthly",
    priority,
  }));

  return [
    ...entries,
    ...cities.map((c) => ({
      url: absoluteUrl(`/service-areas/${c.slug}`),
      ...(c.lastModified ? { lastModified: c.lastModified } : {}),
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
    ...posts.map((p) => ({
      url: absoluteUrl(`/blog/${p.slug}`),
      lastModified: p.publishedAt,
      changeFrequency: "yearly" as const,
      priority: 0.4,
    })),
  ];
}
