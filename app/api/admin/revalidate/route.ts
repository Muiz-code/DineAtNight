import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getAdminEmail } from "@/lib/session";
import { PUBLIC_PAGES } from "@/lib/publicPages";

/**
 * POST /api/admin/revalidate { paths: string[] } — rebuild cached public
 * pages after an admin change (see lib/publicPages.ts). Admin-only, and only
 * the known public pages, so it can't be used to churn the ISR cache.
 */
export async function POST(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  let paths: unknown;
  try {
    ({ paths } = await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const wanted = Array.isArray(paths) ? paths.filter((p): p is string => PUBLIC_PAGES.includes(p as string)) : [];
  if (!wanted.length) return NextResponse.json({ error: "Nothing to refresh." }, { status: 400 });
  const unique = [...new Set(wanted)];
  unique.forEach((p) => revalidatePath(p));
  return NextResponse.json({ ok: true, revalidated: unique });
}
