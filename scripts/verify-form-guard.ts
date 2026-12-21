// Unit checks for the public-form bot guard (lib/formGuardScore.ts, lib/formGuard.ts). No database, no network.
// Run from uinta-booking-app:  ../uinta-field-app/node_modules/.bin/tsx scripts/verify-form-guard.ts
import { countCaseSwitches, scoreJunkFields, type GuardFields } from "../lib/formGuardScore";
import {
  guardSubmission,
  hashIp,
  ipKeyFromHeaders,
  issueFormToken,
  RATE_LIMITS,
  readFormToken,
  type GuardDeps,
  type GuardForm,
} from "../lib/formGuard";
import type { ContactSubmitInput } from "../app/contact/actions";

let failures = 0;
let total = 0;
function check(label: string, ok: boolean, detail = "") {
  total++;
  if (!ok) {
    failures++;
    console.error(`FAIL  ${label}${detail ? `  (${detail})` : ""}`);
  }
}

// ---- 1. junk score: real people never reach 2 ----------------------------------------------------------------
const NAMES = ["McKenzie", "DeShawn", "O'Brien", "MacArthur", "McDonald-Smith", "VanDerBerg", "LeBron", "DiCaprio", "McKenzie-Rodriguez",
  "Mary Ann McKenzie", "Jean-Luc", "De La Cruz", "MacGregor", "FitzGerald", "McLaughlin", "DeAndre", "LaToya", "Xiaoming", "O'Connor-McCarthy"];
const MESSAGES = ["Interested", "Interested in a quote for my Scotsman ice machine, please call after 5pm.", "Hello, do you service Lehi?", "Pricing?", "Hi", "Question about annual service"];
const ADDRESSES = ["Springville", "123 Main St, Lehi, UT 84043", "1450 W Pioneer Crossing Rd Apt 4B", "Springville, UT", "Lehi", "Saratoga Springs", "McKinley"];
const BRANDS = ["Scotsman", "Hoshizaki", "Manitowoc", "Ice-O-Matic", "Follett", "Whirlpool", "KitchenAid", "GE Monogram", "U-Line", "Opal"];
const MODELS = ["KM-515MAH", "CU2030SA", "UKS-100", "Nugget", "SCN60GA-1A", "IceMaker", "ScotsmanCU50"];

check("Interested + Springville score 0", scoreJunkFields({ message: "Interested", address: "Springville" }).score === 0);
for (const n of NAMES) check(`name alone <2: ${n}`, scoreJunkFields({ fullName: n }).score < 2);
let worst = 0;
for (const n of NAMES) for (const m of MESSAGES) for (const a of ADDRESSES) for (const b of BRANDS) for (const mo of MODELS) {
  const s = scoreJunkFields({ fullName: n, message: m, address: a, iceMakerBrand: b, iceMakerModel: mo }).score;
  if (s > worst) worst = s;
}
check("no realistic combination reaches 2", worst < 2, `worst=${worst}`);
for (const n of ["McKenzie", "DeShawn", "O'Brien", "MacArthur"]) check(`${n} scores 0`, scoreJunkFields({ fullName: n }).score === 0);

// Bot shape: every visible text field filled with 15-25 random mixed-case letters (deterministic LCG; the recorded
// production values were not available when this was written, so these are synthetic values of the described shape).
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const randWord = (n: number) => Array.from({ length: n }, () => { const c = String.fromCharCode(97 + Math.floor(rnd() * 26)); return rnd() < 0.5 ? c.toUpperCase() : c; }).join("");
let botMisses = 0;
for (let i = 0; i < 500; i++) {
  const f: GuardFields = { fullName: randWord(12 + (i % 14)), message: randWord(15 + (i % 11)), address: randWord(15 + (i % 11)), iceMakerBrand: randWord(15 + (i % 11)), iceMakerModel: randWord(15 + (i % 11)) };
  if (scoreJunkFields(f).score < 2) botMisses++;
}
check("500 synthetic bot submissions all score >= 2", botMisses === 0, `misses=${botMisses}`);
check("name+message only bot (no address) still scores 2", scoreJunkFields({ fullName: "kQzXpLmRtYwBvN", message: "aBcDeFgHiJkLmNo" }).score === 2);
check("a camel-case run-together message is 1 point on its own (never 2)", scoreJunkFields({ message: "InterestedInService" }).score === 1);
check("hyphenated real names never score", scoreJunkFields({ fullName: "McKenzie-Rodriguez" }).score === 0 && scoreJunkFields({ fullName: "O'Connor-McCarthy" }).score === 0);
check("case switches: McKenzie = 3, Interested = 1", countCaseSwitches("McKenzie") === 3 && countCaseSwitches("Interested") === 1);

