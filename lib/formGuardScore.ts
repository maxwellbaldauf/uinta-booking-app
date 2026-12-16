// Pure, dependency-free pieces of the public-form bot guard (see lib/formGuard.ts): field caps, the email
// check, and the junk-field score. No env, no IO, so scripts/verify-form-guard.ts can test it directly.

export type GuardFields = {
  fullName?: string;
  email?: string;
  phone?: string;
  address?: string;
  iceMakerBrand?: string;
  iceMakerModel?: string;
  message?: string;
};

export const FIELD_CAPS: Record<keyof GuardFields, number> = {
  fullName: 100,
  email: 254,
  phone: 30,
  address: 200,
  iceMakerBrand: 60,
  iceMakerModel: 60,
  message: 2000,
};

export const FIELD_LABELS: Record<keyof GuardFields, string> = {
  fullName: "Name",
  email: "Email",
  phone: "Phone",
  address: "Address",
  iceMakerBrand: "Ice maker brand",
  iceMakerModel: "Ice maker model",
  message: "Message",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function isPlausibleEmail(email: string): boolean {
  return email.length <= FIELD_CAPS.email && EMAIL_RE.test(email);
}

// First over-cap field, or null.
export function firstOverCap(f: GuardFields): keyof GuardFields | null {
  for (const k of Object.keys(FIELD_CAPS) as (keyof GuardFields)[]) {
    const v = f[k];
    if (typeof v === "string" && v.length > FIELD_CAPS[k]) return k;
  }
  return null;
}

// How many times adjacent LETTERS change case (McKenzie: M>c, c>K, K>e = 3). Non-letters break adjacency.
export function countCaseSwitches(s: string): number {
  let n = 0;
  let prev: "u" | "l" | null = null;
  for (const ch of s) {
    const lower = ch.toLowerCase();
    const upper = ch.toUpperCase();
    if (lower === upper) {
      prev = null; // not a cased letter
      continue;
    }
    const cur = ch === upper ? "u" : "l";
    if (prev !== null && prev !== cur) n++;
    prev = cur;
  }
  return n;
}

const hasSpace = (s: string) => /\s/.test(s);
const MIN_LEN = 10; // message and address (per the approved rules)
// Name, brand and model need 12+: the recorded bot fills those with 12-25 letters, while real 10-letter mixed-case
// words exist (FitzGerald, McLaughlin, KitchenAid) and two of them in one submission would otherwise reach 2.
const MIN_LEN_NAME_BRAND_MODEL = 12;
const MIN_SWITCHES = 3;

export type JunkReason = "junk_name" | "junk_message" | "junk_address" | "junk_brand" | "junk_model";

// One point per junk-looking field. The recorded bot fills EVERY visible text field with 15-25 random mixed-case
// letters; a real submission essentially never trips two of these at once. A score of 2+ is treated as a bot.
export function scoreJunkFields(f: GuardFields): { score: number; reasons: JunkReason[] } {
  const reasons: JunkReason[] = [];
  const name = (f.fullName ?? "").trim();
  // Letters-only on purpose: a hyphenated or apostrophe name (McKenzie-Rodriguez, O'Connor-McCarthy) is a real person,
  // while the bot's names are pure letters. (Otherwise such a name + a KitchenAid brand would reach 2.)
  const letterToken = (v: string | undefined, min: number) => {
    const t = (v ?? "").trim();
    return t.length >= min && /^[A-Za-z]+$/.test(t) && countCaseSwitches(t) >= MIN_SWITCHES;
  };
  if (letterToken(f.fullName, MIN_LEN_NAME_BRAND_MODEL)) reasons.push("junk_name");
  if (letterToken(f.message, MIN_LEN)) reasons.push("junk_message");

  const addr = (f.address ?? "").trim();
  if (addr.length >= MIN_LEN && !hasSpace(addr) && !/\d/.test(addr) && countCaseSwitches(addr) >= MIN_SWITCHES) {
    reasons.push("junk_address");
  }
  if (letterToken(f.iceMakerBrand, MIN_LEN_NAME_BRAND_MODEL)) reasons.push("junk_brand");
  if (letterToken(f.iceMakerModel, MIN_LEN_NAME_BRAND_MODEL)) reasons.push("junk_model");
  return { score: reasons.length, reasons };
}

export const BOT_SCORE_THRESHOLD = 2;
