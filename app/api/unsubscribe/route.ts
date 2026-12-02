import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { verifyHmacHex } from "@/lib/session";

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://dineatnight.com").replace(/\/$/, "");

/**
 * Unsubscribes the address if the HMAC token matches. Returns the outcome status.
 *
 * Deleting the `subscribers` doc only covers newsletter sign-ups: ticket buyers are
 * on the email list without one, so the address is also added to
 * `suppressed_emails` — the list the Email List page and the campaign queue
 * (lib/newsletterSender.ts) leave out, including campaigns already sending.
 */
async function unsubscribe(email: string, token: string): Promise<"success" | "invalid" | "error"> {
  if (!email || !token) return "invalid";
  const normalized = email.toLowerCase().trim();
  if (!(await verifyHmacHex(normalized, token))) return "invalid";
  try {
    const db = adminDb();
    const batch = db.batch();
    batch.delete(db.collection("subscribers").doc(normalized));
    batch.set(
      db.collection("suppressed_emails").doc(normalized),
      { suppressedAt: FieldValue.serverTimestamp(), reason: "unsubscribed" },
      { merge: true },
    );
    await batch.commit();
    return "success";
  } catch (err) {
    console.error("[unsubscribe]", err);
    return "error";
  }
}

/** Link clicked from an email — unsubscribes and shows the result page. */
export async function GET(req: NextRequest) {
  const status = await unsubscribe(
    req.nextUrl.searchParams.get("email") ?? "",
    req.nextUrl.searchParams.get("token") ?? "",
  );
  return NextResponse.redirect(`${APP_URL}/unsubscribe?status=${status}`);
}

/** RFC 8058 one-click unsubscribe (Gmail/Yahoo "Unsubscribe" button). */
export async function POST(req: NextRequest) {
  const status = await unsubscribe(
    req.nextUrl.searchParams.get("email") ?? "",
    req.nextUrl.searchParams.get("token") ?? "",
  );
  return NextResponse.json({ status }, { status: status === "success" ? 200 : status === "invalid" ? 400 : 500 });
}
