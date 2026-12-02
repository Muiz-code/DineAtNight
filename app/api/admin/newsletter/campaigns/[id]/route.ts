import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { quotaStatus } from "@/lib/emailQuota";
import { changeCampaign, deleteCampaign, runCampaign, type RunOutcome } from "@/lib/newsletterSender";
import { continueQueueSoon } from "@/lib/newsletterContinue";
import { RUN_BUDGET_MS, composeSummary } from "@/lib/newsletterQueue";

// "Send more now" and Resume send in this request (Vercel Hobby: 300 s at most)
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

/** The result line after "Send more now" / Resume */
async function runMessage(outcome: RunOutcome): Promise<string> {
  if (!outcome.ran) {
    if (outcome.reason === "busy") return "This email is already sending. Refresh in a minute to see how far it's got.";
    if (outcome.reason === "missing") return "This email couldn't be found. Refresh the page.";
    if (outcome.reason === "done") return "Everyone has already been sent this email.";
    return "This email is paused or cancelled, so nothing was sent.";
  }
  const p = outcome.progress;
  let perDay = 0;
  try {
    perDay = (await quotaStatus()).perDay;
  } catch (err) {
    console.error("[newsletter/campaigns/:id] couldn't read today's email allowance:", err);
  }
  const summary =
    outcome.sentNow + outcome.copiesSentNow === 0 && outcome.reason === "quota"
      ? "Today's email allowance is used up, so nothing more was sent. The rest goes out with tomorrow morning's run."
      : composeSummary({
          sentNow: outcome.sentNow,
          copiesSentNow: outcome.copiesSentNow,
          remaining: p ? p.pending + p.copiesPending : 0,
          status: outcome.status ?? "scheduled",
          perDay,
        });
  return outcome.note ? `${summary} ${outcome.note}` : summary;
}

/**
 * POST /api/admin/newsletter/campaigns/:id  { action: "pause" | "resume" | "cancel" | "send-now" }
 * Sent tab actions on a queued campaign. Resume and "send-now" also send as
 * much as today's allowance allows, straight away.
 * → { ok, status, progress?, message }
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const started = Date.now();
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const action = body.action;
  if (action !== "pause" && action !== "resume" && action !== "cancel" && action !== "send-now") {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    if (action !== "send-now") {
      const changed = await changeCampaign(id, action);
      if (!changed.ok) return NextResponse.json({ error: changed.error }, { status: changed.status });
      if (action !== "resume") {
        return NextResponse.json({
          ok: true,
          status: changed.status,
          message: action === "pause"
            ? "Paused. Nothing more goes out until you resume it."
            : "Cancelled. Nobody else will be sent this email.",
        });
      }
    }
    const outcome = await runCampaign(id, { deadline: started + RUN_BUDGET_MS });
    if (outcome.reason === "time") continueQueueSoon(req.nextUrl.origin);
    return NextResponse.json({
      ok: true,
      status: outcome.status ?? null,
      progress: outcome.progress ?? null,
      message: await runMessage(outcome),
    });
  } catch (err) {
    console.error(`[newsletter/campaigns/:id] ${action} failed for ${id}:`, err);
    return NextResponse.json({ error: "That didn't work. Please refresh the page and try again." }, { status: 500 });
  }
}

/** DELETE /api/admin/newsletter/campaigns/:id — removes a queued campaign and its recipient lists. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  try {
    const result = await deleteCampaign(id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(`[newsletter/campaigns/:id] delete failed for ${id}:`, err);
    return NextResponse.json({ error: "This email couldn't be deleted. Please try again." }, { status: 500 });
  }
}
