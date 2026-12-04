import { businessDb } from "@/lib/tenant/business";

// Influencer booking links (private, single use, first cleaning free). Tokens come from ?i= on /book. Only the server
// decides whether a link is valid; a missing / bad / used link NEVER falls back to a free booking.
export type InfluencerLinkState =
  | { state: "valid"; name: string }
  | { state: "expired" | "revoked" | "used" | "invalid" };

export const INFLUENCER_TOKEN_MAX = 200;

export function cleanInfluencerToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  return t.length >= 32 && t.length <= INFLUENCER_TOKEN_MAX && /^[A-Za-z0-9_-]+$/.test(t) ? t : null;
}

// Read-only: drives what /book shows. The booking itself re-checks through claimInfluencerLink.
export async function lookupInfluencerLink(token: string): Promise<InfluencerLinkState> {
  const { data } = await businessDb()
    .from("influencer_links")
    .select("name, expires_at, revoked_at, used_at")
    .eq("token", token)
    .maybeSingle();
  if (!data) return { state: "invalid" };
  if (data.used_at) return { state: "used" };
  if (data.revoked_at) return { state: "revoked" };
  if (new Date(data.expires_at as string) <= new Date()) return { state: "expired" };
  return { state: "valid", name: data.name as string };
}

// Atomic single-use claim (database function): two bookings racing on one link cannot both get it.
export async function claimInfluencerLink(token: string): Promise<string | null> {
  const { data, error } = await businessDb().rpc("claim_influencer_link", { p_token: token });
  if (error) throw new Error(`influencer link claim failed: ${error.message}`);
  return (data as string | null) ?? null;
}

export async function releaseInfluencerLink(id: string): Promise<void> {
  const { error } = await businessDb().rpcGlobal("release_influencer_link", { p_id: id });
  if (error) console.error("influencer link release failed", error.message);
}

export async function finalizeInfluencerLink(id: string, customerId: string, jobId: string): Promise<void> {
  const { data, error } = await businessDb().rpcGlobal("finalize_influencer_link", { p_id: id, p_customer_id: customerId, p_job_id: jobId });
  if (error || data !== true) console.error("influencer link finalize failed", error?.message ?? "not claimed");
}