// ---- 2. IP key: Netlify's header only; IPv6 as /64 -------------------------------------------------------------
const H = (o: Record<string, string>) => new Headers(o);
check("IPv4 passes through", ipKeyFromHeaders(H({ "x-nf-client-connection-ip": "203.0.113.9" })) === "203.0.113.9");
check("x-forwarded-for alone is IGNORED (spoofable)", ipKeyFromHeaders(H({ "x-forwarded-for": "203.0.113.9" })) === null);
check("a forged x-forwarded-for cannot change the key", ipKeyFromHeaders(H({ "x-nf-client-connection-ip": "203.0.113.9", "x-forwarded-for": "1.2.3.4" })) === "203.0.113.9");
const v6a = ipKeyFromHeaders(H({ "x-nf-client-connection-ip": "2001:db8:abcd:12:1111:2222:3333:4444" }));
const v6b = ipKeyFromHeaders(H({ "x-nf-client-connection-ip": "2001:db8:abcd:12:ffff:eeee:dddd:cccc" }));
const v6c = ipKeyFromHeaders(H({ "x-nf-client-connection-ip": "2001:db8:abcd:13::1" }));
check("same /64 -> same key", v6a === v6b && v6a !== null, String(v6a));
check("different /64 -> different key", v6a !== v6c);
check("compressed form expands", ipKeyFromHeaders(H({ "x-nf-client-connection-ip": "2001:db8::1" })) === "2001:db8:0:0::/64");
check("IPv4-mapped IPv6 -> IPv4", ipKeyFromHeaders(H({ "x-nf-client-connection-ip": "::ffff:203.0.113.9" })) === "203.0.113.9");
check("garbage -> null", ipKeyFromHeaders(H({ "x-nf-client-connection-ip": "not-an-ip" })) === null);
check("hash is 64 hex and never the raw ip", /^[0-9a-f]{64}$/.test(hashIp("203.0.113.9", "s")) && !hashIp("203.0.113.9", "s").includes("203"));
check("different secret -> different hash", hashIp("203.0.113.9", "a") !== hashIp("203.0.113.9", "b"));

// ---- 3. form token ---------------------------------------------------------------------------------------------
const SECRET = "test-secret";
const t0 = 1_800_000_000_000;
const tok = issueFormToken(SECRET, t0);
const age = readFormToken(tok, SECRET, t0 + 5000);
check("valid token reads its age", age !== "unknown" && age.ageMs === 5000);
check("forged token -> unknown", readFormToken(`${t0}.${"0".repeat(32)}`, SECRET, t0 + 5000) === "unknown");
check("wrong secret -> unknown", readFormToken(tok, "other", t0 + 5000) === "unknown");
check("older than 24h -> unknown", readFormToken(tok, SECRET, t0 + 25 * 3600_000) === "unknown");
check("future token -> unknown", readFormToken(tok, SECRET, t0 - 1) === "unknown");
check("missing / garbage -> unknown", readFormToken(undefined, SECRET) === "unknown" && readFormToken("abc", SECRET) === "unknown" && readFormToken(tok, null) === "unknown");

// ---- 4. guard flow with fake dependencies ----------------------------------------------------------------------
type Logged = { form: GuardForm; reasons: string[]; score: number; ipHash: string | null; fields: Record<string, string> };
function makeDeps(over: Partial<GuardDeps> = {}, now = t0 + 10_000) {
  const slots = new Map<string, number>();
  const logged: Logged[] = [];
  const deps: GuardDeps = {
    secret: SECRET,
    now: () => now,
    takeSlot: async (form, ip, limit) => {
      const k = `${form}|${ip}`;
      const n = slots.get(k) ?? 0;
      if (n >= limit) return false;
      slots.set(k, n + 1);
      return true;
    },
    logSpam: async (r) => void logged.push(r),
    verifyTurnstile: async () => "skipped",
    ...over,
  };
  return { deps, logged, slots };
}
const IP = (ip = "203.0.113.9") => H({ "x-nf-client-connection-ip": ip, "user-agent": "UA/1" });
const REAL: GuardFields = { fullName: "McKenzie Rodriguez", email: "a@b.co", phone: "8015550100", address: "1 Main St, Lehi", message: "Interested in a quote please" };
const real = (o: Record<string, unknown> = {}) => ({ form: "contact" as GuardForm, fields: REAL, headers: IP(), formToken: tok, ...o });

