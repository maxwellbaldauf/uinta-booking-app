"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { issueContactFormToken, submitContactForm } from "@/app/contact/actions";
import { TurnstileWidget } from "@/components/contact/TurnstileWidget";
import { takeContactPrefill } from "@/lib/contactHandoff";
import { readStoredAttribution } from "@/lib/adAttribution";
import { Field, inputStyle, buttonStyle, ErrorBanner } from "@/components/ui/form";
import { AddressAutocompleteField } from "@/components/booking/AddressAutocompleteField";

const FROM_INTRO: Record<string, { title: string; body: string }> = {
  out_of_area: {
    title: "Outside our service area",
    body: "Your address is outside where we currently service. Leave your details and we'll reach out if that changes.",
  },
  no_availability: {
    title: "No openings right now",
    body: "We don't have an open arrival window at the moment. Send your details and we'll get you scheduled.",
  },
  geocode_failed: {
    title: "We couldn't find that address",
    body: "Double-check the address below (or add a landmark) and we'll follow up.",
  },
};

export function ContactForm() {
  const [from, setFrom] = useState<string | null>(null);
  const intro = from && Object.hasOwn(FROM_INTRO, from) ? FROM_INTRO[from] : undefined;
  const [f, setF] = useState({
    fullName: "",
    email: "",
    phone: "",
    address: "",
    iceMakerBrand: "",
    iceMakerModel: "",
    message: "",
  });

  // One-time handoff from the booking dead end (lib/contactHandoff.ts): read
  // and delete the stashed details, then prefill. Done in an effect rather than
  // a state initializer because sessionStorage doesn't exist during SSR, and a
  // client-only initial value would mismatch the server HTML on hydration. In
  // dev strict mode this runs twice; the first run deletes the key, so the
  // second finds nothing and (returning early) leaves the prefilled state alone.
  useEffect(() => {
    const p = takeContactPrefill();
    if (!p) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sanctioned: reads an external store (sessionStorage) once on mount; can't be an initializer without a hydration mismatch.
    setF((prev) => ({
      ...prev,
      fullName: prev.fullName || p.name || "",
      email: prev.email || p.email || "",
      phone: prev.phone || p.phone || "",
      address: prev.address || p.address || "",
      iceMakerBrand: prev.iceMakerBrand || p.brand || "",
      iceMakerModel: prev.iceMakerModel || p.model || "",
    }));
    if (p.from) setFrom(p.from);
  }, []);
  // Bot guard (lib/formGuard.ts): a signed start time fetched on mount, a decoy field real visitors never see or fill,
  // and the optional Turnstile token.
  const [formToken, setFormToken] = useState<string | undefined>();
  const [decoy, setDecoy] = useState("");
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const onTurnstileToken = useCallback((t: string | null) => setTurnstileToken(t), []);
  useEffect(() => {
    let alive = true;
    issueContactFormToken()
      .then((t) => alive && setFormToken(t ?? undefined))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((prev) => ({ ...prev, [k]: e.target.value }));

  const canSubmit = (f.email.trim() || f.phone.trim()) && !busy;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    const res = await submitContactForm({
      ...f,
      company_site: decoy,
      formToken,
      turnstileToken: turnstileToken ?? undefined,
      adAttribution: readStoredAttribution() ?? undefined,
    });
    setBusy(false);
    if (res.ok) setSent(true);
    else {
      setError(res.error);
      setTurnstileToken(null);
      setTurnstileReset((n) => n + 1); // tokens are single-use
    }
  }

  if (sent) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
        <h1 style={{ fontSize: 22, margin: 0 }}>Thanks — we&apos;ll be in touch</h1>
        <p style={{ color: "var(--color-fg-muted)", margin: 0 }}>
          We&apos;ve got your message and will reach out soon.
        </p>
        <Link href="/" style={{ color: "var(--color-primary)" }}>
          ← Back to home
        </Link>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}
    >
      <h1 style={{ fontSize: 22, margin: 0 }}>{intro ? intro.title : "Contact us"}</h1>
      <p style={{ color: "var(--color-fg-muted)", margin: 0 }}>
        {intro ? intro.body : "Not ready to book, or have a question? Send us a note."}
      </p>

      <Field label="Your name">
        <input style={inputStyle} value={f.fullName} onChange={set("fullName")} autoComplete="name" />
      </Field>
      <Field label="Email">
        <input style={inputStyle} type="email" inputMode="email" value={f.email} onChange={set("email")} autoComplete="email" />
      </Field>
      <Field label="Phone">
        <input style={inputStyle} type="tel" inputMode="tel" value={f.phone} onChange={set("phone")} autoComplete="tel" />
      </Field>
      <Field label="Property address" hint="Optional">
        <AddressAutocompleteField
          value={f.address}
          onChange={(address) => setF((prev) => ({ ...prev, address }))}
        />
      </Field>
      <Field label="Ice maker brand / model" hint="Optional">
        <div style={{ display: "flex", gap: "var(--space-2)" }}>
          <input style={inputStyle} placeholder="Brand" value={f.iceMakerBrand} onChange={set("iceMakerBrand")} />
          <input style={inputStyle} placeholder="Model" value={f.iceMakerModel} onChange={set("iceMakerModel")} />
        </div>
      </Field>
      <Field label="Message">
        <textarea
          style={{ ...inputStyle, minHeight: 96, resize: "vertical" }}
          value={f.message}
          onChange={set("message")}
        />
      </Field>

      {/* Decoy for bots: looks like a normal field, hidden from sight, keyboard and screen readers (not display:none,
          which simple bots skip). Any value in it marks the submission as a bot. */}
      <div
        aria-hidden="true"
        style={{ position: "absolute", left: "-10000px", top: "auto", width: 1, height: 1, overflow: "hidden" }}
      >
        <label>
          Company website
          <input
            type="text"
            name="company_site"
            tabIndex={-1}
            autoComplete="off"
            value={decoy}
            onChange={(e) => setDecoy(e.target.value)}
          />
        </label>
      </div>

      <TurnstileWidget onToken={onTurnstileToken} resetKey={turnstileReset} />

      {error && <ErrorBanner>{error}</ErrorBanner>}

      <button type="submit" disabled={!canSubmit} style={{ ...buttonStyle, opacity: canSubmit ? 1 : 0.6 }}>
        {busy ? "Sending…" : "Send message"}
      </button>
    </form>
  );
}
