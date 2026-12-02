// Weekly content drafts — called from netlify/functions/weekly-content-drafts.mts.
// Reads LAST week's real completed jobs and PUBLISHES a local blog post built from our own job records (counts by city, machine mix,
// day of week, running month/year/all-time and per-city totals, week-over-week):
// the row is saved to content_drafts (migration 036, owned by uinta-field-app) as
// status 'posted' and appears at /blog within the hour (lib/blogPosts.ts). One per
// week, never overwritten. (Google Business Profile posts are made daily, per city,
// by lib/jobs/runDailyCityPosts.ts.)
//
// Relative imports only (the function bundle doesn't resolve "@/" aliases).
import Anthropic from "@anthropic-ai/sdk";
import { businessDb, businessTz, getBusiness } from "../tenant/business";
import { todayISODate, addDaysToISODate } from "../time/zone";
import { citySlug, longDate, machineLabel, monthLabel } from "../cityFacts";

const MODEL = "claude-sonnet-5-5";

type Row = {
  scheduled_date: string | null;
  property: {
    city: string | null;
    service_type: string;
    ice_maker_brand: string | null;
    customers: { archived_at: string | null } | null;
  } | null;
};

type Count = { label: string; count: number };

export type CityFacts = {
  name: string;
  slug: string;
  count: number; // cleanings last week
  machines: Count[]; // machine labels last week, with counts
  allTimeCount: number; // every completed cleaning here, up to the end of the week
  firstMonth: string; // month of the first one ("October 2026")
  firstThisWeek: boolean; // the first cleaning(s) we ever did here were this week
};

export type WeeklyFacts = {
  weekStart: string;
  weekEnd: string;
  jobCount: number;
  cities: CityFacts[];
  machines: Count[]; // all machine labels last week
  weekdays: Count[]; // cleanings by day of the week, overall (never per city)
  previousWeekCount: number; // the week before
  monthLabel: string; // month the week ends in, e.g. "November"
  monthToDate: number; // cleanings so far that month, through the end of the week
  year: number;
  yearToDate: number;
  allTimeCount: number;
  firstMonth: string; // month of our first recorded cleaning
};

