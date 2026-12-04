/**
 * Server only: the details for a vendor's staff-pass link email, shared by the
 * single Email button (/api/admin/staff-passes/:id/email) and bulk staff
 * passes (/api/admin/staff-passes/bulk).
 */
import { formatOrdinalDate, type StaffPassLinkData } from "./resend";
import { staffPassPath, type StaffPassPayer } from "./staffPassRules";

export const VALID_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The public site address the vendor's link starts with. */
export const siteUrlFor = (origin: string) => process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || origin;

export function staffPassLinkEmailData(
  d: {
    ownerName: string;
    brandName: string;
    email: string;
    eventTitle: string;
    eventDateMs: number | null;
    venue: string;
    priceNaira: number;
    limit: number;
    payer: StaffPassPayer;
    /** The private link's token; leave out for a preview before the link exists */
    token?: string;
  },
  site: string,
): StaffPassLinkData {
  const date = d.eventDateMs ? new Date(d.eventDateMs) : null;
  return {
    ownerName: d.ownerName,
    brandName: d.brandName,
    email: d.email,
    eventTitle: d.eventTitle,
    eventDateLabel: date ? formatOrdinalDate(date.toISOString()) : "",
    eventTimeLabel: date
      ? date.toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase()
      : "",
    venue: d.venue,
    priceNaira: d.priceNaira,
    passes: d.limit,
    payer: d.payer,
    link: site + staffPassPath(d.token ?? "their-own-private-link"),
  };
}
