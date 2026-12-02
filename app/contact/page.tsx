import { ContactForm } from "@/components/contact/ContactForm";
import { BrandBar } from "@/components/BrandBar";
import { LegalLinks } from "@/components/LegalLinks";
import { PageInfo } from "@/components/PageInfo";
import Link from "next/link";
import { NAP } from "@/lib/site";
import { pageMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata = pageMetadata({
  title: "Contact Uinta Ice Co. | Ice Machine Cleaning in Utah",
  description: `Questions about ice machine cleaning in Utah? Send Uinta Ice Co. a message, or call or text ${NAP.phoneDisplay}. Based in Lehi, serving a 75-mile radius.`,
  path: "/contact",
});

// No query-string prefill: personal data never goes in this URL. The booking
// dead end hands its details over through sessionStorage instead (see
// lib/contactHandoff.ts and ContactForm).
export default function ContactPage() {
  return (
    <>
      <BrandBar />
      <main className="page" data-clarity-mask="true">
        <ContactForm />
      </main>
      <PageInfo heading="About Uinta Ice Co.">
        <p style={{ margin: "0 0 var(--space-2)" }}>
          Uinta Ice Co. cleans residential ice machines in Utah homes: we
          descale, deep clean, and sanitize them. We’re based in Lehi and serve
          anywhere within 75 miles of Lehi. We don’t do appliance repair.
        </p>
        <p style={{ margin: "0 0 var(--space-2)" }}>
          Prefer to call or text? Reach us at{" "}
          <a href={NAP.phoneHref} style={{ color: "inherit" }}>
            {NAP.phoneDisplay}
          </a>{" "}
          or{" "}
          <a href={NAP.emailHref} style={{ color: "inherit" }}>
            {NAP.email}
          </a>
          .
        </p>
        <p style={{ margin: 0 }}>
          Ready to schedule? <Link href="/book" style={{ color: "inherit" }}>Book a cleaning online</Link>,
          see <Link href="/ice-machine-cleaning" style={{ color: "inherit" }}>what a visit includes</Link>,
          or check <Link href="/service-areas" style={{ color: "inherit" }}>where we work</Link>.
        </p>
      </PageInfo>
      <LegalLinks />
    </>
  );
}
