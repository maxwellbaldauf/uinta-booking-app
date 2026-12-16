import { headers } from "next/headers";
import { guardSubmission, productionGuardDeps, type GuardForm } from "@/lib/formGuard";
import type { LeadDetails } from "@/lib/leads";

// Rate gate for the two /book dead-end lead saves (out of area / no availability). true = go ahead and save the
// lead; false = over this IP's hourly limit, so SKIP the save (a spam_attempts row is logged by the guard). The
// visitor still gets the normal availability answer either way. Outside a request (scripts) or on any error it
// allows: this must never break availability.
export async function allowBookingLeadSave(form: Exclude<GuardForm, "contact">, details: LeadDetails): Promise<boolean> {
  try {
    let h: Headers;
    try {
      h = await headers();
    } catch {
      return true; // not inside a request
    }
    const verdict = await guardSubmission(
      {
        form,
        headers: h,
        fields: {
          fullName: details.fullName,
          email: details.email,
          phone: details.phone,
          address: details.address,
          iceMakerBrand: details.iceMakerBrand,
          iceMakerModel: details.iceMakerModel,
        },
      },
      await productionGuardDeps()
    );
    return verdict.action === "proceed";
  } catch (err) {
    console.error("allowBookingLeadSave: guard failed, allowing", err);
    return true;
  }
}
