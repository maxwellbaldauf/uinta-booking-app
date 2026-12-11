import { getVisitByToken } from "@/lib/visit";
import { getEmailBrand } from "@/lib/email/brand";
import { getSettings } from "@/lib/settings";
import { businessTz } from "@/lib/tenant/business";
import { ARRIVAL_BLOCKS } from "@/lib/schedule/blocks";
import { localToUtc } from "@/lib/time/zone";
import { getAppBaseUrl } from "@/lib/url";
import { buildBookingIcs } from "@/lib/ics";

export const dynamic = "force-dynamic";

// The visit's calendar invite as a link, for the text messages (a text can't carry the .ics the emails attach). The visit
// token is the only authorization, like the /visit/[token] page. Same event as the email's invite (same UID, so a calendar
// that already has it updates it); the SEQUENCE is the current minute so the newest download always wins after a reschedule.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const visit = await getVisitByToken(token);
  if (!visit || visit.status !== "scheduled" || !visit.canModify) return new Response("This visit link is no longer active.", { status: 404 });

  const startBlock = ARRIVAL_BLOCKS.find((b) => b.index === visit.arrivalBlock);
  const endBlock = ARRIVAL_BLOCKS.find((b) => b.index === visit.arrivalBlock + visit.blocksNeeded - 1);
  if (!startBlock || !endBlock) return new Response("No arrival window yet.", { status: 404 });

  const [brand, settings, tz, baseUrl] = await Promise.all([getEmailBrand(), getSettings(), businessTz(), getAppBaseUrl()]);
  const ics = buildBookingIcs({
    prodId: brand.icsProdId,
    uid: `job-${visit.jobId}@${brand.icsUidDomain}`,
    start: localToUtc(tz, visit.scheduledDate, startBlock.startsAt),
    end: localToUtc(tz, visit.scheduledDate, endBlock.endsAt),
    summary: brand.icsSummary,
    description: `Arrival window ${visit.arrivalWindowLabel}. Manage this visit: ${baseUrl}/visit/${token}`,
    location: visit.address,
    organizerEmail: settings.business_email,
    organizerName: settings.business_name,
    sequence: Math.floor(Date.now() / 60000),
  });
  return new Response(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="${brand.icsFilename}"`,
      "Cache-Control": "no-store",
    },
  });
}
