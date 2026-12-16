// A job being created for a customer means their Sona call/text lead has booked: flip it to 'booked' (once) and stamp booked_at.
// Only Sona leads (channel sona_call / sona_text) are touched, never the other lead channels. Never throws: it must not block
// the booking. Safe before migration 052 reaches the database (the update simply matches nothing / is ignored).
//
// !! THIS FILE IS A COPY. It lives identically in uinta-field-app/lib/quo/leads.ts and uinta-booking-app/lib/quo/leads.ts. Change both.
import type { ScopedAdmin } from "../tenant/scoped";

export async function markQuoLeadBooked(db: Pick<ScopedAdmin, "from">, customerId: string): Promise<void> {
  try {
    const { error } = await db
      .from("leads")
      .update({ status: "booked", booked_at: new Date().toISOString() })
      .eq("customer_id", customerId)
      .in("channel", ["sona_call", "sona_text"])
      .neq("status", "booked");
    if (error) console.error("quo leads: could not mark the lead booked:", error.code);
  } catch (err) {
    console.error("quo leads: could not mark the lead booked:", err instanceof Error ? err.name : "error");
  }
}
