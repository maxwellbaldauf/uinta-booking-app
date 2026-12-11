// Reschedule and cancellation TEXTS, sent alongside the matching emails (same moments, same content). They do not depend on the
// email, so a text-only customer is told too. Never throw and never block the reschedule/cancel; see lib/texts/quo.ts.
import { businessDb, getBusiness } from "@/lib/tenant/business";
import { getAppBaseUrl } from "@/lib/url";
import { arrivalBlockLabel } from "@/lib/schedule/blocks";
import { cancellationText, rescheduleText, sendCustomerText, type TextResult } from "@/lib/texts/quo";

type Cust = { id: string; full_name: string | null };
type Prop = { address: string; customer: Cust | Cust[] | null };
const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

async function loadJob(jobId: string) {
  const { data } = await businessDb()
    .from("jobs")
    .select("scheduled_date, arrival_block, blocks_needed, access_token, property:properties(address, customer:customers(id, full_name))")
    .eq("id", jobId)
    .maybeSingle();
  const prop = one(data?.property as Prop | Prop[] | null | undefined);
  const customer = one(prop?.customer);
  if (!data || !prop || !customer) return null;
  return { job: data, address: prop.address, customer };
}

// The visit now sits at its NEW date/window. One text per job per new slot, so a repeated notify for the same slot is not doubled.
export async function sendRescheduleText(jobId: string, variant: "rescheduled" | "owner_rescheduled" | "cluster_matched"): Promise<TextResult> {
  try {
    const loaded = await loadJob(jobId);
    if (!loaded) return { status: "failed", reason: "failed (job not found)" };
    const { job, address, customer } = loaded;
    const business = await getBusiness();
    const baseUrl = job.access_token ? await getAppBaseUrl() : null;
    return await sendCustomerText({
      db: businessDb(),
      businessSlug: business.slug,
      customerId: customer.id,
      jobId,
      kind: "reschedule",
      dedupeKey: `reschedule:${jobId}:${job.scheduled_date}:${job.arrival_block}`,
      build: (first) =>
        rescheduleText({
          variant,
          name: customer.full_name,
          visitDate: job.scheduled_date,
          window: arrivalBlockLabel(job.arrival_block, job.blocks_needed),
          address,
          manageLink: baseUrl ? `${baseUrl}/visit/${job.access_token}` : null,
          calendarLink: baseUrl ? `${baseUrl}/visit/${job.access_token}/calendar.ics` : null,
          first,
        }),
    });
  } catch (err) {
    console.error("texts: reschedule text failed", err, { jobId });
    return { status: "failed", reason: "failed (unexpected error)" };
  }
}

export async function sendCancellationText(jobId: string, opts: { planCancelled: boolean }): Promise<TextResult> {
  try {
    const loaded = await loadJob(jobId);
    if (!loaded) return { status: "failed", reason: "failed (job not found)" };
    const { job, customer } = loaded;
    const business = await getBusiness();
    return await sendCustomerText({
      db: businessDb(),
      businessSlug: business.slug,
      customerId: customer.id,
      jobId,
      kind: "cancellation",
      dedupeKey: `cancellation:${jobId}`,
      build: (first) =>
        cancellationText({
          name: customer.full_name,
          visitDate: job.scheduled_date,
          window: arrivalBlockLabel(job.arrival_block, job.blocks_needed),
          planCancelled: opts.planCancelled,
          first,
        }),
    });
  } catch (err) {
    console.error("texts: cancellation text failed", err, { jobId });
    return { status: "failed", reason: "failed (unexpected error)" };
  }
}
