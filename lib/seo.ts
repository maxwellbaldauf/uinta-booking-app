import type { Metadata } from "next";
import { absoluteUrl, OG_IMAGE } from "./site";

// Per-page metadata for the marketing pages: title and description straight
// from content/*.md, a canonical URL, and matching Open Graph / Twitter tags.
export function pageMetadata({
  title,
  description,
  path,
}: {
  title: string;
  description: string;
  path: string;
}): Metadata {
  const url = absoluteUrl(path);
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title,
      description,
      url,
      type: "website",
      siteName: "Uinta Ice Co.",
      locale: "en_US",
      images: [
        {
          url: absoluteUrl(OG_IMAGE.path),
          width: OG_IMAGE.width,
          height: OG_IMAGE.height,
          alt: OG_IMAGE.alt,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [{ url: absoluteUrl(OG_IMAGE.path), alt: OG_IMAGE.alt }],
    },
  };
}
