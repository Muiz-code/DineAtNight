import GalleryClient from "./GalleryClient";
import { getPublicGallery, type SerializedGalleryItem } from "@/lib/publicData";
import { newSeed } from "@/lib/random";

// ISR: render on the server and cache the HTML for a day. Admin changes rebuild
// it straight away (lib/publicPages.ts). A shorter revalidate re-saved the page
// every busy minute and burnt Vercel ISR writes.
export const revalidate = 86400;

export default async function GalleryPage() {
  let items: SerializedGalleryItem[] | null = null;
  try {
    items = await getPublicGallery();
  } catch (err) {
    console.error("[/gallery] server render failed, falling back to client load:", err);
  }
  return <GalleryClient initialItems={items} seed={newSeed()} />;
}
