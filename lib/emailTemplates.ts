/**
 * Saved email wording (server-only, Firebase Admin SDK).
 *
 * Firestore `email_templates/{key}` — one doc per editable email (keys in
 * SITE_EMAIL_KEYS, lib/siteEmailTemplates.ts), holding that email's fields as
 * plain strings plus updatedAt / updatedBy. The vendor approval emails keep
 * their original ids (`vendor_standard`, `vendor_mini_market`) and shape
 * ({ subject, preview, body }). No doc = the built-in wording. There are no
 * client rules for the collection (it falls under "deny everything else"), so
 * only the admin API reaches it.
 *
 * Sending reads through getSiteEmailFields(): cached for a minute per server
 * instance, and never throws — if the saved wording can't be read the email
 * goes out with the built-in wording and the error is logged.
 */

import { FieldValue, type Timestamp } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import {
  SITE_EMAIL_KEYS,
  defaultFields,
  siteEmailDef,
  type SiteEmailFields,
  type SiteEmailKey,
} from "./siteEmailTemplates";
import { VENDOR_PACKAGES, type VendorEmailTemplate, type VendorPackage } from "./vendorEmailTemplates";

const COLLECTION = "email_templates";
const ref = (key: SiteEmailKey) => adminDb().collection(COLLECTION).doc(key);

export type StoredSiteEmail = {
  key: SiteEmailKey;
  fields: SiteEmailFields;
  isDefault: boolean; // true = never edited (or reset)
  updatedAt: number | null;
  updatedBy: string | null;
};

/** The saved doc's wording: each field as saved, or the built-in wording where it's missing. */
function fieldsFrom(key: SiteEmailKey, data: Record<string, unknown>): SiteEmailFields {
  const defaults = defaultFields(key);
  const out: SiteEmailFields = {};
  for (const f of siteEmailDef(key).fields) {
    out[f.key] = typeof data[f.key] === "string" ? (data[f.key] as string) : defaults[f.key] ?? "";
  }
  return out;
}

/** The saved wording, read now. Throws if Firestore can't be read (the admin page shows that). */
export async function readSiteEmail(key: SiteEmailKey): Promise<StoredSiteEmail> {
  const d = (await ref(key).get()).data();
  if (!d) return { key, fields: defaultFields(key), isDefault: true, updatedAt: null, updatedBy: null };
  return {
    key,
    fields: fieldsFrom(key, d),
    isDefault: false,
    updatedAt: (d.updatedAt as Timestamp | undefined)?.toMillis?.() ?? null,
    updatedBy: typeof d.updatedBy === "string" ? d.updatedBy : null,
  };
}

export async function listSiteEmails(): Promise<StoredSiteEmail[]> {
  return Promise.all(SITE_EMAIL_KEYS.map(readSiteEmail));
}

// ── For sending ───────────────────────────────────────────────────────────────

const CACHE_MS = 60_000;
const cache = new Map<SiteEmailKey, { at: number; fields: SiteEmailFields }>();

/** Drops the cached wording, so the next send reads Firestore (after a save; before test sends). */
export function clearSiteEmailCache(key?: SiteEmailKey): void {
  if (key) cache.delete(key);
  else cache.clear();
}

/**
 * The wording to send with. Never throws: a read error falls back to the
 * built-in wording (logged), so a broken template can't stop a ticket going out.
 */
export async function getSiteEmailFields(key: SiteEmailKey): Promise<SiteEmailFields> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.fields;
  try {
    const { fields } = await readSiteEmail(key);
    cache.set(key, { at: Date.now(), fields });
    return fields;
  } catch (err) {
    console.error(`[emailTemplates] couldn't load the saved "${key}" email, sending the built-in wording:`, err);
    return defaultFields(key);
  }
}

// ── Saving ────────────────────────────────────────────────────────────────────

/** `fields` must come from parseSiteEmailFields (lib/siteEmailTemplates.ts). */
export async function saveSiteEmail(key: SiteEmailKey, fields: SiteEmailFields, by: string): Promise<void> {
  await ref(key).set({ ...fields, updatedAt: FieldValue.serverTimestamp(), updatedBy: by });
  clearSiteEmailCache(key);
}

/** Back to the built-in wording. */
export async function resetSiteEmail(key: SiteEmailKey): Promise<void> {
  await ref(key).delete();
  clearSiteEmailCache(key);
}

// ── Vendor approval emails (the vendor modal and /api/emails/vendor-status) ──

export type StoredVendorTemplate = VendorEmailTemplate & {
  package: VendorPackage;
  isDefault: boolean;
  updatedAt: number | null;
  updatedBy: string | null;
};

export const vendorEmailKey = (pkg: VendorPackage): SiteEmailKey => `vendor_${pkg}`;

export const MAX_TEMPLATE_LENGTH = { subject: 200, preview: 300, body: 20_000 };

const toVendorTemplate = (pkg: VendorPackage, s: StoredSiteEmail): StoredVendorTemplate => ({
  subject: s.fields.subject,
  preview: s.fields.preview ?? "",
  body: s.fields.body,
  package: pkg,
  isDefault: s.isDefault,
  updatedAt: s.updatedAt,
  updatedBy: s.updatedBy,
});

/**
 * The package's approval email for sending. A read error falls back to the
 * built-in wording (logged) rather than blocking the approval email.
 */
export async function getVendorTemplate(pkg: VendorPackage): Promise<StoredVendorTemplate> {
  const key = vendorEmailKey(pkg);
  try {
    return toVendorTemplate(pkg, await readSiteEmail(key));
  } catch (err) {
    console.error(`[emailTemplates] couldn't load the saved "${key}" email, using the built-in wording:`, err);
    return toVendorTemplate(pkg, { key, fields: defaultFields(key), isDefault: true, updatedAt: null, updatedBy: null });
  }
}

/** For the admin pages: throws if the saved wording can't be read. */
export async function listVendorTemplates(): Promise<StoredVendorTemplate[]> {
  return Promise.all(VENDOR_PACKAGES.map(async (pkg) => toVendorTemplate(pkg, await readSiteEmail(vendorEmailKey(pkg)))));
}

export async function saveVendorTemplate(pkg: VendorPackage, t: VendorEmailTemplate, by: string): Promise<void> {
  await saveSiteEmail(vendorEmailKey(pkg), { subject: t.subject, preview: t.preview, body: t.body }, by);
}

export async function resetVendorTemplate(pkg: VendorPackage): Promise<void> {
  await resetSiteEmail(vendorEmailKey(pkg));
}

/** Validates a vendor approval template from a request body; returns an error message or the clean template. */
export function parseTemplate(input: unknown): VendorEmailTemplate | string {
  const t = (input ?? {}) as Record<string, unknown>;
  const subject = typeof t.subject === "string" ? t.subject.trim() : "";
  const preview = typeof t.preview === "string" ? t.preview.trim() : "";
  const body = typeof t.body === "string" ? t.body.replace(/\r\n/g, "\n").trim() : "";
  if (!subject) return "Add a subject.";
  if (!body) return "Add the email text.";
  if (subject.length > MAX_TEMPLATE_LENGTH.subject) return "Subject is too long.";
  if (preview.length > MAX_TEMPLATE_LENGTH.preview) return "Preview line is too long.";
  if (body.length > MAX_TEMPLATE_LENGTH.body) return "Email text is too long.";
  return { subject, preview, body };
}

export const isVendorPackage = (v: unknown): v is VendorPackage => VENDOR_PACKAGES.includes(v as VendorPackage);
