import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { getSiteEmailFields } from "@/lib/emailTemplates";
import { previewCheckoutFollowUp, renderCheckoutFollowUpForSend } from "@/lib/resend";
import { generateUnsubscribeUrl } from "@/lib/resend";
import { recordEmailSent } from "@/lib/emailQuota";
import { isMailjetConfigured, sendMailjet } from "@/lib/mailjet";
import { Resend } from "resend";
import { followUpKeyFor, isFollowUpChoice, unpaidFor } from "@/lib/unpaidCheckouts";

export const maxDuration = 60;

const FROM = `Dine At Night <${process.env.RESEND_FROM_EMAIL ?? "hello@dineatnight.com"}>`;

/**
 * POST /api/admin/newsletter/checkouts/preview
 *   { reference, template, testTo? }
 * The follow-up email ("Use a template") exactly as the person behind
 * `reference` would get it → { ok, to, key, subject, html }. With testTo, also
 * sends one copy marked [TEST] there (Mailjet first, like the real send).
 */
export async function POST(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const reference = typeof body?.reference === "string" ? body.reference : "";
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(reference) || !isFollowUpChoice(body?.template)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const testTo = typeof body?.testTo === "string" ? body.testTo.trim() : "";
  if (testTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testTo)) return NextResponse.json({ error: "Enter the email address to send the test to." }, { status: 400 });

  try {
    const [person] = await unpaidFor([reference]);
    if (!person) return NextResponse.json({ error: "This person has paid since, or tickets aren't on sale any more." }, { status: 400 });
    const key = followUpKeyFor(body.template, person);
    const fields = await getSiteEmailFields(key);
    const { subject, html } = previewCheckoutFollowUp(key, person, fields);
    if (!testTo) return NextResponse.json({ ok: true, to: person.email, key, subject, html });

    const unsub = await generateUnsubscribeUrl(testTo);
    const r = renderCheckoutFollowUpForSend(key, person, fields, unsub);
    const email = { to: testTo, subject: `[TEST] ${r.subject}`, html: r.html, text: r.text, ...(r.headers ? { headers: r.headers } : {}) };
    if (isMailjetConfigured()) {
      const { results } = await sendMailjet([{ ...email, customId: "test" }], []);
      if (results[0]?.status === "sent") {
        await recordEmailSent("mailjet", 1);
        return NextResponse.json({ ok: true, to: person.email, key, subject, html, sentTest: testTo });
      }
      console.error("[checkouts/preview] test via Mailjet didn't go, trying Resend:", results[0]);
    }
    if (!process.env.RESEND_API_KEY) return NextResponse.json({ error: "Emails can't be sent right now. Please contact the site developer." }, { status: 500 });
    const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({ from: FROM, ...email });
    if (error) {
      console.error("[checkouts/preview] test via Resend failed:", error);
      return NextResponse.json({ error: "The test couldn't be sent. Please try again." }, { status: 500 });
    }
    await recordEmailSent("resend", 1);
    return NextResponse.json({ ok: true, to: person.email, key, subject, html, sentTest: testTo });
  } catch (err) {
    console.error("[checkouts/preview] failed:", err);
    return NextResponse.json({ error: "The preview couldn't be loaded. Please try again." }, { status: 500 });
  }
}
