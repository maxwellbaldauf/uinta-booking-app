"use server";

import { headers } from "next/headers";
import { submitContact, type ContactInput } from "@/lib/contact";
import { guardSubmission, issueFormToken, productionGuardDeps } from "@/lib/formGuard";

export type SubmitContactResponse = { ok: true } | { ok: false; error: string };

// What the form posts: the contact fields plus the guard's three signals. There is deliberately NO business /
// tenant field: the business is pinned server-side from BUSINESS_ID (lib/tenant/business.ts).
export type ContactSubmitInput = ContactInput & {
  // The hidden decoy field (named like a real one, see ContactForm). Any value means a bot.
  company_site?: string;
  formToken?: string;
  turnstileToken?: string;
  // Ad-click tags from the browser. Untrusted: re-parsed to the five known keys before anything is saved.
  adAttribution?: unknown;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

// Called by the form when it mounts: a signed start time, so a too-fast submit can be told apart. The page may be
// statically cached, so the time can't be baked into the HTML. null when no secret is configured.
export async function issueContactFormToken(): Promise<string | null> {
  const secret = process.env.FORM_GUARD_SECRET?.trim();
  return secret ? issueFormToken(secret) : null;
}

export async function submitContactForm(input: ContactSubmitInput): Promise<SubmitContactResponse> {
  // Server actions take arbitrary client data: coerce to plain strings before anything reads them.
  const clean: ContactInput = {
    fullName: str(input?.fullName),
    email: str(input?.email),
    phone: str(input?.phone),
    address: str(input?.address),
    iceMakerBrand: str(input?.iceMakerBrand),
    iceMakerModel: str(input?.iceMakerModel),
    message: str(input?.message),
  };
  if (!clean.email.trim() && !clean.phone.trim()) {
    return { ok: false, error: "Please give us an email or a phone number." };
  }

  let verdict;
  try {
    verdict = await guardSubmission(
      {
        form: "contact",
        fields: clean,
        headers: await headers(),
        honeypot: str(input?.company_site),
        formToken: str(input?.formToken) || undefined,
        turnstileToken: str(input?.turnstileToken) || undefined,
      },
      await productionGuardDeps()
    );
  } catch (err) {
    // The guard must never take the contact form down: log and let the submission through.
    console.error("submitContactForm: guard failed, allowing", err);
    verdict = { action: "proceed" as const };
  }
  // A bot sees exactly what a person sees, and nothing is created.
  if (verdict.action === "drop") return { ok: true };
  if (verdict.action === "reject") return { ok: false, error: verdict.message };

  try {
    await submitContact(clean, { adAttribution: input?.adAttribution });
    return { ok: true };
  } catch (err) {
    console.error("submitContactForm failed", err);
    return {
      ok: false,
      error: "We couldn't send your message just now. Please try again.",
    };
  }
}
