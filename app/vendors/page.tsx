import VendorsClient from "./VendorsClient";
import { getPublicVendors } from "@/lib/publicData";
import type { PublicVendor } from "@/lib/firestore";

// ISR: render on the server and cache the HTML for a day. Admin changes rebuild
// it straight away (lib/publicPages.ts). A shorter revalidate re-saved the page
// every busy minute and burnt Vercel ISR writes.
export const revalidate = 86400;

export default async function VendorsPage() {
  let vendors: PublicVendor[] | null = null;
  try {
    vendors = await getPublicVendors();
  } catch (err) {
    // e.g. FIREBASE_SERVICE_ACCOUNT missing at build time — the client fetches instead
    console.error("[/vendors] server render failed, falling back to client fetch:", err);
  }
  return <VendorsClient initialVendors={vendors} />;
}
