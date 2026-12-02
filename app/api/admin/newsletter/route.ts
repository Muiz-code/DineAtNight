import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { generateUnsubscribeUrl } from "@/lib/resend";
import { getAdminEmail } from "@/lib/session";
import { broadcastHeaders, prepareBroadcastBody, renderBroadcastEmail } from "@/lib/broadcastEmail";
import { isEmptyEmailHtml } from "@/lib/emailHtml";
import { MAX_RECIPIENTS_WITH_ATTACHMENTS, parseAttachments } from "@/lib/emailAttachments";
import { resolveAttachments, type ResendAttachment } from "@/lib/broadcastAttachments";
import { MAX_COPY_RECIPIENTS } from "@/lib/emailCopies";
import { recordEmailSent, releaseNewsletterQuota, reserveNewsletterQuota, type QuotaReservation } from "@/lib/emailQuota";
import { isMailjetConfigured, sendMailjet, type MailjetAttachment } from "@/lib/mailjet";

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
 *   { emails, subject, bodyHtml?, body?, linkUrl?, linkLabel?, audience, attachments?, test?, copy? }
 * Sends straight away through Resend, in the browser's request. The Email
 * List page now uses it only for "Send test"; real sends are queued through
 * /api/admin/newsletter/campaigns (lib/newsletterSender.ts). List and copy
 * sends here still take from today's newsletter allowance on Resend
 * (lib/emailQuota.ts) and are refused when it's used up; tests just count.
 *
 * Sends the email written on /admin/subscribers. `bodyHtml` is the rich text
 * (sanitized here); `body` is the plain text of older sends, used when there's
 * no bodyHtml. `attachments` are storage paths the browser already uploaded.
 * `test: true` sends one "[TEST]" copy to the one address given.
 * `copy: true` sends the "Send a copy to" addresses one copy each (up to
 * MAX_COPY_RECIPIENTS). Every email, copies and vendor sends included, carries
 * the recipient's own unsubscribe link and the List-Unsubscribe headers.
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
    // "Send a copy to" (lib/emailCopies.ts): one copy each, up to MAX_COPY_RECIPIENTS
    const isCopy = payload.copy === true;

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
    if (isCopy && validEmails.length > MAX_COPY_RECIPIENTS)
      return NextResponse.json({ error: `You can send copies to up to ${MAX_COPY_RECIPIENTS} people at a time.` }, { status: 400 });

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

    // Today's newsletter allowance on Resend: all of it, or nothing is sent
    let reservation: QuotaReservation | null = null;
    if (!isTest) {
      try {
        reservation = await reserveNewsletterQuota("resend", validEmails.length);
      } catch (err) {
        console.error("[newsletter] couldn't check today's email allowance:", err);
        return NextResponse.json({ error: "Emails can't be sent right now. Please try again in a few minutes." }, { status: 500 });
      }
      if (reservation.granted < validEmails.length) {
        await releaseNewsletterQuota(reservation, reservation.granted);
        return NextResponse.json(
          { error: "Today's email allowance is used up. Send it from the Email List page, where the rest is queued for tomorrow." },
          { status: 429 },
        );
      }
    }

    // Pre-generate per-recipient unsubscribe URLs (async HMAC) — every send, vendors and copies too
    const emailData = await Promise.all(
      validEmails.map(async (to) => {
        const unsubUrl = await generateUnsubscribeUrl(to);
        const { html, text } = renderBroadcastEmail({
          subject: sub,
          bodyHtml: content.html,
          linkUrl: link,
          linkLabel: label,
          unsubscribeUrl: unsubUrl,
          audience: isVendorSend ? "vendors" : "subscribers",
        });
        return { to, html, text, headers: broadcastHeaders(unsubUrl) };
      })
    );

    // "Send test" goes the way a real campaign does: Mailjet first, then Resend,
    // and says which one sent it
    if (isTest && isMailjetConfigured()) {
      try {
        const mjFiles: MailjetAttachment[] = [];
        for (const f of files) {
          const r = await fetch(f.path);
          if (!r.ok) throw new Error(`attachment download ${r.status}`);
          mjFiles.push({
            ContentType: r.headers.get("content-type") || "application/octet-stream",
            Filename: f.filename,
            Base64Content: Buffer.from(await r.arrayBuffer()).toString("base64"),
          });
        }
        const [{ to, html, text, headers }] = emailData;
        const { results } = await sendMailjet([{ to, subject: sub, html, text, ...(headers ? { headers } : {}), customId: "test" }], mjFiles);
        if (results[0]?.status === "sent") {
          await recordEmailSent("mailjet", 1);
          return NextResponse.json({
            ok: true,
            sent: 1,
            failed: 0,
            recipients: [to],
            provider: "mailjet",
            bodyHtml: content.html,
            text: content.text,
            attachments: parsed.attachments,
          });
        }
        console.error("[newsletter] test via Mailjet didn't go, trying Resend:", results[0]);
      } catch (err) {
        console.error("[newsletter] test via Mailjet failed, trying Resend:", err);
      }
    }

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

    if (reservation) await releaseNewsletterQuota(reservation, validEmails.length - delivered.length);
    else await recordEmailSent("resend", delivered.length);

    if (delivered.length === 0) {
      return NextResponse.json({ error: "Email provider rejected the send. Nothing was delivered." }, { status: 502 });
    }
    return NextResponse.json({
      ok: true,
      sent: delivered.length,
      failed,
      recipients: delivered,
      provider: "resend",
      bodyHtml: content.html,
      text: content.text,
      attachments: parsed.attachments,
    });
  } catch (err) {
    console.error("[newsletter]", err);
    return NextResponse.json({ error: "Failed to send newsletter" }, { status: 500 });
  }
}