// Monday..Sunday of the most recent fully finished week, in the business's tz.
export function lastWeekRange(today: string): { start: string; end: string } {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const thisMonday = addDaysToISODate(today, -((dow + 6) % 7));
  return { start: addDaysToISODate(thisMonday, -7), end: addDaysToISODate(thisMonday, -1) };
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function tally(map: Map<string, number>): Count[] {
  return [...map.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

// All completed residential cleanings up to `end` (archived customers excluded,
// like every other public page), paged because the API caps a response at 1000.
async function loadHistory(end: string): Promise<{ date: string; city: string; machine: string }[]> {
  const out: { date: string; city: string; machine: string }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await businessDb()
      .from("jobs")
      .select(
        "scheduled_date, property:properties!inner(city, service_type, ice_maker_brand, customers(archived_at))"
      )
      .in("status", ["completed", "charged"])
      .eq("is_fee_charge", false)
      .lte("scheduled_date", end)
      .order("scheduled_date", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`weekly drafts query failed: ${error.message}`);
    const rows = (data ?? []) as unknown as Row[];
    for (const r of rows) {
      const p = r.property;
      if (!r.scheduled_date || !p?.city || p.service_type !== "residential" || p.customers?.archived_at) continue;
      if (!citySlug(p.city)) continue; // same rule as the per-city lines, so totals add up
      out.push({ date: r.scheduled_date, city: p.city.trim(), machine: machineLabel(p.ice_maker_brand) });
    }
    if (rows.length < 1000) break;
  }
  return out;
}

export async function loadWeeklyFacts(start: string, end: string): Promise<WeeklyFacts> {
  const history = await loadHistory(end);
  const prevStart = addDaysToISODate(start, -7);
  const prevEnd = addDaysToISODate(start, -1);
  const monthPrefix = end.slice(0, 7);
  const yearPrefix = end.slice(0, 4);

  const byCity = new Map<
    string,
    { name: string; week: number; all: number; first: string; machines: Map<string, number> }
  >();
  const machines = new Map<string, number>();
  const weekdays = new Map<string, number>();
  let jobCount = 0;
  let previousWeekCount = 0;
  let monthToDate = 0;
  let yearToDate = 0;

  for (const h of history) {
    const slug = citySlug(h.city);
    if (!slug) continue;
    const e = byCity.get(slug) ?? { name: h.city, week: 0, all: 0, first: h.date, machines: new Map() };
    e.all++;
    e.name = h.city; // rows run oldest to newest, so the newest spelling wins
    if (h.date < e.first) e.first = h.date;
    if (h.date.startsWith(monthPrefix)) monthToDate++;
    if (h.date.startsWith(yearPrefix)) yearToDate++;
    if (h.date >= prevStart && h.date <= prevEnd) previousWeekCount++;
    if (h.date >= start && h.date <= end) {
      e.week++;
      jobCount++;
      e.machines.set(h.machine, (e.machines.get(h.machine) ?? 0) + 1);
      machines.set(h.machine, (machines.get(h.machine) ?? 0) + 1);
      const day = WEEKDAYS[new Date(`${h.date}T00:00:00Z`).getUTCDay()];
      weekdays.set(day, (weekdays.get(day) ?? 0) + 1);
    }
    byCity.set(slug, e);
  }

  const firstDate = history.length ? history[0].date : start;
  return {
    weekStart: start,
    weekEnd: end,
    jobCount,
    cities: [...byCity.entries()]
      .filter(([, e]) => e.week > 0)
      .map(([slug, e]) => ({
        name: e.name,
        slug,
        count: e.week,
        machines: tally(e.machines),
        allTimeCount: e.all,
        firstMonth: monthLabel(e.first),
        firstThisWeek: e.all === e.week,
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    machines: tally(machines),
    weekdays: tally(weekdays),
    previousWeekCount,
    monthLabel: monthLabel(end).split(" ")[0],
    monthToDate,
    year: Number(yearPrefix),
    yearToDate,
    allTimeCount: history.length,
    firstMonth: monthLabel(firstDate),
  };
}

const RULES = `Write for Uinta Ice Co., a residential ice machine cleaning service based in Lehi, Utah that travels to customers' homes.
Use ONLY the facts provided below. Do not invent anything: no customer names or stories, no street addresses, no prices, no reviews or ratings, no quotes, no statistics, no results or claims about how machines performed, no promotions, no claim of an office or storefront anywhere. Do not name individual customers or describe any specific home.
Never name a county, valley or region (only the exact cities given), never say "nearby" areas, never describe how a visit works or what the customer does or doesn't need to do, and never characterize the machines beyond the labels given (a "Residential ice machine" label means the brand wasn't recorded; just call it a residential ice machine). If you run out of facts, stop: a shorter post is better than filler.
Tone: plain, understated, local. No emojis, no hashtags, no exclamation marks, no marketing hype.
Do not add benefits, process details, counties, or any statement that is not directly in the facts. Mention the cities and months/machines only as given. Say "based in Lehi" if you mention where we're based.`;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const counts = (cs: Count[]) => cs.map((c) => `${c.label} (${c.count})`).join(", ");

// Every number the post may use is computed here, from our own completed-job
// records; the model is told to copy them and never do arithmetic.
export function factsBlock(f: WeeklyFacts, site: string): string {
  const cityLines = f.cities.map((c) => {
    const parts = [
      `${plural(c.count, "cleaning", "cleanings")} that week (${counts(c.machines)})`,
      // A lone first-ever cleaning in a town would point at one household.
      c.firstThisWeek
        ? c.count === 1
          ? ""
          : "these were our first completed cleanings in this city"
        : `${c.allTimeCount} completed cleanings here in total since ${c.firstMonth}`,
    ].filter(Boolean);
    return `- ${c.name}: ${parts.join("; ")}`;
  });
  const top = f.cities.length > 1 && f.cities[0].count > f.cities[1].count ? f.cities[0] : null;
  const lines = [
    `Week of ${longDate(f.weekStart)} (${f.weekStart} to ${f.weekEnd}). ${plural(f.jobCount, "completed residential cleaning", "completed residential cleanings")} across ${plural(f.cities.length, "city", "cities")}.`,
    `Week before (${longDate(addDaysToISODate(f.weekStart, -7))}): ${plural(f.previousWeekCount, "cleaning", "cleanings")}. ${
      f.jobCount === f.previousWeekCount
        ? "That is the same number as the week of " + longDate(f.weekStart) + "."
        : `The week of ${longDate(f.weekStart)} had ${plural(Math.abs(f.jobCount - f.previousWeekCount), "cleaning", "cleanings")} ${f.jobCount > f.previousWeekCount ? "more" : "fewer"}.`
    }`,
    `So far in ${f.monthLabel} ${f.year}, through ${longDate(f.weekEnd)}: ${plural(f.monthToDate, "cleaning", "cleanings")}. So far in ${f.year}: ${plural(f.yearToDate, "cleaning", "cleanings")}. All time since ${f.firstMonth}: ${plural(f.allTimeCount, "cleaning", "cleanings")}.`,
    `Machines that week: ${counts(f.machines)}.`,
    // With only a cleaning or two, a weekday would point at one household.
    f.jobCount >= 3 ? `Days of the week the cleanings fell on: ${counts(f.weekdays)}.` : "",
    top ? `City with the most cleanings that week: ${top.name} (${top.count}).` : "",
    "By city:",
    ...cityLines,
    `Booking page: ${site}/book`,
  ];
  return lines.filter(Boolean).join("\n");
}

// Digits in `text` that don't appear anywhere in the facts. The post is
// published unreviewed, so an invented figure must never reach /blog.
// A coarse guard, not a proof: a wrong figure that equals another number in the
// facts still passes (the prompt and the precomputed facts carry that load), but
// it catches invented figures and spelled-out numbers ("five", "twice").
export function unsupportedNumbers(text: string, facts: string): string[] {
  const allowed = new Set(facts.match(/\d+/g) ?? []);
  const digits = [...new Set(text.match(/\d+/g) ?? [])].filter((n) => !allowed.has(n));
  const words = text.match(
    /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twice|thrice|dozen|double|triple|half)\b/gi
  );
  return [...digits, ...new Set((words ?? []).map((w) => w.toLowerCase()))];
}

async function generate(client: Anthropic, prompt: string, maxTokens: number): Promise<string> {
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    // Factual copy: no extended thinking. A full 300-450 word post measured
    // about 4 s end to end, so even the one retry stays inside the scheduled
    // function's 30 s limit.
    // This model turns thinking off with "between_tools" ("disabled" is rejected);
    // the installed SDK (0.124) predates that value, hence the cast.
    thinking: { type: "between_tools" } as unknown as Anthropic.Messages.ThinkingConfigParam,
    messages: [{ role: "user", content: prompt }],
  });
  const text = res.content
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("")
    .trim();
  // Published unreviewed, so never publish a cut-off post.
  if (res.stop_reason !== "end_turn") throw new Error(`model stopped early (stop_reason: ${res.stop_reason})`);
  if (!text) throw new Error("empty model response");
  return text;
}

export async function runWeeklyContentDrafts(): Promise<{ status: string; weekStart?: string }> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error("weekly-content-drafts: ANTHROPIC_API_KEY is not set");
    return { status: "no-api-key" };
  }

  const { start, end } = lastWeekRange(todayISODate(await businessTz()));
  const db = businessDb();

  // Idempotent per (week_start, kind): never overwrite or duplicate a week.
  const { data: existing, error: exErr } = await db
    .from("content_drafts")
    .select("kind")
    .eq("week_start", start);
  if (exErr) throw new Error(`weekly drafts lookup failed: ${exErr.message}`);
  const have = new Set((existing ?? []).map((r: { kind: string }) => r.kind));
  if (have.has("blog_post")) return { status: "already-published", weekStart: start };

  const facts = await loadWeeklyFacts(start, end);
  if (facts.jobCount === 0) {
    console.log("weekly-content-drafts: no completed jobs last week; nothing drafted", { start, end });
    return { status: "no-jobs", weekStart: start };
  }

  const rows = await buildDraftRows(new Anthropic({ apiKey }), facts, have);
  const { error } = await db.from("content_drafts").insert(rows);
  if (error) throw new Error(`weekly drafts insert failed: ${error.message}`);
  console.log("weekly-content-drafts: published", { start, kinds: rows.map((r) => r.kind) });
  return { status: "published", weekStart: start };
}

