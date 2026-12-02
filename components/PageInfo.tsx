import type { ReactNode } from "react";

// A short block of plain, factual text under the focused pages outside the
// marketing route group (/book, /contact), which would otherwise be nothing but
// a form. Same self-contained-styles approach as LegalLinks, against the tokens
// in globals.css.
export function PageInfo({
  heading,
  children,
}: {
  heading: string;
  children: ReactNode;
}) {
  return (
    <section
      style={{
        maxWidth: "var(--max-width)",
        margin: "0 auto",
        padding: "var(--space-5) 16px var(--space-4)",
        fontSize: 14,
        lineHeight: 1.6,
        color: "var(--color-fg-muted)",
        borderTop: "1px solid var(--color-border)",
      }}
    >
      <h2 style={{ fontSize: 16, margin: "0 0 var(--space-2)", color: "var(--color-fg)" }}>
        {heading}
      </h2>
      {children}
    </section>
  );
}
