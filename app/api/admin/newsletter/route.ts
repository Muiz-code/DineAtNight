import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { generateUnsubscribeUrl } from "@/lib/resend";
import { getAdminEmail } from "@/lib/session";
import { broadcastHeaders, prepareBroadcastBody, renderBroadcastEmail } from "@/lib/broadcastEmail";
import { isEmptyEmailHtml } from "@/lib/emailHtml";
import { MAX_RECIPIENTS_WITH_ATTACHMENTS, parseAttachments } from "@/lib/emailAttachments";
import { resolveAttachments, type ResendAttachment } from "@/lib/broadcastAttachments";

const FROM_EMAIL = process.env.RESEND_FROM_EMAIL ?? "hello@dineatnight.com";
const FROM = `Dine At Night <${FROM_EMAIL}>`;
const BATCH_SIZE = 50;
/** Space between Resend calls — its default rate limit is 2 requests a second */
const SEND_GAP_MS = 600;

// Sends with attachments go one email at a time (25 a request, see MAX_RECIPIENTS_WITH_ATTACHMENTS)
export const maxDuration = 60;

const pause = () => new Promise((r) => setTimeout(r, SEND_GAP_MS));

/**
 * POST /api/admin/newsletter
 *   { emails, subject, bodyHtml?, body?, linkUrl?, linkLabel?, audience, attachments?, test? }
 * Sends the email written on /admin/subscribers. `bodyHtml` is the rich text
 * (sanitized here); `body` is the plain text of older sends, used when there's
 * no bodyHtml. `attachments` are storage paths the browser already uploaded.
 * `test: true` sends one "[TEST]" copy to the one address given.
 *
 * → { ok, sent, failed, recipients (the addresses that were sent to),
 *     bodyHtml, text, attachments } — the page saves these to Sent history,
 *     so what's stored is the sanitized version that was actually sent.
 */
export async function POST(req: NextRequest) {
  if (!(await getAdminEmail(req))) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  // Created per request: the SDK throws on a missing key, which would crash the route
  if (!process.env.RESEND_API_KEY) {
    console.error("[newsletter] RESEND_API_KEY is not set");
    return NextResponse.json({ error: "Emails can't be sent right now. Please contact the site developer." }, { status: 500 });
  }
  const resend = new Resend(process.env.RESEND_API_KEY);

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    const { emails, subject, bodyHtml, body, linkUrl, linkLabel, audience } = payload;
    const isVendorSend = audience === "vendors";
    const isTest = payload.test === true;

    if (!Array.isArray(emails) || emails.length === 0)
      return NextResponse.json({ error: "No recipients" }, { status: 400 });

    const content = prepareBroadcastBody({
      bodyHtml: typeof bodyHtml === "string" ? bodyHtml : undefined,
      body: typeof body === "string" ? body : undefined,
    });
    if (typeof subject !== "string" || !subject.trim() || isEmptyEmailHtml(content.html))
      return NextResponse.json({ error: "Subject and body are required" }, { status: 400 });

    const validEmails: string[] = emails.filter((e: unknown): e is string => typeof e === "string" && e.includes("@"));
    if (validEmails.length === 0)
      return NextResponse.json({ error: "No valid email addresses" }, { status: 400 });
    if (isTest && validEmails.length !== 1)
      return NextResponse.json({ error: "Enter one email address for the test." }, { status: 400 });

    const parsed = parseAttachments(payload.attachments);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    // The page splits sends with attachments into requests this size; a bigger one would run out of time
    if (parsed.attachments.length > 0 && validEmails.length > MAX_RECIPIENTS_WITH_ATTACHMENTS) {
      console.error(`[newsletter] ${validEmails.length} recipients with attachments in one request (max ${MAX_RECIPIENTS_WITH_ATTACHMENTS})`);
      return NextResponse.json({ error: "Something went wrong sending this email. Please refresh the page and try again." }, { status: 400 });
    }

    let files: ResendAttachment[] = [];
    if (parsed.attachments.length > 0) {
      const resolved = await resolveAttachments(parsed.attachments);
      if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status });
      files = resolved.attachments;
    }

    const sub = isTest ? `[TEST] ${subject.trim()}` : subject.trim();
    const link = typeof linkUrl === "string" && linkUrl ? linkUrl : undefined;
    const label = typeof linkLabel === "string" && linkLabel ? linkLabel : undefined;

    // Pre-generate per-recipient unsubscribe URLs (async HMAC) — newsletter sends only
    const emailData = await Promise.all(
      validEmails.map(async (to) => {
        const unsubUrl = isVendorSend ? null : await generateUnsubscribeUrl(to);
        const { html, text } = renderBroadcastEmail({
          subject: sub,
          bodyHtml: content.html,
          linkUrl: link,
          linkLabel: label,
          unsubscribeUrl: unsubUrl,
        });
        return { to, html, text, headers: broadcastHeaders(unsubUrl) };
      })
    );

    const delivered: string[] = [];
    let failed = 0;
    if (files.length > 0) {
      // Resend's batch endpoint can't carry attachments, so these go one at a time
      for (const [i, { to, html, text, headers }] of emailData.entries()) {
        if (i > 0) await pause();
        try {
          const { error } = await resend.emails.send({
            from: FROM,
            to,
            subject: sub,
            html,
            text,
            attachments: files,
            ...(headers ? { headers } : {}),
          });
          if (error) {
            console.error(`[newsletter] send to recipient ${i} failed:`, error);
            failed++;
          } else {
            delivered.push(to);
          }
        } catch (err) {
          console.error(`[newsletter] send to recipient ${i} failed:`, err);
          failed++;
        }
      }
    } else {
      for (let i = 0; i < emailData.length; i += BATCH_SIZE) {
        if (i > 0) await pause();
        const batch = emailData.slice(i, i + BATCH_SIZE);
        const { error } = await resend.batch.send(
          batch.map(({ to, html, text, headers }) => ({
            from: FROM,
            to,
            subject: sub,
            html,
            text,
            ...(headers ? { headers } : {}),
          }))
        );
        if (error) {
          console.error(`[newsletter] batch starting at ${i} failed:`, error);
          failed += batch.length;
        } else {
          delivered.push(...batch.map((b) => b.to));
        }
      }
    }

    if (delivered.length === 0) {
      return NextResponse.json({ error: "Email provider rejected the send. Nothing was delivered." }, { status: 502 });
    }
    return NextResponse.json({
      ok: true,
      sent: delivered.length,
      failed,
      recipients: delivered,
      bodyHtml: content.html,
      text: content.text,
      attachments: parsed.attachments,
    });
  } catch (err) {
    console.error("[newsletter]", err);
    return NextResponse.json({ error: "Failed to send newsletter" }, { status: 500 });
  }
}