// Generates the missing rows (no DB access), so the text can be previewed
// without writing anything.
export async function buildDraftRows(
  client: Anthropic,
  facts: WeeklyFacts,
  have: Set<string> = new Set()
): Promise<Record<string, unknown>[]> {
  const start = facts.weekStart;
  const site = (await getBusiness()).site_origin.replace(/\/+$/, "");
  const cityNames = facts.cities.map((c) => c.name);
  const rows: Record<string, unknown>[] = [];

  if (!have.has("blog_post")) {
    const facts_ = factsBlock(facts, site);
    // 300-450 words only when there is enough data; a slow week stays short.
    const length =
      facts.jobCount >= 4 && facts.cities.length >= 3
        ? "a local blog post of 300-450 words"
        : "a short local blog post, as long as the facts support and no longer (100-250 words); a short post is better than filler";
    const prompt = `${RULES}\n\nTask: ${length}, about the ice machine cleanings in the week given below, written for homeowners in those areas. Use the facts to give a fuller picture of the week: open with the week's total and the comparison with the week before exactly as the facts state it; give each city its own short paragraph covering its cleanings that week, the machines, and its running total where the facts give one; then, only where the facts give them, a short paragraph on the month-to-date, year-to-date and all-time counts, the days of the week, and the machine mix. Copy every number exactly as given in the facts: never add, subtract, round, or compare numbers beyond what the facts state, and never call anything a record, a trend, busy or slow. Write every number as digits, never as words. It is published permanently, so refer to the week by its date ("the week of ..."), never "last week" or "this week". Mention a city by its exact name. Do not mention these instructions or comment on what the post does or does not include. End with one sentence noting that homeowners in these areas can book a cleaning online. First line: the title only (no "Title:" prefix, no quotes), and it must include the week's date. Then a blank line, then the body in plain paragraphs. Output nothing else.\n\nFacts:\n${facts_}`;
    let raw = await generate(client, prompt, 3000);
    let bad = unsupportedNumbers(raw, facts_);
    if (bad.length) {
      // One retry with the offending figures called out; the post is published
      // unreviewed, so a second miss skips the week (alert email) rather than publish.
      raw = await generate(
        client,
        `${prompt}\n\nA previous attempt used numbers or number words that are not in the facts: ${bad.join(", ")}. Rewrite the post using only digits that appear in the facts.`,
        3000
      );
      bad = unsupportedNumbers(raw, facts_);
      if (bad.length) throw new Error(`post used numbers not in the facts: ${bad.join(", ")}`);
    }
    const [title, ...rest] = raw.split("\n");
    rows.push({
      week_start: start,
      kind: "blog_post",
      title: title.replace(/^#+\s*/, "").slice(0, 200),
      body: rest.join("\n").trim() || raw,
      cities: cityNames,
      source_job_count: facts.jobCount,
      status: "posted",
      posted_at: new Date().toISOString(),
    });
  }

  return rows;
}
