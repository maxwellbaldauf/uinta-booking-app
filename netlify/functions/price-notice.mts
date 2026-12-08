import type { Config } from "@netlify/functions";
import { runPriceNoticeSweep } from "../../lib/jobs/runPriceNoticeSweep";

// Daily price-change notice sweep (see lib/jobs/runPriceNoticeSweep.ts). Same pattern as
// pre-visit-reminders.mts: a thin scheduled entry point, logic in lib/ with relative imports only.
//
// INERT unless the Netlify env var PRICE_NOTICE_ENABLED is exactly "true". Even then it only
// LISTS who would be emailed unless PRICE_NOTICE_DRY_RUN is exactly "false". At most
// MAX_SENDS_PER_RUN (default 5) are emailed per run.
//
// Cron is UTC with no DST awareness; every date inside the sweep is computed in the business
// timezone at run time. Offset from the 14:00 reminder function and the field app's 14:15 one.
async function handler() {
  const r = await runPriceNoticeSweep();
  console.log("price-notice: sweep complete", {
    enabled: r.enabled, dryRun: r.dryRun, migrationApplied: r.migrationApplied,
    due: r.due.length, deferred: r.deferred.length, sendByHand: r.sendByHand.length,
    notYetDue: r.notYetDue.length, waiting: r.waiting.length, sent: r.sent, failed: r.failed,
    // Who would be / needs to be handled by hand (names only, no addresses in logs).
    dueNames: r.due.map((c) => c.customerName), sendByHandNames: r.sendByHand.map((c) => c.customerName),
  });
}

export default handler;

export const config: Config = {
  schedule: "30 14 * * *",
};
