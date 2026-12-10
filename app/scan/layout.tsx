import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Scan Tickets",
  // Gate tool for staff — keep it out of search results
  robots: { index: false, follow: false },
  // Can be added to the Home Screen as its own app: on iPhone that's needed for
  // report alerts while the phone is locked (lib/agentPush.ts)
  manifest: "/scan.webmanifest",
  appleWebApp: { capable: true, title: "DAN Scanner", statusBarStyle: "black" },
  icons: { apple: "/scan-icon-180.png" },
};

export default function ScanLayout({ children }: { children: ReactNode }) {
  return children;
}
