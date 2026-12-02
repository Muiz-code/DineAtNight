import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { renderBroadcastEmail } from "@/lib/broadcastEmail";

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://dineatnight.com").replace(/\/$/, "");

/**
 * POST /api/admin/newsletter/preview
 *   { subject, bodyHtml?, body?, linkUrl?, linkLabel?, audience }
 * → { html, text } — the email exactly as POST /api/admin/newsletter would
 * send it (same sanitizing and layout). Renders only; never sends. The
 * unsubscribe link points at the plain /unsubscribe page instead of a
 * personal one.
 */
export async function POST(req: NextRequest) {
  if (!(await getAdminEmail(req))) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : undefined);

  const { html, text } = renderBroadcastEmail({
    subject: str("subject")?.trim() || "(No subject yet)",
    bodyHtml: str("bodyHtml"),
    body: str("body"),
    linkUrl: str("linkUrl"),
    linkLabel: str("linkLabel"),
    unsubscribeUrl: `${APP_URL}/unsubscribe`,
    audience: body.audience === "vendors" ? "vendors" : "subscribers",
  });
  return NextResponse.json({ html, text });
}
