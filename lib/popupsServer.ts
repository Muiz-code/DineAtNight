/**
 * Site pop-ups — Firestore (server-only, Admin SDK). Rules in lib/popups.ts.
 */

import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import {
  cleanPopupInput,
  isPopupLive,
  toPublicPopup,
  type Popup,
  type PopupPage,
  type PopupStats,
  type PopupStatus,
  type PublicPopup,
} from "./popups";

const popups = () => adminDb().collection("popups");
const stats = () => adminDb().collection("popup_stats");

export const isPopupId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);

function fail(message: string): never {
  throw new Error(message);
}

const emptyStats = (): PopupStats => ({ views: 0, closes: 0, clicks: {} });
function readStats(data: FirebaseFirestore.DocumentData | undefined): PopupStats {
  if (!data) return emptyStats();
  const clicks: Record<string, number> = {};
  for (const [k, v] of Object.entries((data.clicks ?? {}) as Record<string, unknown>)) clicks[k] = Number(v) || 0;
  return { views: Number(data.views) || 0, closes: Number(data.closes) || 0, clicks };
}

export type PopupWithStats = Popup & { id: string; stats: PopupStats };

/** Every pop-up with its counts, newest first. */
export async function listPopups(): Promise<PopupWithStats[]> {
  const [snap, statSnap] = await Promise.all([popups().get(), stats().get()]);
  const byId = new Map(statSnap.docs.map((d) => [d.id, readStats(d.data())]));
  return snap.docs
    .map((d) => ({ ...(d.data() as Popup), id: d.id, stats: byId.get(d.id) ?? emptyStats() }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function getPopup(id: string): Promise<(Popup & { id: string }) | null> {
  if (!isPopupId(id)) return null;
  const snap = await popups().doc(id).get();
  return snap.exists ? { ...(snap.data() as Popup), id: snap.id } : null;
}

/** New pop-ups start as drafts, so they can be previewed before going live. */
export async function createPopup(input: Record<string, unknown>, by: string): Promise<Popup & { id: string }> {
  const fields = cleanPopupInput(input);
  const now = Date.now();
  const popup: Popup = { ...fields, status: "draft", createdAt: now, createdBy: by, updatedAt: now };
  const ref = popups().doc();
  await ref.set(popup);
  return { ...popup, id: ref.id };
}

/** Saves the editable fields and/or the status. */
export async function updatePopup(id: string, input: Record<string, unknown>): Promise<void> {
  if (!isPopupId(id)) fail("That pop-up no longer exists.");
  const update: Partial<Popup> = {};
  if (input.fields !== undefined) Object.assign(update, cleanPopupInput((input.fields ?? {}) as Record<string, unknown>));
  if (input.status !== undefined) {
    if (!(["draft", "live", "paused"] as unknown[]).includes(input.status)) fail("Invalid request.");
    update.status = input.status as PopupStatus;
  }
  if (!Object.keys(update).length) fail("Nothing to change.");
  const ref = popups().doc(id);
  await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail("That pop-up no longer exists.");
    tx.update(ref, { ...update, updatedAt: Date.now() });
  });
}

export async function deletePopup(id: string): Promise<void> {
  if (!isPopupId(id)) fail("That pop-up no longer exists.");
  const batch = adminDb().batch();
  batch.delete(popups().doc(id));
  batch.delete(stats().doc(id));
  await batch.commit();
}

/** Pop-ups showing on `page` right now, newest first (the site shows one at a time, picked at random). */
export async function livePopupsFor(page: PopupPage, now = Date.now()): Promise<PublicPopup[]> {
  const snap = await popups().where("status", "==", "live").get();
  return snap.docs
    .map((d) => ({ ...(d.data() as Popup), id: d.id }))
    .filter((p) => p.pages.includes(page) && isPopupLive(p, now))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(toPublicPopup);
}

export type PopupEvent = { type: "view" } | { type: "close" } | { type: "click"; slide: number };

/** Counts a view, close or CTA click on a pop-up that's live. False when it isn't (nothing counted). */
export async function recordPopupEvent(id: string, ev: PopupEvent): Promise<boolean> {
  const popup = await getPopup(id);
  if (!popup || !isPopupLive(popup, Date.now())) return false;
  const inc = FieldValue.increment(1);
  const data =
    ev.type === "view"
      ? { views: inc, lastViewAt: Date.now() }
      : ev.type === "close"
        ? { closes: inc }
        : ev.slide >= 0 && ev.slide < popup.slides.length
          ? { clicks: { [String(ev.slide)]: inc }, lastClickAt: Date.now() }
          : null;
  if (!data) return false;
  await stats().doc(id).set(data, { merge: true });
  return true;
}
