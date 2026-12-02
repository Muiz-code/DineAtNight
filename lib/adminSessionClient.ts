/**
 * Browser side of the admin session (see lib/session.ts and /api/admin/session).
 *
 * Two separate sign-ins exist: Firebase Auth (kept by the browser for weeks)
 * and the 24h httpOnly `dan_admin` cookie that proxy.ts and the admin API
 * routes check. When only the cookie expired, admins looked signed in (open
 * pages kept working through Firebase) but opening a page they hadn't visited
 * (e.g. Coupons) bounced them to the login form. These helpers renew the
 * cookie from the Firebase sign-in, so that never happens while Firebase still
 * has them signed in.
 */
import type { User } from "firebase/auth";

export type RenewResult = { ok: true; refreshToken: boolean } | { ok: false; error?: string; status: number };

/** Exchange the Firebase ID token for a fresh admin cookie (also re-checks ADMIN_EMAILS). */
export async function renewAdminSession(user: User): Promise<RenewResult> {
  try {
    const res = await fetch("/api/admin/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: await user.getIdToken() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error, status: res.status };
    if (data.refreshToken) {
      // Claims or name just changed: refresh the token so Firestore rules see them
      await user.getIdToken(true);
      await user.reload();
    }
    lastRenewed = Date.now();
    return { ok: true, refreshToken: !!data.refreshToken };
  } catch (err) {
    console.error("[admin session] renew failed:", err);
    return { ok: false, status: 0 };
  }
}

let lastRenewed = 0;

/** When the cookie was last renewed in this tab (ms), 0 if never. */
export function lastSessionRenewal(): number {
  return lastRenewed;
}

/**
 * fetch() for admin API routes: if the cookie has expired (401), renew it from
 * the Firebase sign-in and try once more.
 */
export async function adminFetch(input: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status !== 401) return res;
  const { getAuthClient } = await import("@/lib/firebase");
  const user = getAuthClient()?.currentUser;
  if (!user || !(await renewAdminSession(user)).ok) return res;
  return fetch(input, init);
}

/**
 * Where to go after signing in: the admin page that was asked for, if it is a
 * safe in-site admin path, else the dashboard.
 */
export function safeAdminNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/admin") || next.startsWith("//") || next.includes("\\")) return "/admin";
  if (next === "/admin/login" || next.startsWith("/admin/login?") || next.startsWith("/admin/login/")) return "/admin";
  return next;
}