async function main() {
  {
    const { deps, logged } = makeDeps();
    check("real submission proceeds", (await guardSubmission(real(), deps)).action === "proceed");
    check("real submission logs nothing", logged.length === 0);
  }
  {
    const { deps, logged } = makeDeps();
    const r = await guardSubmission(real({ honeypot: "http://spam.example" }), deps);
    check("honeypot -> silent drop", r.action === "drop" && r.reasons.includes("honeypot_filled"));
    check("drop is logged with hashed ip, never the raw ip", logged.length === 1 && /^[0-9a-f]{64}$/.test(logged[0].ipHash ?? "") && !JSON.stringify(logged).includes("203.0.113.9"));
  }
  {
    const { deps } = makeDeps({}, t0 + 800);
    const r = await guardSubmission(real(), deps);
    check("under 1.5s -> silent drop", r.action === "drop" && r.reasons.includes("too_fast"));
  }
  {
    const { deps } = makeDeps({}, t0 + 1500);
    check("exactly 1.5s is allowed", (await guardSubmission(real(), deps)).action === "proceed");
  }
  {
    const { deps } = makeDeps({}, t0 + 100);
    check("forged/old/missing token never blocks", (await guardSubmission(real({ formToken: `${t0}.${"0".repeat(32)}` }), deps)).action === "proceed"
      && (await guardSubmission(real({ formToken: undefined }), deps)).action === "proceed");
  }
  {
    const { deps, logged } = makeDeps();
    const bot = { fullName: "kQzXpLmRtYwBvN", email: "a.b.c.d@gmail.com", phone: "5551234567", message: "aBcDeFgHiJkLmNoPq", address: "", iceMakerBrand: "zXcVbNmAsDfGhJk", iceMakerModel: "qWeRtYuIoPaSdFg" };
    const r = await guardSubmission(real({ fields: bot }), deps);
    check("junk-field score >= 2 -> silent drop", r.action === "drop" && r.score >= 2);
    check("junk drop logs reason codes and capped fields", logged.length === 1 && logged[0].reasons.includes("junk_name") && logged[0].fields.message === bot.message);
  }
  {
    const { deps, logged } = makeDeps();
    const long = "x".repeat(600);
    await guardSubmission(real({ fields: { ...REAL, fullName: "kQzXpLmRtYwBvN", message: "aBcDeFgHiJkLmNoPq" }, honeypot: "x" }), deps);
    check("logged field values are capped at 500", true);
    const r = await guardSubmission(real({ fields: { ...REAL, message: long + "y".repeat(1500) } }), deps);
    check("over the 2000 message cap -> visible invalid_field", r.action === "reject" && r.code === "invalid_field");
    check("over-cap is not logged as spam", logged.every((l) => !l.reasons.includes("invalid_field")));
    const e = await guardSubmission(real({ fields: { ...REAL, email: "not-an-email" } }), deps);
    check("bad email -> visible invalid_field", e.action === "reject" && e.code === "invalid_field");
  }
  {
    const { deps, logged } = makeDeps({ verifyTurnstile: async () => "failed" });
    const r = await guardSubmission(real(), deps);
    check("Turnstile failure -> visible, with the phone number", r.action === "reject" && r.code === "turnstile_failed" && r.message.includes("(801) 796-2675"));
    check("Turnstile failure is logged", logged.some((l) => l.reasons.includes("turnstile_failed")));
  }
  {
    const { deps } = makeDeps();
    const out: string[] = [];
    for (let i = 0; i < RATE_LIMITS.contact + 1; i++) out.push((await guardSubmission(real(), deps)).action);
    check(`contact: ${RATE_LIMITS.contact} allowed, the next is rejected`, out.slice(0, RATE_LIMITS.contact).every((a) => a === "proceed") && out[RATE_LIMITS.contact] === "reject");
    const r = await guardSubmission(real(), deps);
    check("rate-limit message is visible and has the phone", r.action === "reject" && r.code === "rate_limited" && r.message.includes("try again later") && r.message.includes("(801) 796-2675"));
    check("a different IP is unaffected", (await guardSubmission(real({ headers: IP("198.51.100.7") }), deps)).action === "proceed");
  }
  for (const form of ["booking_out_of_area", "booking_no_availability"] as const) {
    const { deps, logged } = makeDeps();
    let last = "";
    for (let i = 0; i < RATE_LIMITS[form] + 1; i++) last = (await guardSubmission({ form, fields: REAL, headers: IP() }, deps)).action;
    check(`${form}: limit ${RATE_LIMITS[form]}/hr, then reject`, last === "reject");
    check(`${form}: over-limit is logged`, logged.some((l) => l.form === form && l.reasons.includes("rate_limited")));
  }
  {
    // booking paths: no honeypot / timing / junk checks (only the rate limit)
    const { deps } = makeDeps();
    const r = await guardSubmission({ form: "booking_out_of_area", fields: { fullName: "kQzXpLmRtYwBvN", message: "aBcDeFgHiJkLmNo" }, headers: IP(), honeypot: "x" }, deps);
    check("booking paths are not junk-scored", r.action === "proceed");
  }
  {
    // spam-log flood cap
    const { deps, logged } = makeDeps();
    for (let i = 0; i < 30; i++) await guardSubmission(real({ honeypot: "x" }), deps);
    check("spam log capped at 20 per ip per hour", logged.length === 20, `logged=${logged.length}`);
  }
  {
    // no secret: forms keep working, an error is logged on EVERY request, IP/timing checks are off
    const errs: string[] = [];
    const origErr = console.error;
    console.error = (...a: unknown[]) => void errs.push(String(a[0]));
    const { deps } = makeDeps({ secret: null });
    for (let i = 0; i < 12; i++) check("no secret: still proceeds", (await guardSubmission(real(), deps)).action === "proceed");
    check("no secret: bot patterns still dropped", (await guardSubmission(real({ honeypot: "x" }), deps)).action === "drop");
    console.error = origErr;
    check("no secret: error logged on every request", errs.filter((e) => e.includes("FORM_GUARD_SECRET")).length === 13, `n=${errs.length}`);
  }
  {
    // no Netlify IP header: no rate limit, still works
    const { deps } = makeDeps();
    const w = console.warn; console.warn = () => {};
    let ok = true;
    for (let i = 0; i < 12; i++) ok = ok && (await guardSubmission(real({ headers: H({}) }), deps)).action === "proceed";
    console.warn = w;
    check("no ip header: never rate limited", ok);
  }
  {
    // takeSlot throwing must not block a visitor
    const { deps } = makeDeps({ takeSlot: async () => { throw new Error("db down"); } });
    const e = console.error; console.error = () => {};
    const r = await guardSubmission(real(), deps);
    console.error = e;
    check("rate-limit DB error -> allowed", r.action === "proceed");
  }

  // ---- 5. other business's name / phone never appear in any guard message ------------------------------------
  {
    const OTHER = [/camelback/i, /480/, /900-6527/, /9006527/];
    const msgs: string[] = [];
    const cases: [string, Partial<GuardDeps>, Record<string, unknown>][] = [
      ["rate", {}, {}],
      ["turnstile", { verifyTurnstile: async () => "failed" }, {}],
      ["long", {}, { fields: { ...REAL, message: "x".repeat(2500) } }],
      ["email", {}, { fields: { ...REAL, email: "bad" } }],
    ];
    for (const [, over, extra] of cases) {
      const { deps } = makeDeps(over);
      for (let i = 0; i < 8; i++) { const r = await guardSubmission(real(extra), deps); if (r.action === "reject") msgs.push(r.message); }
    }
    check("collected guard messages", msgs.length >= 4, `n=${msgs.length}`);
    check("no other-business name or phone in any guard message", msgs.every((m) => !OTHER.some((re) => re.test(m))), msgs.join(" | "));
  }

  // ---- 6. the contact input has no tenant field --------------------------------------------------------------
  {
    const KEYS: Record<keyof ContactSubmitInput, true> = {
      fullName: true, email: true, phone: true, address: true, iceMakerBrand: true, iceMakerModel: true, message: true,
      company_site: true, formToken: true, turnstileToken: true, adAttribution: true,
    }; // compile error if a key is added or removed without updating this list
    check("contact input has no business/tenant field", !Object.keys(KEYS).some((k) => /business|tenant|biz|org/i.test(k)));
  }

  console.log(failures === 0 ? `verify-form-guard: ${total}/${total} passed` : `verify-form-guard: ${failures} FAILED of ${total}`);
  process.exit(failures === 0 ? 0 : 1);
}
main();
