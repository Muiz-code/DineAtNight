import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { prepareBroadcastBody } from "@/lib/broadcastEmail";
import { isEmptyEmailHtml } from "@/lib/emailHtml";
import { parseAttachments } from "@/lib/emailAttachments";
import { resolveAttachments } from "@/lib/broadcastAttachments";
import { copyListProblem, parseCopyList } from "@/lib/emailCopies";
import { providerConfigured, quotaStatus, type QuotaStatus } from "@/lib/emailQuota";
import { createCampaign, familyRecipients, isAudience, runCampaign } from "@/lib/newsletterSender";
import { isFollowUpChoice, unpaidFor, type CheckoutPerson, type FollowUpChoice } from "@/lib/unpaidCheckouts";
import { continueQueueSoon } from "@/lib/newsletterContinue";
import { MAX_CAMPAIGN_RECIPIENTS, RUN_BUDGET_MS, composeSummary } from "@/lib/newsletterQueue";

// Today's portion sends in this request (Vercel Hobby: 300 s at most)
export const maxDuration = 300;

/** How a template send shows on the Sent tab */
const TEMPLATE_SUBJECT: Record<FollowUpChoice, string> = {
  auto: "Didn't finish paying: reminder or payment-failed email",
  ticket_checkout_reminder: "Didn't finish paying: unfinished checkout reminder",
  ticket_payment_failed: "Didn't finish paying: payment didn't go through",
};
const TEMPLATE_NOTE: Record<FollowUpChoice, string> = {
  auto:
    "Each person got their own email with their name and order: \"Payment didn't go through\" if Paystack declined their payment, otherwise the unfinished checkout reminder. The wording is on Email Templates.",
  ticket_checkout_reminder:
    "Each person got the unfinished checkout reminder with their name and order. The wording is on Email Templates.",
  ticket_payment_failed:
    "Each person got the \"Payment didn't go through\" email with their name and order. The wording is on Email Templates.",
};

const NO_PROVIDER = "Emails can't be sent right now. Please contact the site developer.";

/** Today's allowance; null when it can't be read (the counter just shows less) */
async function safeQuota(): Promise<QuotaStatus | null> {
  try {
    return await quotaStatus();
  } catch (err) {
    console.error("[newsletter/campaigns] couldn't read today's email allowance:", err);
    return null;
  }
}

