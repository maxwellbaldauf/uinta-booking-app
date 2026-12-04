import Link from "next/link";
import { NAP } from "@/lib/site";

// Calm dead end for a private link that can't be used (expired, revoked, already used, unrecognized, or the person is
// already a customer). Never offers a free booking; points to normal booking and the phone number.
export function InfluencerLinkMessage({ message }: { message?: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <h1 style={{ fontSize: 22, margin: 0 }}>This booking link can&apos;t be used</h1>
      <p style={{ color: "var(--color-fg-muted)", margin: 0 }}>
        {message ?? "This link has already been used, has expired, or is no longer active."}
      </p>
      <p style={{ margin: 0 }}>
        You&apos;re always welcome to{" "}
        <Link href="/book" style={{ color: "inherit", textDecoration: "underline" }}>
          book a cleaning normally
        </Link>
        , or call or text <a href={NAP.phoneHref} style={{ color: "inherit" }}>{NAP.phoneDisplay}</a>.
      </p>
    </div>
  );
}
