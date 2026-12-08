import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";

const MAX_BYTES = 8 * 1024 * 1024;

/**
 * GET /api/admin/logo-source?url=<sponsor logo download URL> → the image bytes.
 * The logo editor (app/admin/_components/LogoEditor.tsx) needs to read a
 * stored logo's pixels, which the browser can't do straight from Firebase
 * Storage (no CORS headers). Admin-only, and only for files in this
 * project's sponsors/ folder, so it can't be used to fetch anything else.
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const bucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  const raw = req.nextUrl.searchParams.get("url") ?? "";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return NextResponse.json({ error: "That logo can't be opened." }, { status: 400 });
  }
  const prefix = `/v0/b/${bucket}/o/sponsors%2F`;
  if (!bucket || url.protocol !== "https:" || url.hostname !== "firebasestorage.googleapis.com" || !url.pathname.startsWith(prefix)) {
    return NextResponse.json({ error: "That logo can't be opened." }, { status: 400 });
  }
  try {
    const res = await fetch(url, { cache: "no-store" });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) throw new Error(`HTTP ${res.status} ${type}`);
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > MAX_BYTES) throw new Error("too large");
    return new NextResponse(bytes, { headers: { "Content-Type": type, "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[logo-source]", err);
    return NextResponse.json({ error: "The logo couldn't be loaded. Please try again." }, { status: 502 });
  }
}
