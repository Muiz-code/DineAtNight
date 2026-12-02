/**
 * Server only: keeping a queued newsletter going when a run gets near
 * Vercel's time limit (300 s on Hobby) while today's allowance still has room.
 *
 * Runs stop starting new sends after RUN_BUDGET_MS. If work is left, the
 * route asks /api/cron/newsletters to carry on in a fresh function (after the
 * response, via next/server `after`), up to MAX_HOPS times a day. The cron
 * route is protected by CRON_SECRET; without it nothing chains, and the rest
 * goes with the next daily run or "Send more now" on the Sent tab.
 */

import { after } from "next/server";
import { RUN_BUDGET_MS } from "./newsletterQueue";

export { RUN_BUDGET_MS };

/** Follow-up runs one chain may start (each sends for up to RUN_BUDGET_MS) */
export const MAX_HOPS = 8;

/** Starts a follow-up queue run after this response. Returns whether one was started. */
export function continueQueueSoon(origin: string, hop = 0): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || hop >= MAX_HOPS) return false;
  after(async () => {
    try {
      // Only waits long enough for the request to arrive; the follow-up runs on its own
      await fetch(`${origin}/api/cron/newsletters?hop=${hop + 1}`, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // Timing out here is expected: the follow-up is still running
    }
  });
  return true;
}
