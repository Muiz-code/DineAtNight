import { NextRequest, NextResponse } from "next/server";
import { adminNameFor, getAdminEmail } from "@/lib/session";
import { createScanner, getCheckinProgress, issueNewCode, listScanners, revokeScanner, setScannerOverride, deleteScanner } from "@/lib/scanners";

/**
 * GET /api/admin/scanners — every scanner account (and admins who have
 * scanned) with counts, plus check-in progress for the upcoming event.
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  const [scanners, progress] = await Promise.all([
    listScanners(),
    // Progress is a nice-to-have — never let it break the accounts list
    getCheckinProgress().catch((err) => {
      console.error("[admin/scanners] check-in progress failed:", err);
      return null;
    }),
  ]);
  return NextResponse.json({ scanners, progress });
}

/**
 * POST /api/admin/scanners
 *   { action: "create", name, canOverride? }  → { id, code, overrideTakenFrom }
 *   { action: "new-code", id }                → { code }   (signs the old session out)
 *   { action: "revoke", id }                  → { ok }     (also removes override)
 *   { action: "delete", id }                  → { ok, name, scanCount, admittedCount }
 *       Removes the agent; tickets they admitted keep their name (lib/scanners.ts).
 *   { action: "set-override", id, on }        → { takenFrom }  Only one gate agent
 *       holds override: giving it to this one takes it from the other.
 * Codes are returned only here, once — they're stored hashed.
 */
export async function POST(req: NextRequest) {
  const adminEmail = await getAdminEmail(req);
  if (!adminEmail) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  if (!process.env.SESSION_SECRET) {
    console.error("[admin/scanners] SESSION_SECRET is not set");
    return NextResponse.json({ error: "Scanner codes can't be created right now. Please contact the site developer." }, { status: 500 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const id = typeof body.id === "string" ? body.id : "";

  switch (body.action) {
    case "create": {
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
      if (name.length < 2) {
        return NextResponse.json({ error: "Enter the person's name." }, { status: 400 });
      }
      return NextResponse.json(await createScanner(name, adminNameFor(adminEmail) ?? adminEmail, body.canOverride === true));
    }
    case "new-code": {
      const result = await issueNewCode(id);
      if (!result) return NextResponse.json({ error: "Scanner not found." }, { status: 404 });
      return NextResponse.json(result);
    }
    case "revoke": {
      if (!(await revokeScanner(id))) {
        return NextResponse.json({ error: "Scanner not found." }, { status: 404 });
      }
      return NextResponse.json({ ok: true });
    }
    case "delete": {
      const removed = await deleteScanner(id);
      if (!removed) return NextResponse.json({ error: "Scanner not found." }, { status: 404 });
      return NextResponse.json({ ok: true, ...removed });
    }
    case "set-override": {
      const result = await setScannerOverride(id, body.on === true);
      if (!result) return NextResponse.json({ error: "Scanner not found." }, { status: 404 });
      if (result === "revoked") {
        return NextResponse.json({ error: "This person's access was removed. Give them a new code first." }, { status: 400 });
      }
      return NextResponse.json(result);
    }
    default:
      return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }
}
