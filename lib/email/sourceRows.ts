import { HEARD_ABOUT_OPTIONS } from "@/lib/heardAbout";
import { AD_ATTRIBUTION_KEYS, parseAdAttribution } from "@/lib/adAttribution";
import { businessDb } from "@/lib/tenant/business";

export type SourceFields = {
  heard_about_source: string | null;
  heard_about_detail: string | null;
  ad_attribution: unknown;
};

// Owner-email rows saying where a customer came from: their "How did you hear about us?" answer and the
// ad tags saved from the landing URL. Both read from the customer row. Values are plain text (the email
// table escapes them). Always returns both rows so a blank reads as "—" rather than a missing row.
export function sourceRows(f: SourceFields | null): { label: string; value: string }[] {
  const option = HEARD_ABOUT_OPTIONS.find((o) => o.key === f?.heard_about_source);
  const label = option?.label ?? f?.heard_about_source ?? "";
  const detail = f?.heard_about_detail?.replace(/\s+/g, " ").trim();
  const heard = label ? (detail ? `${label}: ${detail}` : label) : "—";
  const tags = parseAdAttribution(f?.ad_attribution);
  // fbclid is a long click id, not a campaign tag: the owner only needs the four utm_* tags.
  const tagText = tags
    ? AD_ATTRIBUTION_KEYS.filter((k) => k !== "fbclid" && tags[k])
        .map((k) => `${k}=${tags[k]}`)
        .join(" · ")
    : "";
  return [
    { label: "Heard about us", value: heard },
    { label: "Ad tags", value: tagText || "—" },
  ];
}

// Best effort: a failed lookup just shows "—" in the email.
export async function loadSourceFields(customerId: string): Promise<SourceFields | null> {
  try {
    const { data } = await businessDb()
      .from("customers")
      .select("heard_about_source, heard_about_detail, ad_attribution")
      .eq("id", customerId)
      .maybeSingle();
    return (data as SourceFields | null) ?? null;
  } catch {
    return null;
  }
}