/**
 * GET /api/admin/newsletter/campaigns
 * → { ok, quota } — what newsletters can still send today, per provider, for
 *   the Sent tab counter ("Send more now", "about N days left").
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const quota = await safeQuota();
  if (!quota) return NextResponse.json({ error: "Couldn't load today's email allowance. Please refresh." }, { status: 500 });
  return NextResponse.json({ ok: true, quota }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/admin/newsletter/campaigns
 *   { emails, copies?, subject, bodyHtml?, body?, linkUrl?, linkLabel?, audience, attachments?, resendOf? }
 *   audience "checkouts" (Didn't Finish Paying): { references, template? } instead of
 *   emails. The server works out who still hasn't paid; with `template` each
 *   person gets the follow-up email in its saved wording (no subject or body needed).
 *   audience "typed": the emails an admin typed or pasted in.
 * Queues the email written on /admin/subscribers (lib/newsletterSender.ts)
 * and sends today's portion straight away: "Send a copy to" addresses first,
 * then the list, through Mailjet then Resend within today's caps. The rest
 * goes with the daily cron run (/api/cron/newsletters).
 *
 * → { ok, id, sentNow, copiesSentNow, status, progress, message }
 *   e.g. message "Sent 260 now · 280 scheduled for tomorrow."
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  const admin = await getAdminEmail(req);
  if (!admin) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const { emails, copies, subject, bodyHtml, body, linkUrl, linkLabel } = payload;
  const audience = isAudience(payload.audience) ? payload.audience : "subscribers";
  const resendOf =
    (audience === "subscribers" || audience === "vendors") && typeof payload.resendOf === "string" && /^[A-Za-z0-9]{1,40}$/.test(payload.resendOf)
      ? payload.resendOf
      : undefined;
  const template: FollowUpChoice | undefined = audience === "checkouts" && isFollowUpChoice(payload.template) ? payload.template : undefined;

  let people: CheckoutPerson[] | undefined;
  let validEmails: string[];
  if (audience === "checkouts") {
    const refs = Array.isArray(payload.references) ? payload.references.filter((r): r is string => typeof r === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(r)) : [];
    if (refs.length === 0) return NextResponse.json({ error: "Pick at least one person to email." }, { status: 400 });
    try {
      const rows = await unpaidFor(refs);
      people = rows.map(({ refs, name, eventId, eventTitle, eventDateLabel, venue, ticketType, quantity, failed }) => ({
        refs, name, eventId, eventTitle, quantity, failed,
        ...(eventDateLabel ? { eventDateLabel } : {}), ...(venue ? { venue } : {}), ...(ticketType ? { ticketType } : {}),
      }));
      validEmails = rows.map((r) => r.email);
    } catch (err) {
      console.error("[newsletter/campaigns] couldn't load who didn't finish paying:", err);
      return NextResponse.json({ error: "Couldn't check who still hasn't paid, so nothing was sent. Please try again." }, { status: 500 });
    }
    if (validEmails.length === 0) return NextResponse.json({ error: "Everyone you picked has paid since, or tickets aren't on sale any more." }, { status: 400 });
  } else {
    if (!Array.isArray(emails) || emails.length === 0) return NextResponse.json({ error: "No recipients" }, { status: 400 });
    const valid = audience === "typed" ? /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/ : /@/;
    validEmails = emails.filter((e: unknown): e is string => typeof e === "string" && valid.test(e.trim())).map((e) => e.trim());
    if (validEmails.length === 0) return NextResponse.json({ error: "No valid email addresses" }, { status: 400 });
  }

  // "Resend to new": never again to anyone the original or an earlier resend was for
  if (resendOf) {
    try {
      const already = await familyRecipients(resendOf);
      validEmails = validEmails.filter((e) => !already.has(e.trim().toLowerCase()));
    } catch (err) {
      console.error("[newsletter/campaigns] couldn't load who the original was sent to:", err);
      return NextResponse.json({ error: "Couldn't check who already got this email, so nothing was sent. Please try again." }, { status: 500 });
    }
    if (validEmails.length === 0) return NextResponse.json({ error: "No new recipients since this newsletter was sent." }, { status: 400 });
  }
  if (validEmails.length > MAX_CAMPAIGN_RECIPIENTS) {
    return NextResponse.json(
      { error: `One email can go to up to ${MAX_CAMPAIGN_RECIPIENTS.toLocaleString("en-NG")} people. Please contact the site developer.` },
      { status: 400 },
    );
  }

  // A template send keeps a note in place of the body, for the Sent tab
  const content = template
    ? prepareBroadcastBody({ body: TEMPLATE_NOTE[template] })
    : prepareBroadcastBody({
        bodyHtml: typeof bodyHtml === "string" ? bodyHtml : undefined,
        body: typeof body === "string" ? body : undefined,
      });
  const subjectLine = template ? TEMPLATE_SUBJECT[template] : typeof subject === "string" ? subject.trim() : "";
  if (!subjectLine || isEmptyEmailHtml(content.html)) {
    return NextResponse.json({ error: "Subject and body are required" }, { status: 400 });
  }

  // "Send a copy to" (lib/emailCopies.ts): checked again here, whatever the page did
  const copyList = parseCopyList(
    !template && Array.isArray(copies) ? copies.filter((c): c is string => typeof c === "string").join(",") : "",
    validEmails,
  );
  const copyProblem = copyListProblem(copyList);
  if (copyProblem) return NextResponse.json({ error: copyProblem }, { status: 400 });

  const parsed = parseAttachments(template ? [] : payload.attachments);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  if (parsed.attachments.length > 0) {
    const resolved = await resolveAttachments(parsed.attachments);
    if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }

  if (!providerConfigured("mailjet") && !providerConfigured("resend")) {
    console.error("[newsletter/campaigns] no email provider is configured (RESEND_API_KEY, or MAILJET_API_KEY + MAILJET_SECRET_KEY)");
    return NextResponse.json({ error: NO_PROVIDER }, { status: 500 });
  }

  const link = !template && typeof linkUrl === "string" && linkUrl ? linkUrl : undefined;
  let id: string;
  try {
    ({ id } = await createCampaign({
      subject: subjectLine,
      bodyHtml: content.html,
      text: content.text,
      linkUrl: link,
      linkLabel: link && typeof linkLabel === "string" ? linkLabel : undefined,
      audience,
      attachments: parsed.attachments,
      emails: validEmails,
      copies: copyList.emails,
      createdBy: admin,
      resendOf,
      ...(people ? { people } : {}),
      ...(template ? { template } : {}),
    }));
  } catch (err) {
    console.error("[newsletter/campaigns] couldn't save the campaign:", err);
    return NextResponse.json({ error: "The email couldn't be queued, so nothing was sent. Please try again." }, { status: 500 });
  }

  const outcome = await runCampaign(id, { deadline: started + RUN_BUDGET_MS });
  if (outcome.reason === "time") continueQueueSoon(req.nextUrl.origin);

  const quota = await safeQuota();
  const progress = outcome.progress;
  const remaining = progress ? progress.pending + progress.copiesPending : validEmails.length;
  const status = outcome.status ?? "scheduled";
  return NextResponse.json({
    ok: true,
    id,
    sentNow: outcome.sentNow,
    copiesSentNow: outcome.copiesSentNow,
    status,
    progress: progress ?? null,
    message: composeSummary({
      sentNow: outcome.sentNow,
      copiesSentNow: outcome.copiesSentNow,
      remaining,
      status,
      perDay: quota?.perDay ?? 0,
      skipped: progress?.skipped,
      failed: progress?.failed,
    }) + (outcome.note ? ` ${outcome.note}` : ""),
  });
}
