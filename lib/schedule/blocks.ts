// Mirror of the arrival_blocks table (supabase/arrival-blocks.sql): the seven
// fixed 1.5-hour arrival windows a job can be booked into. Block times are fixed
// business config — if they ever change, update this file AND the arrival_blocks
// table together. This file is also copied verbatim into Project B.
//
// Each block is ~60 min of work plus ~20-30 min of drive time between clustered
// stops, so ~1.5 hours door to door. One job per (date, block), globally.

export type ArrivalBlock = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type ArrivalBlockDef = {
  index: ArrivalBlock;
  startsAt: string; // "HH:MM", 24-hour, business-local wall clock
  endsAt: string;
  label: string;
};

export const ARRIVAL_BLOCKS: ArrivalBlockDef[] = [
  { index: 1, startsAt: "07:00", endsAt: "08:30", label: "7:00–8:30 AM" },
  { index: 2, startsAt: "08:30", endsAt: "10:00", label: "8:30–10:00 AM" },
  { index: 3, startsAt: "10:00", endsAt: "11:30", label: "10:00–11:30 AM" },
  { index: 4, startsAt: "11:30", endsAt: "13:00", label: "11:30 AM–1:00 PM" },
  { index: 5, startsAt: "13:00", endsAt: "14:30", label: "1:00–2:30 PM" },
  { index: 6, startsAt: "14:30", endsAt: "16:00", label: "2:30–4:00 PM" },
  { index: 7, startsAt: "16:00", endsAt: "17:30", label: "4:00–5:30 PM" },
];

// Longest arrival window (in blocks) ever shown to a customer: 2 x 90 min = 3 hours.
export const ARRIVAL_WINDOW_MAX_BLOCKS = 2;

export const ARRIVAL_BLOCK_OPTIONS: { value: ArrivalBlock; label: string }[] =
  ARRIVAL_BLOCKS.map((b) => ({ value: b.index, label: b.label }));

function to12Hour(time24: string): string {
  const [h, m] = time24.split(":").map(Number);
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

// Display helper — tolerant of the null/legacy values that can still turn up
// (an old cached offline snapshot, a job row from before this column existed).
//
// blocksNeeded > 1 (a commercial reservation) formats a combined range across
// the start block's startsAt and the end block's endsAt, always showing AM/PM
// on both sides (unlike the hand-authored single-block labels above, which
// sometimes omit it when both ends share a period) since the synthesized
// range is more often read out of context (e.g. a calendar badge).
export function arrivalBlockLabel(
  index: number | null | undefined,
  blocksNeeded = 1
): string {
  if (index == null) return "—";
  const start = ARRIVAL_BLOCKS.find((b) => b.index === index);
  if (!start) return `Block ${index}`;
  if (blocksNeeded <= 1) return start.label;

  // The ARRIVAL WINDOW a customer is promised never exceeds ARRIVAL_WINDOW_MAX_BLOCKS blocks (3 hours), however
  // many machines the visit has: a 6-machine job still reserves 6 blocks on the schedule (see visitEndTime and
  // blocks_needed), but the customer is only told "arrive between X and X+3h".
  const windowBlocks = Math.min(blocksNeeded, ARRIVAL_WINDOW_MAX_BLOCKS);
  const end = ARRIVAL_BLOCKS.find((b) => b.index === index + windowBlocks - 1);
  // No end block = a multi-block visit that STARTS in the last block and runs past the end of the day
  // (settings.last_block_overflow, migration 060). Its arrival window is just that one block.
  if (!end) return start.label;

  return `${to12Hour(start.startsAt)} – ${to12Hour(end.endsAt)}`;
}

// Minutes of work + travel one block stands for (every block is 90 minutes, back to back).
export const BLOCK_MINUTES = 90;

function toMinutes(time24: string): number {
  const [h, m] = time24.split(":").map(Number);
  return h * 60 + m;
}

// Business-local "HH:MM" when a visit that starts in block `index` and holds `blocksNeeded` blocks is
// finished. Normally the end of its last block; when the visit starts in the last block and overflows
// the day (e.g. a 3-machine job at 4:00 PM) it keeps going 90 minutes per extra block, so the calendar
// event, invite and tech alert show the TRUE length. Null when the start block is unknown. Capped at
// 23:59 so it is always a valid same-day wall-clock time.
export function visitEndTime(index: number | null | undefined, blocksNeeded = 1): string | null {
  const start = ARRIVAL_BLOCKS.find((b) => b.index === index);
  if (!start) return null;
  const minutes = Math.min(toMinutes(start.startsAt) + Math.max(blocksNeeded, 1) * BLOCK_MINUTES, 23 * 60 + 59);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// End time of the CUSTOMER-facing calendar invite: the visit's true length, but never more than the longest arrival
// window we promise (ARRIVAL_WINDOW_MAX_BLOCKS blocks = 3 hours). A 6-machine visit still occupies the owner's
// calendar for its real length (visitEndTime); the customer's invite just shows their 3-hour arrival window.
export function customerInviteEndTime(index: number | null | undefined, blocksNeeded = 1): string | null {
  return visitEndTime(index, Math.min(Math.max(blocksNeeded, 1), ARRIVAL_WINDOW_MAX_BLOCKS));
}

// "7:00 PM"-style version of visitEndTime, for showing the owner when a long visit really finishes.
export function visitEndLabel(index: number | null | undefined, blocksNeeded = 1): string | null {
  const start = ARRIVAL_BLOCKS.find((b) => b.index === index);
  if (!start) return null;
  // visitEndTime is capped at 23:59 for calendar validity; the owner should still be told when a visit runs past midnight.
  if (toMinutes(start.startsAt) + Math.max(blocksNeeded, 1) * BLOCK_MINUTES >= 24 * 60) return "past midnight";
  const end = visitEndTime(index, blocksNeeded);
  return end ? to12Hour(end) : null;
}

// Rough on-site duration for N machines, for customer-facing copy: about an hour per machine.
export function visitDurationText(machines: number): string {
  const n = Math.max(1, Math.trunc(machines) || 1);
  if (n === 1) return "about an hour";
  const word = ["", "", "two", "three", "four", "five", "six"][n] ?? String(n);
  return `about ${word} hours`;
}

export function isArrivalBlock(value: unknown): value is ArrivalBlock {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 7;
}
