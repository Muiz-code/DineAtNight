import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Vendor Staff Passes",
  // A vendor's private link — keep it out of search results
  robots: { index: false, follow: false },
};

export default function StaffPassLayout({ children }: { children: ReactNode }) {
  return children;
}
