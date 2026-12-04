"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { logAdminAction } from "@/lib/adminLog";
import ImageUpload from "@/app/_components/ImageUpload";
import VendorEmailModal, {
  type VendorEmailChoice,
  type VendorEmailResult,
} from "@/app/admin/_components/VendorEmailModal";
import VendorExportModal from "@/app/admin/_components/VendorExportModal";
import VendorEventFixModal from "@/app/admin/_components/VendorEventFixModal";
import StaffPassModal from "@/app/admin/_components/StaffPassModal";
import { eventFixGroups, eventVendorSummary, isReturningVendor, returningVendorIds } from "@/lib/vendorEvents";
import { NO_EVENT, eventKey, vendorEventGroups, vendorEventKeys } from "@/lib/vendorExport";
import { PACKAGE_LABELS, type VendorPackage } from "@/lib/vendorEmailTemplates";
import MultiImageUpload from "@/app/_components/MultiImageUpload";
import { MENU_MAX_SIDE } from "@/lib/shrinkImage";
import { toast } from "@/app/admin/_components/toastStore";
import {
  getAllVendors,
  getAllEvents,
  updateVendorStatus,
  setVendorsPublished,
  createVendorDirect,
  updateVendor,
  deleteVendor,
  getVendorCategories,
  type DanVendor,
  type DanEvent,
  type VendorMenuCategory,
} from "@/lib/firestore";
import {
  IdCardLanyard,
  Plus,
  Check,
  X,
  RotateCcw,
  Trash2,
  Store,
  ChevronRight,
  ChevronDown,
  Pin,
  PinOff,
  Mail,
  Phone,
  Instagram,
  Tag,
  FileText,
  Calendar,
  BookOpen,
  Pencil,
  Eye,
  EyeOff,
  Download,
} from "lucide-react";

const inputCls =
  "w-full px-4 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";

const FOOD_CATEGORIES = ["Food", "Drinks", "Dessert"];

const EMPTY_FORM = {
  brandName: "",
  ownerName: "",
  email: "",
  phone: "",
  instagram: "",
  categories: [] as string[],
  events: [] as string[],
  description: "",
  products: "",
  logoUrl: "",
  imageUrl: "",
  imageUrls: [] as string[],
  menu: [] as VendorMenuCategory[],
  menuImages: [] as string[],
  productImages: [] as string[],
  status: "approved" as DanVendor["status"],
};

type FormState = typeof EMPTY_FORM;
type TabKey = "pending" | "approved" | "declined" | "reapplying";
type RegFilter = "all" | "new" | "old";
type VisibilityFilter = "all" | "live" | "hidden";

const TAB_CONFIG: { key: TabKey; label: string; accent: string }[] = [
  { key: "pending", label: "Pending", accent: "#FFFF00" },
  { key: "approved", label: "Approved", accent: "#00FF41" },
  { key: "declined", label: "Declined", accent: "#FF3333" },
  { key: "reapplying", label: "Re-applying", accent: "#FF8C00" },
];

const StatusBadge = ({ status }: { status: DanVendor["status"] }) => {
  const styles = {
    pending: {
      color: "#FFFF00",
      bg: "rgba(255,255,0,0.1)",
      border: "rgba(255,255,0,0.3)",
    },
    approved: {
      color: "#00FF41",
      bg: "rgba(0,255,65,0.1)",
      border: "rgba(0,255,65,0.3)",
    },
    declined: {
      color: "#FF3333",
      bg: "rgba(255,51,51,0.1)",
      border: "rgba(255,51,51,0.3)",
    },
  }[status];
  return (
    <span
      className="text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full border"
      style={{
        color: styles.color,
        background: styles.bg,
        borderColor: styles.border,
      }}
    >
      {status}
    </span>
  );
};

// Auto-advancing image carousel for the detail drawer
function DrawerImageCarousel({
  images,
  alt,
}: {
  images: string[];
  alt: string;
}) {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (images.length <= 1) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % images.length), 3500);
    return () => clearInterval(t);
  }, [images.length]);

  return (
    <div className="relative w-full h-52 overflow-hidden flex-shrink-0">
      {images.map((src, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src + i}
          src={src}
          alt={`${alt} ${i + 1}`}
          className="absolute inset-0 w-full h-full object-cover transition-opacity duration-700"
          style={{ opacity: i === idx ? 1 : 0 }}
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = "none";
          }}
        />
      ))}
      {/* Dot indicators + photo count */}
      {images.length > 1 && (
        <div className="absolute bottom-2 left-0 right-0 flex flex-col items-center gap-1.5 z-10">
          <div className="flex gap-1.5">
            {images.map((_, i) => (
              <button
                key={i}
                onClick={() => setIdx(i)}
                className="rounded-full transition-all duration-300"
                style={{
                  width: i === idx ? "14px" : "5px",
                  height: "5px",
                  background: i === idx ? "#FFFF00" : "rgba(255,255,255,0.35)",
                }}
              />
            ))}
          </div>
          <span className="text-[9px] text-gray-500 uppercase tracking-widest">
            {idx + 1} / {images.length} photos
          </span>
        </div>
      )}
    </div>
  );
}

export default function AdminVendorsPage() {
  const [vendors, setVendors] = useState<DanVendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>("pending");

  // Detail drawer
  const [detailVendor, setDetailVendor] = useState<DanVendor | null>(null);
  const [showPreviousDetails, setShowPreviousDetails] = useState(false);

  // Add / Edit vendor form modal
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<DanVendor | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  // Decline reason modal
  const [declineTarget, setDeclineTarget] = useState<DanVendor | null>(null);
  const [declineReason, setDeclineReason] = useState("");
  const [declining, setDeclining] = useState(false);

  // Revoke reason modal
  const [revokeTarget, setRevokeTarget] = useState<DanVendor | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  // Delete confirm modal
  const [deleteTarget, setDeleteTarget] = useState<DanVendor | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Filters
  const [regFilter, setRegFilter] = useState<RegFilter>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [packageFilter, setPackageFilter] = useState<"all" | VendorPackage>("all");
  const [visibilityFilter, setVisibilityFilter] =
    useState<VisibilityFilter>("all");
  // Event the vendor applied for: "all", an event key (see eventKey) or NO_EVENT
  const [eventFilter, setEventFilter] = useState("all");
  // Within an event: first-time vendors or returning ones
  const [returningFilter, setReturningFilter] = useState<"all" | "new" | "returning">("all");

  // Bulk publish selection (approved tab)
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [publishing, setPublishing] = useState(false);

  // Export window (download vendor contacts as Excel)
  const [exportOpen, setExportOpen] = useState(false);
  // "Fix event names" window (match typed event names to the real events)
  const [fixEventsOpen, setFixEventsOpen] = useState(false);
  // Staff passes for an approved vendor (StaffPassModal)
  const [staffPassVendor, setStaffPassVendor] = useState<DanVendor | null>(null);

  // Re-send approval email: per-vendor status of the last attempt
  const [resendStatus, setResendStatus] = useState<
    Record<string, "sending" | "sent" | "failed">
  >({});

  const [allEvents, setAllEvents] = useState<DanEvent[]>([]);
  // Registrations after the most recent past event count as "new" (this season)
  const [seasonStart, setSeasonStart] = useState(0);

  useEffect(() => {
    getAllEvents()
      .then((evs) => {
        setAllEvents(evs);
        const now = Date.now();
        setSeasonStart(
          evs
            .map((e) => (e.date?.seconds ?? 0) * 1000)
            .filter((t) => t > 0 && t < now)
            .reduce((max, t) => Math.max(max, t), 0),
        );
      })
      .catch(() => {});
  }, []);

  const load = async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setVendors(await getAllVendors());
    } catch (err) {
      console.error("[vendors] failed to load vendors:", err);
      setLoadError(true);
      toast.error("Couldn't load vendors", { description: "Refresh the page. If it keeps happening, contact the site developer." });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  /* ── Filters: registration season + date range ── */
  const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
  const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;
  // Records of vendors who applied before (older record with the same brand or email)
  const returningIds = returningVendorIds(vendors);
  const isReapplicant = (v: DanVendor) => (v.reapplyCount ?? 0) > 0 || returningIds.has(v.id!);

  const matchesDates = (v: DanVendor) => {
    const t = (v.submittedAt?.seconds ?? 0) * 1000;
    if (regFilter === "new" && t <= seasonStart) return false;
    if (regFilter === "old" && t > seasonStart) return false;
    if (fromMs !== null && t < fromMs) return false;
    if (toMs !== null && t > toMs) return false;
    return true;
  };
  const matchesFilters = (v: DanVendor) => {
    if (!matchesDates(v)) return false;
    if (eventFilter !== "all") {
      if (!vendorEventKeys(v).includes(eventFilter)) return false;
      if (returningFilter !== "all" && isReturningVendor(v, eventFilter, returningIds) !== (returningFilter === "returning")) return false;
    }
    return true;
  };
  const filterLabelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";
  const seasonNote = seasonStart
    ? `"This season" = registered after ${new Date(seasonStart).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" })} (the last event). "Older" = before that.`
    : `"This season" = every registration (there's no past event yet).`;
  const filtersActive = regFilter !== "all" || !!dateFrom || !!dateTo || eventFilter !== "all";
  const filteredVendors = vendors.filter(matchesFilters);

  const byTab = {
    pending: filteredVendors.filter((v) => v.status === "pending"),
    approved: filteredVendors.filter((v) => v.status === "approved"),
    declined: filteredVendors.filter((v) => v.status === "declined"),
    reapplying: filteredVendors.filter(isReapplicant),
  };
  // Real events (for matching vendors' event names) and vendors whose names don't match one
  const realEvents = allEvents.map((e) => ({ title: e.title, dateMs: (e.date?.seconds ?? 0) * 1000 }));
  // Event filter choices: real events (newest first), then names that don't match one, then "No event"
  const eventFilterOptions = (() => {
    const groups = new Map(vendorEventGroups(vendors, allEvents.map((e) => e.title)).map((g) => [g.key, g]));
    const real = [...allEvents]
      .sort((a, b) => (b.date?.seconds ?? 0) - (a.date?.seconds ?? 0))
      .map((e) => ({ key: eventKey(e.title), label: e.title, count: groups.get(eventKey(e.title))?.count ?? 0 }));
    const realKeys = new Set(real.map((r) => r.key));
    const other = [...groups.values()]
      .filter((g) => !realKeys.has(g.key) && g.key !== NO_EVENT)
      .map((g) => ({ ...g, label: `${g.label} (doesn't match an event)` }));
    const none = groups.get(NO_EVENT);
    return [...real, ...other, ...(none ? [none] : [])];
  })();
  const eventFilterLabel = eventFilterOptions
    .find((o) => o.key === eventFilter)
    ?.label.replace(" (doesn't match an event)", "");
  // Counts for the chosen event, within the date filters (not the first-time/returning one)
  const eventSummary =
    eventFilter !== "all" ? eventVendorSummary(vendors.filter(matchesDates), eventFilter, returningIds) : null;
  const eventNamesToFix = allEvents.length
    ? eventFixGroups(vendors, realEvents).filter((g) => g.key !== NO_EVENT).reduce((n, g) => n + g.vendors.length, 0)
    : 0;

  const liveCount = vendors.filter(
    (v) => v.status === "approved" && v.published,
  ).length;

  /**
   * The event quoted in the approval email: the vendor's own upcoming event,
   * else the next upcoming event. Null → the email uses VENDOR_APPROVAL_DEFAULTS.
   */
  const findApprovalEvent = (v: DanVendor): DanEvent | null => {
    const now = Date.now();
    const upcoming = allEvents
      .filter((e) => (e.date?.seconds ?? 0) * 1000 >= now && !e.isPast)
      .sort((a, b) => a.date.seconds - b.date.seconds);
    return (
      upcoming.find((e) => v.events?.includes(e.title)) ??
      upcoming.find((e) => e.status === "active") ??
      null
    );
  };

  /** The vendor's event details for the approval email ({eventTitle} etc). */
  const eventInfoFor = (v: DanVendor) => {
    const ev = findApprovalEvent(v);
    return ev
      ? { eventTitle: ev.title, eventDate: new Date(ev.date.seconds * 1000).toISOString(), venue: ev.venue }
      : {};
  };

  /* ── Email helper (server-side via /api/emails/vendor-status) ── */
  const sendVendorEmail = (
    status: "approved" | "declined" | "revoked",
    v: DanVendor,
    declineReason?: string,
    approval?: Pick<VendorEmailChoice, "pkg" | "emailType" | "custom">,
  ): Promise<{ ok: boolean; error?: string }> =>
    fetch("/api/emails/vendor-status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ownerName: v.ownerName,
        brandName: v.brandName,
        email: v.email,
        status,
        reason: declineReason,
        ...(status === "approved"
          ? {
              ...eventInfoFor(v),
              emailType: approval?.emailType === "custom" ? "custom" : approval?.pkg ?? v.package ?? "standard",
              ...(approval?.emailType === "custom" ? { custom: approval.custom } : {}),
            }
          : {}),
      }),
    })
      .then(async (res) => (res.ok ? { ok: true } : { ok: false, error: (await res.json().catch(() => ({}))).error }))
      .catch(() => ({ ok: false, error: "Network error" }));

  /* ── Approve & email (single, resend, bulk) — see VendorEmailModal ── */
  const [emailModal, setEmailModal] = useState<{ mode: "approve" | "email"; vendors: DanVendor[] } | null>(null);

  const runVendorEmails = async (
    mode: "approve" | "email",
    targets: DanVendor[],
    choice: VendorEmailChoice,
    onProgress: (done: number) => void,
  ): Promise<VendorEmailResult[]> => {
    const results: VendorEmailResult[] = [];
    for (const [i, v] of targets.entries()) {
      let updated: DanVendor = { ...v, package: choice.pkg };
      try {
        if (mode === "approve") {
          await updateVendorStatus(v.id!, "approved");
          await logAdminAction("APPROVE_VENDOR", `Approved vendor "${v.brandName}" (${PACKAGE_LABELS[choice.pkg]})`, { type: "vendor", id: v.id, name: v.brandName });
          updated = { ...updated, status: "approved", published: false };
        }
        if (v.package !== choice.pkg) await updateVendor(v.id!, { package: choice.pkg });
      } catch {
        results.push({ vendor: v, ok: false, error: "Could not update the vendor" });
        onProgress(i + 1);
        continue;
      }
      setVendors((prev) => prev.map((x) => (x.id === v.id ? updated : x)));
      if (detailVendor?.id === v.id) setDetailVendor(updated);

      if (choice.emailType === "none") {
        results.push({ vendor: v, ok: true });
      } else {
        // Space sends out to stay under Resend's per-second limit
        if (i > 0) await new Promise((r) => setTimeout(r, 600));
        setResendStatus((p) => ({ ...p, [v.id!]: "sending" }));
        const res = await sendVendorEmail("approved", v, undefined, choice);
        setResendStatus((p) => ({ ...p, [v.id!]: res.ok ? "sent" : "failed" }));
        results.push({ vendor: v, ...res });
        if (res.ok)
          await logAdminAction(
            "SEND_VENDOR_EMAIL",
            `Sent ${choice.emailType === "custom" ? "a custom" : `the ${PACKAGE_LABELS[choice.pkg]}`} approval email to "${v.brandName}" (${v.email})`,
            { type: "vendor", id: v.id, name: v.brandName },
          );
      }
      onProgress(i + 1);
    }
    if (mode === "email") setSelectedIds([]);
    return results;
  };

  /* ── Actions ── */
  const handleResendApproval = (v: DanVendor) => setEmailModal({ mode: "email", vendors: [v] });

  const handlePublish = async (targets: DanVendor[], published: boolean) => {
    if (targets.length === 0) return;
    setPublishing(true);
    try {
      const ids = targets.map((v) => v.id!);
      await setVendorsPublished(ids, published);
      const names = targets.map((v) => v.brandName).join(", ");
      await logAdminAction(
        published ? "PUBLISH_VENDOR" : "UNPUBLISH_VENDOR",
        `${published ? "Published" : "Hid"} ${targets.length} vendor${targets.length > 1 ? "s" : ""} ${published ? "on" : "from"} the public site: ${names}`,
        targets.length === 1
          ? { type: "vendor", id: targets[0].id, name: targets[0].brandName }
          : { type: "vendor" },
      );
      setVendors((prev) =>
        prev.map((x) => (ids.includes(x.id!) ? { ...x, published } : x)),
      );
      if (detailVendor && ids.includes(detailVendor.id!))
        setDetailVendor({ ...detailVendor, published });
      setSelectedIds([]);
      const who = targets.length === 1 ? targets[0].brandName : `${targets.length} vendors`;
      toast.success(published ? "Published" : "Hidden from the site", {
        description: published ? `${who} now show${targets.length === 1 ? "s" : ""} on the public site.` : `${who} no longer show${targets.length === 1 ? "s" : ""} on the public site.`,
      });
    } catch (err) {
      console.error("[vendors] publish/hide failed:", err);
      toast.error(published ? "Couldn't publish. Please try again." : "Couldn't hide from the site. Please try again.");
    } finally {
      setPublishing(false);
    }
  };

  // Approving opens the package + email picker (VendorEmailModal) instead of emailing straight away
  const handleApprove = (v: DanVendor) => setEmailModal({ mode: "approve", vendors: [v] });

  const openDecline = (v: DanVendor) => {
    setDeclineTarget(v);
    setDeclineReason("");
  };

  const confirmDecline = async () => {
    if (!declineTarget) return;
    setDeclining(true);
    try {
      await updateVendorStatus(declineTarget.id!, "declined", declineReason);
    } catch (err) {
      console.error("[vendors] decline failed:", err);
      toast.error("Couldn't decline this vendor. Please try again.");
      setDeclining(false);
      return;
    }
    await logAdminAction("DECLINE_VENDOR", `Declined vendor "${declineTarget.brandName}"${declineReason ? ` — Reason: ${declineReason}` : ""}`, { type: "vendor", id: declineTarget.id, name: declineTarget.brandName });
    const updated = {
      ...declineTarget,
      status: "declined" as const,
      published: false,
      declineReason,
    };
    setVendors((prev) =>
      prev.map((x) => (x.id === declineTarget.id ? updated : x)),
    );
    if (detailVendor?.id === declineTarget.id) setDetailVendor(updated);
    const declined = declineTarget;
    toast.success("Vendor declined", { description: `${declined.brandName} will get an email.` });
    sendVendorEmail("declined", declined, declineReason).then((res) => {
      if (!res.ok) toast.error("Declined, but the email didn't send", { description: `${declined.brandName} wasn't told. ${res.error ?? "Please email them yourself."}` });
    });
    setDeclineTarget(null);
    setDeclining(false);
  };

  const handleResubmit = async (v: DanVendor) => {
    try {
      await updateVendorStatus(v.id!, "pending");
    } catch (err) {
      console.error("[vendors] move to pending failed:", err);
      toast.error("Couldn't move this vendor back to pending. Please try again.");
      return;
    }
    const updated = { ...v, status: "pending" as const, published: false, declineReason: "" };
    setVendors((prev) => prev.map((x) => (x.id === v.id ? updated : x)));
    if (detailVendor?.id === v.id) setDetailVendor(updated);
    setActiveTab("pending");
    toast.success("Moved back to pending", { description: v.brandName });
  };

  /** Pinned vendors always show first on the public site (until unpinned or deleted). */
  const togglePin = async (v: DanVendor) => {
    const pinned = !v.pinned;
    try {
      await updateVendor(v.id!, { pinned });
    } catch (err) {
      console.error("[vendors] pin/unpin failed:", err);
      toast.error(pinned ? "Couldn't pin this vendor. Please try again." : "Couldn't unpin this vendor. Please try again.");
      return;
    }
    await logAdminAction(
      pinned ? "PIN_VENDOR" : "UNPIN_VENDOR",
      `${pinned ? "Pinned" : "Unpinned"} vendor "${v.brandName}"`,
      { type: "vendor", id: v.id, name: v.brandName },
    );
    setVendors((prev) => prev.map((x) => (x.id === v.id ? { ...x, pinned } : x)));
    if (detailVendor?.id === v.id) setDetailVendor({ ...v, pinned });
    toast.success(pinned ? "Vendor pinned" : "Vendor unpinned", {
      description: pinned ? `${v.brandName} shows first on the public site.` : v.brandName,
    });
  };

  const openRevoke = (v: DanVendor) => {
    setRevokeTarget(v);
    setRevokeReason("");
  };


  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    const reason = revokeReason.trim() || "Approval revoked by admin";
    try {
      await updateVendorStatus(revokeTarget.id!, "declined", reason);
    } catch (err) {
      console.error("[vendors] revoke failed:", err);
      toast.error("Couldn't revoke this approval. Please try again.");
      setRevoking(false);
      return;
    }
    await logAdminAction("REVOKE_VENDOR", `Revoked approval for vendor "${revokeTarget.brandName}" — Reason: ${reason}`, { type: "vendor", id: revokeTarget.id, name: revokeTarget.brandName });
    const updated = {
      ...revokeTarget,
      status: "declined" as const,
      published: false,
      declineReason: reason,
    };
    setVendors((prev) =>
      prev.map((x) => (x.id === revokeTarget.id ? updated : x)),
    );
    if (detailVendor?.id === revokeTarget.id) setDetailVendor(updated);
    const revoked = revokeTarget;
    toast.success("Approval revoked", { description: `${revoked.brandName} is off the site and will get an email.` });
    sendVendorEmail("declined", revoked, reason).then((res) => {
      if (!res.ok) toast.error("Revoked, but the email didn't send", { description: `${revoked.brandName} wasn't told. ${res.error ?? "Please email them yourself."}` });
    });
    setRevokeTarget(null);
    setRevoking(false);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteVendor(deleteTarget.id!);
      await logAdminAction("DELETE_VENDOR", `Deleted vendor "${deleteTarget.brandName}"`, { type: "vendor", id: deleteTarget.id, name: deleteTarget.brandName });
      setVendors((prev) => prev.filter((x) => x.id !== deleteTarget.id));
      if (detailVendor?.id === deleteTarget.id) setDetailVendor(null);
      setDeleteTarget(null);
      toast.success("Vendor deleted", { description: deleteTarget.brandName });
    } catch (err) {
      console.error("[vendors] delete failed:", err);
      toast.error("Couldn't delete this vendor. Please try again.");
    } finally {
      setDeleting(false);
    }
  };

  const handleChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >,
  ) => setForm((p) => ({ ...p, [e.target.name]: e.target.value }));

  const toggleFormCategory = (cat: string) => {
    setForm((p) => {
      if (p.categories.includes(cat))
        return { ...p, categories: p.categories.filter((c) => c !== cat) };
      if (p.categories.length >= 3) return p;
      return { ...p, categories: [...p.categories, cat] };
    });
  };

  const [eventInput, setEventInput] = useState("");
  const [showOtherInput, setShowOtherInput] = useState(false);

  const addFormEvent = (title: string) => {
    const ev = title.trim();
    if (!ev || form.events.includes(ev)) return;
    setForm((p) => ({ ...p, events: [...p.events, ev] }));
  };
  const removeFormEvent = (ev: string) =>
    setForm((p) => ({ ...p, events: p.events.filter((e) => e !== ev) }));

  const openEdit = (v: DanVendor) => {
    setEditTarget(v);
    setForm({
      brandName: v.brandName,
      ownerName: v.ownerName,
      email: v.email,
      phone: v.phone,
      instagram: v.instagram ?? "",
      categories: getVendorCategories(v),
      events: v.events ?? [],
      description: v.description,
      products: v.products ?? "",
      logoUrl: v.logoUrl ?? "",
      imageUrl: v.imageUrl,
      imageUrls: v.imageUrls ?? (v.imageUrl ? [v.imageUrl] : []),
      menu: v.menu ?? [],
      menuImages: v.menuImages ?? [],
      productImages: v.productImages ?? [],
      status: v.status,
    });
    setFormOpen(true);
  };

  const handleAddVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    // Main (card) picture: falls back to the logo, the same way logos uploaded
    // through the vendor application become the main picture.
    const main = form.imageUrl || form.logoUrl;
    const payload: FormState = {
      ...form,
      imageUrl: main,
      imageUrls: main
        ? [main, ...form.imageUrls.filter((u) => u && u !== main && u !== form.logoUrl)]
        : form.imageUrls.filter(Boolean),
    };
    try {
      if (editTarget) {
        // Edit mode
        await updateVendor(editTarget.id!, payload);
        await logAdminAction("UPDATE_VENDOR", `Updated vendor "${form.brandName}"`, { type: "vendor", id: editTarget.id, name: form.brandName });
        const updated = { ...editTarget, ...payload };
        setVendors((prev) => prev.map((x) => (x.id === editTarget.id ? updated : x)));
        if (detailVendor?.id === editTarget.id) setDetailVendor(updated);
        setEditTarget(null);
      } else {
        // Add mode
        await createVendorDirect(payload);
        await logAdminAction("CREATE_VENDOR", `Added vendor "${form.brandName}" directly`, { type: "vendor", name: form.brandName });
        await load();
        setActiveTab(form.status === "approved" ? "approved" : "pending");
      }
      setFormOpen(false);
      setForm(EMPTY_FORM);
      setEventInput("");
      setShowOtherInput(false);
      toast.success(editTarget ? "Vendor saved" : "Vendor added", { description: form.brandName });
    } catch (err) {
      console.error("[vendors] save failed:", err);
      toast.error(editTarget ? "Couldn't save the vendor. Please try again." : "Couldn't add the vendor. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const currentList =
    activeTab === "approved"
      ? byTab.approved.filter(
          (v) =>
            (visibilityFilter === "all" || (visibilityFilter === "live" ? v.published : !v.published)) &&
            (packageFilter === "all" || (v.package ?? "standard") === packageFilter),
        )
      : byTab[activeTab];

  // Bulk actions only touch selected vendors that are still in view
  const selectedInView = currentList.filter((v) => selectedIds.includes(v.id!));
  const allInViewSelected =
    currentList.length > 0 && selectedInView.length === currentList.length;
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-10 h-10 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (loadError && vendors.length === 0) {
    return (
      <div className="max-w-5xl mx-auto text-center py-16 space-y-3">
        <p className="text-gray-500 text-sm">Vendors couldn&apos;t be loaded.</p>
        <button onClick={load} className="px-4 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* ── Header ── */}
      <div className="flex items-start sm:items-center justify-between gap-3">
        <div>
          <h1
            className="text-xl sm:text-2xl font-bold uppercase tracking-widest"
            style={{ color: "#FFFF00" }}
          >
            Vendors
          </h1>
          <p className="text-gray-600 text-sm mt-1">
            {byTab.pending.length} pending · {byTab.approved.length} approved ·{" "}
            {byTab.declined.length} declined · {byTab.reapplying.length}{" "}
            re-applying · <span className="text-[#00FF41]">{liveCount} live on site</span>
          </p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0 flex-wrap justify-end">
        {eventNamesToFix > 0 && (
          <button
            onClick={() => setFixEventsOpen(true)}
            title="Some vendors' event names don't match one of your events. Match them so exports and filters group them correctly."
            className="flex items-center gap-2 px-4 py-2 sm:py-2.5 rounded-full font-bold text-xs sm:text-sm uppercase tracking-widest border border-[#FF9F1C]/40 text-[#FF9F1C] hover:border-[#FF9F1C] transition-all"
          >
            <Calendar className="w-4 h-4" /> Fix event names
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[#FF9F1C]/15">{eventNamesToFix}</span>
          </button>
        )}
        <button
          onClick={() => setExportOpen(true)}
          disabled={vendors.length === 0}
          title="Download vendor contacts as a spreadsheet. Nothing is published or emailed."
          className="flex items-center gap-2 px-4 py-2 sm:py-2.5 rounded-full font-bold text-xs sm:text-sm uppercase tracking-widest border border-white/15 text-gray-300 hover:text-white hover:border-white/30 transition-all disabled:opacity-30"
        >
          <Download className="w-4 h-4" /> Export
        </button>
        <button
          onClick={() => {
            setEditTarget(null);
            setForm(EMPTY_FORM);
            setFormOpen(true);
          }}
          className="flex items-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 rounded-full font-bold text-xs sm:text-sm uppercase tracking-widest text-black flex-shrink-0"
          style={{
            background: "#FFFF00",
            boxShadow: "0 0 20px rgba(255,255,0,0.4)",
          }}
        >
          <Plus className="w-4 h-4" /> Add Vendor
        </button>
        </div>
      </div>

      {/* ── Tabs — scrollable on mobile ── */}
      <div className="overflow-x-auto -mx-4 sm:mx-0 px-4 sm:px-0">
        <div className="flex gap-1 p-1 rounded-xl border border-white/8 bg-white/[0.02] w-fit min-w-max">
          {TAB_CONFIG.map(({ key, label, accent }) => {
            const active = activeTab === key;
            const count = byTab[key].length;
            return (
              <button
                key={key}
                onClick={() => {
                  setActiveTab(key);
                  setSelectedIds([]);
                }}
                className="relative flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-bold uppercase tracking-widest transition-all duration-200"
                style={{
                  color: active ? accent : "rgba(255,255,255,0.3)",
                  background: active ? `${accent}12` : "transparent",
                }}
              >
                {label}
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded-full font-bold"
                  style={{
                    background: active
                      ? `${accent}25`
                      : "rgba(255,255,255,0.06)",
                    color: active ? accent : "rgba(255,255,255,0.3)",
                  }}
                >
                  {count}
                </span>
                {active && (
                  <motion.span
                    layoutId="tab-underline"
                    className="absolute bottom-0 left-3 right-3 h-px rounded-full"
                    style={{
                      background: accent,
                      boxShadow: `0 0 8px ${accent}`,
                    }}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Filters: event + registration season + date registered ── */}
      <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3 sm:p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(220px,1.2fr)_auto_minmax(300px,1fr)_auto] lg:items-end">
          {/* Event */}
          <div className="min-w-0">
            <label htmlFor="vendor-event-filter" className={filterLabelCls}>
              Event
            </label>
            <div className="relative">
              <select
                id="vendor-event-filter"
                value={eventFilter}
                onChange={(e) => {
                  setEventFilter(e.target.value);
                  setReturningFilter("all");
                  setSelectedIds([]);
                }}
                className="w-full h-10 pl-3.5 pr-9 rounded-lg border bg-[#0a0a0a] text-sm font-medium appearance-none cursor-pointer truncate focus:outline-none focus:border-[#FFFF00] transition-colors"
                style={
                  eventFilter !== "all"
                    ? { borderColor: "rgba(255,255,0,0.5)", color: "#FFFF00", background: "rgba(255,255,0,0.05)" }
                    : { borderColor: "rgba(255,255,255,0.1)", color: "#fff" }
                }
              >
                <option value="all">All events</option>
                {eventFilterOptions.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label} ({o.count})
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
            </div>
          </div>

          {/* Registrations: segmented */}
          <div>
            <span className={filterLabelCls}>Registered</span>
            <div
              className="flex h-10 p-1 rounded-lg border border-white/10 bg-[#0a0a0a]"
              role="group"
              aria-label="Registered"
              title={seasonNote}
            >
              {(
                [
                  ["all", "All"],
                  ["new", "This season"],
                  ["old", "Older"],
                ] as [RegFilter, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRegFilter(key)}
                  aria-pressed={regFilter === key}
                  className={`flex-1 sm:flex-none px-3.5 rounded-md text-xs font-bold whitespace-nowrap transition-all ${
                    regFilter === key ? "bg-[#FFFF00] text-black" : "text-gray-400 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Date range */}
          <div>
            <span className={filterLabelCls}>Date registered</span>
            <div
              className="flex items-center h-10 rounded-lg border bg-[#0a0a0a] transition-colors focus-within:border-[#FFFF00]"
              style={{ borderColor: dateFrom || dateTo ? "rgba(255,255,0,0.5)" : "rgba(255,255,255,0.1)" }}
            >
              <input
                type="date"
                aria-label="Registered from"
                value={dateFrom}
                max={dateTo || undefined}
                onChange={(e) => setDateFrom(e.target.value)}
                className="flex-1 min-w-0 h-full px-3 bg-transparent text-sm text-white focus:outline-none [color-scheme:dark]"
              />
              <span className="text-gray-600 text-xs px-1">to</span>
              <input
                type="date"
                aria-label="Registered to"
                value={dateTo}
                min={dateFrom || undefined}
                onChange={(e) => setDateTo(e.target.value)}
                className="flex-1 min-w-0 h-full px-3 bg-transparent text-sm text-white focus:outline-none [color-scheme:dark]"
              />
            </div>
          </div>

          {/* Clear */}
          <button
            type="button"
            onClick={() => {
              setRegFilter("all");
              setDateFrom("");
              setDateTo("");
              setEventFilter("all");
              setReturningFilter("all");
            }}
            disabled={!filtersActive}
            className="h-10 flex items-center justify-center gap-1.5 px-3.5 rounded-lg text-xs font-bold text-gray-400 border border-white/10 hover:text-white hover:border-white/25 transition-all disabled:opacity-0 disabled:pointer-events-none"
          >
            <X className="w-3.5 h-3.5" /> Clear
          </button>
        </div>
        {regFilter !== "all" && (
          <p className="text-gray-600 text-[11px] mt-2.5">{seasonNote}</p>
        )}
      </div>

      {/* ── Event summary: how many applied / approved / re-applied for the chosen event ── */}
      {eventSummary && (
        <div className="rounded-xl border border-[#FFFF00]/20 bg-[#FFFF00]/[0.03] px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <p className="text-sm font-bold text-white">
              {eventFilterLabel}
              <span className="ml-2 text-xs font-normal text-gray-500">
                {eventSummary.total} vendor{eventSummary.total !== 1 ? "s" : ""} applied
              </span>
            </p>
            <div className="flex gap-1">
              {(
                [
                  ["all", "Everyone"],
                  ["new", "First-time"],
                  ["returning", "Returning"],
                ] as const
              ).map(([key, label]) => (
                <FilterChip
                  key={key}
                  active={returningFilter === key}
                  onClick={() => {
                    setReturningFilter(key);
                    setSelectedIds([]);
                  }}
                  label={label}
                />
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {(
              [
                {
                  tab: "approved",
                  label: "Approved",
                  color: "#00FF41",
                  n: eventSummary.approved,
                  sub: `${eventSummary.approvedNew} first-time · ${eventSummary.approvedReturning} returning`,
                },
                {
                  tab: "pending",
                  label: "Pending",
                  color: "#FFFF00",
                  n: eventSummary.pending,
                  sub: eventSummary.pendingReturning
                    ? `${eventSummary.pendingReturning} of them re-applied`
                    : "no re-applications",
                },
                { tab: "declined", label: "Declined", color: "#FF3333", n: eventSummary.declined, sub: "" },
              ] as const
            ).map((c) => (
              <button
                key={c.tab}
                type="button"
                onClick={() => {
                  setActiveTab(c.tab);
                  setSelectedIds([]);
                }}
                className="text-left rounded-lg border px-4 py-3 transition-all hover:bg-white/[0.03]"
                style={{ borderColor: activeTab === c.tab ? c.color : "rgba(255,255,255,0.08)" }}
              >
                <span className="block text-[10px] uppercase tracking-widest" style={{ color: c.color }}>
                  {c.label}
                </span>
                <span className="block text-2xl font-bold text-white tabular-nums mt-0.5">{c.n}</span>
                {c.sub && <span className="block text-[11px] text-gray-500 mt-0.5">{c.sub}</span>}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-gray-600 mt-3">
            Returning = applied before (re-applied, or also applied for another event). A re-application goes back to
            Pending until you approve it again.
          </p>
        </div>
      )}

      {/* ── Approved tab: site visibility + bulk publish ── */}
      {activeTab === "approved" && byTab.approved.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 px-4 py-3 rounded-xl border border-[#00FF41]/15 bg-[#00FF41]/[0.03]">
          <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allInViewSelected}
              disabled={currentList.length === 0}
              onChange={() =>
                setSelectedIds(
                  allInViewSelected ? [] : currentList.map((v) => v.id!),
                )
              }
              className="w-4 h-4 accent-[#00FF41] cursor-pointer"
            />
            Select all
            <span className="text-gray-600">
              ({selectedInView.length}/{currentList.length})
            </span>
          </label>
          <div className="flex gap-1">
            {(
              [
                ["all", "All"],
                ["live", "Live"],
                ["hidden", "Hidden"],
              ] as [VisibilityFilter, string][]
            ).map(([key, label]) => (
              <FilterChip
                key={key}
                active={visibilityFilter === key}
                onClick={() => {
                  setVisibilityFilter(key);
                  setSelectedIds([]);
                }}
                label={label}
              />
            ))}
          </div>
          <div className="flex gap-1">
            {(
              [
                ["all", "All packages"],
                ["standard", PACKAGE_LABELS.standard],
                ["mini_market", PACKAGE_LABELS.mini_market],
              ] as ["all" | VendorPackage, string][]
            ).map(([key, label]) => (
              <FilterChip
                key={key}
                active={packageFilter === key}
                onClick={() => {
                  setPackageFilter(key);
                  setSelectedIds([]);
                }}
                label={label}
              />
            ))}
          </div>
          <div className="flex gap-2 sm:ml-auto flex-wrap">
            <button
              onClick={() => setEmailModal({ mode: "email", vendors: selectedInView })}
              disabled={selectedInView.length === 0}
              title="Set the package and send an approval email to the selected vendors"
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all border-white/10 text-gray-300 hover:text-white disabled:opacity-30"
            >
              <Mail className="w-3.5 h-3.5" /> Email
            </button>
            <button
              onClick={() => handlePublish(selectedInView, true)}
              disabled={publishing || selectedInView.length === 0}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all disabled:opacity-30"
              style={{ borderColor: "rgba(0,255,65,0.4)", color: "#00FF41" }}
            >
              <Eye className="w-3.5 h-3.5" /> Publish to site
            </button>
            <button
              onClick={() => handlePublish(selectedInView, false)}
              disabled={publishing || selectedInView.length === 0}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all border-white/10 text-gray-400 hover:text-white disabled:opacity-30"
            >
              <EyeOff className="w-3.5 h-3.5" /> Hide
            </button>
          </div>
        </div>
      )}

      {/* ── Tab Content ── */}
      <AnimatePresence mode="wait">
        <motion.div
          key={activeTab}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.2 }}
          className="space-y-3"
        >
          {currentList.length === 0 ? (
            <div className="flex items-center gap-3 px-5 py-10 rounded-xl border border-white/5 text-gray-700 text-sm justify-center flex-col">
              <Store className="w-8 h-8 opacity-30" />
              <span>
                {filtersActive || (activeTab === "approved" && (visibilityFilter !== "all" || packageFilter !== "all"))
                  ? "No vendors match these filters"
                  : activeTab === "pending"
                  ? "No pending applications"
                  : activeTab === "approved"
                    ? "No approved vendors yet"
                    : activeTab === "declined"
                      ? "No declined vendors"
                      : "No re-applying vendors yet"}
              </span>
            </div>
          ) : (
            currentList.map((v) => (
              <div
                key={v.id}
                className="flex flex-col sm:flex-row sm:items-center gap-4 px-5 py-4 rounded-xl border border-white/8 bg-white/[0.02] group"
              >
                <div className="flex items-center gap-4 flex-shrink-0">
                {activeTab === "approved" && (
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(v.id!)}
                    onChange={() => toggleSelected(v.id!)}
                    className="w-4 h-4 accent-[#00FF41] cursor-pointer flex-shrink-0"
                    aria-label={`Select ${v.brandName}`}
                  />
                )}
                {/* Thumbnail — logo circle overlaid on food photo */}
                <div className="relative flex-shrink-0">
                  {v.imageUrl || v.logoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={v.imageUrl || v.logoUrl}
                      alt={v.brandName}
                      className="w-14 h-14 rounded-lg object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = "none";
                      }}
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-lg bg-white/5 flex items-center justify-center">
                      <Store className="w-6 h-6 text-gray-700" />
                    </div>
                  )}
                  {v.logoUrl && v.imageUrl && v.logoUrl !== v.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={v.logoUrl}
                      alt="logo"
                      className="absolute -bottom-1.5 -right-1.5 w-6 h-6 rounded-full object-contain border border-[#FFFF00]/40 bg-[#080808] p-0.5"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = "none";
                      }}
                    />
                  )}
                  {!v.logoUrl && (v.imageUrls?.length ?? 0) > 1 && (
                    <span className="absolute -bottom-1 -right-1 text-[8px] font-bold px-1 py-0.5 rounded bg-[#FFFF00] text-black leading-none">
                      {v.imageUrls!.length}
                    </span>
                  )}
                </div>
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-white text-sm">
                      {v.brandName}
                    </span>
                    <StatusBadge status={v.status} />
                    {v.pinned && (
                      <span className="flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border border-[#FFFF00]/40 text-[#FFFF00] uppercase tracking-widest font-bold">
                        <Pin className="w-3 h-3" /> Pinned
                      </span>
                    )}
                    {v.status === "approved" && <VisibilityBadge live={!!v.published} />}
                    {v.package === "mini_market" && <PackageBadge />}
                    {isReapplicant(v) && (
                      <span
                        title="This vendor applied before (an older record has the same brand name or email)"
                        className="text-[10px] px-2 py-0.5 rounded-full border border-[#FFFF00]/40 text-[#FFFF00] uppercase tracking-widest font-bold"
                      >
                        ↩ Re-applicant
                      </span>
                    )}
                  </div>
                  {/* Category chips */}
                  <div className="flex flex-wrap gap-1 mt-1">
                    {getVendorCategories(v).map((cat) => (
                      <span
                        key={cat}
                        className="text-[9px] px-1.5 py-0.5 rounded border border-white/10 text-gray-500 uppercase tracking-wide"
                      >
                        {cat}
                      </span>
                    ))}
                    {(v.events?.length ?? 0) > 0 && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded border border-white/8 text-gray-600 uppercase tracking-wide">
                        {v.events!.length} event
                        {v.events!.length > 1 ? "s" : ""}
                      </span>
                    )}
                  </div>
                  <p className="text-gray-500 text-xs mt-0.5 truncate">
                    {v.ownerName} · {v.email}
                  </p>
                  {v.declineReason && activeTab === "declined" && (
                    <p className="text-[#FF3333] text-xs mt-0.5 truncate opacity-70">
                      Reason: {v.declineReason}
                    </p>
                  )}
                </div>

                {/* Actions */}
                {(() => {
                  // In the re-applying tab, actions are based on the vendor's actual status
                  const effectiveStatus =
                    activeTab === "reapplying"
                      ? v.status
                      : (activeTab as DanVendor["status"]);
                  return (
                    <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap flex-shrink-0">
                      {/* Pin to top of the public list (approved vendors only) */}
                      {v.status === "approved" && (
                        <button
                          onClick={() => togglePin(v)}
                          title={v.pinned ? "Unpin — stop showing first" : "Pin — always show first on the site"}
                          className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all ${
                            v.pinned
                              ? "border-[#FFFF00]/50 text-[#FFFF00] hover:border-[#FFFF00]"
                              : "border-white/10 text-gray-400 hover:text-white hover:border-white/25"
                          }`}
                        >
                          {v.pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                          {v.pinned ? "Unpin" : "Pin"}
                        </button>
                      )}

                      {/* View details */}
                      <button
                        onClick={() => setDetailVendor(v)}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all border-white/10 text-gray-400 hover:text-white hover:border-white/25"
                      >
                        View <ChevronRight className="w-3 h-3" />
                      </button>

                      {effectiveStatus === "pending" && (
                        <>
                          <button
                            onClick={() => handleApprove(v)}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all"
                            style={{
                              borderColor: "rgba(0,255,65,0.4)",
                              color: "#00FF41",
                            }}
                          >
                            <Check className="w-3.5 h-3.5" /> Approve
                          </button>
                          <button
                            onClick={() => openDecline(v)}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all"
                            style={{
                              borderColor: "rgba(255,51,51,0.4)",
                              color: "#FF3333",
                            }}
                          >
                            <X className="w-3.5 h-3.5" /> Decline
                          </button>
                        </>
                      )}

                      {effectiveStatus === "approved" && (
                        <PublishToggle
                          live={!!v.published}
                          disabled={publishing}
                          onToggle={() => handlePublish([v], !v.published)}
                        />
                      )}

                      {effectiveStatus === "approved" && (
                        <ResendEmailButton
                          status={resendStatus[v.id!]}
                          onClick={() => handleResendApproval(v)}
                        />
                      )}

                      {effectiveStatus === "approved" && (
                        <button
                          onClick={() => setStaffPassVendor(v)}
                          title="Event passes for this vendor's staff: private link, price, how many"
                          className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all border-[#FFFF00]/30 text-[#FFFF00] hover:border-[#FFFF00]"
                        >
                          <IdCardLanyard className="w-3.5 h-3.5" /> Staff passes
                        </button>
                      )}

                      {effectiveStatus === "approved" && (
                        <button
                          onClick={() => openRevoke(v)}
                          className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all"
                          style={{
                            borderColor: "rgba(255,51,51,0.4)",
                            color: "#FF3333",
                          }}
                        >
                          <X className="w-3.5 h-3.5" /> Revoke
                        </button>
                      )}

                      {effectiveStatus === "declined" && (
                        <>
                          <button
                            onClick={() => handleApprove(v)}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all"
                            style={{
                              borderColor: "rgba(0,255,65,0.4)",
                              color: "#00FF41",
                            }}
                          >
                            <Check className="w-3.5 h-3.5" /> Approve
                          </button>
                          <button
                            onClick={() => handleResubmit(v)}
                            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all border-white/10 text-gray-400 hover:text-[#FFFF00] hover:border-yellow-400/30"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      <button
                        onClick={() => setDeleteTarget(v)}
                        className="w-8 h-8 rounded-lg border transition-all border-white/8 text-gray-600 hover:text-[#FF3333] hover:border-red-400/25 flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })()}
              </div>
            ))
          )}
        </motion.div>
      </AnimatePresence>

      {/* ── VENDOR DETAIL DRAWER ── */}
      <AnimatePresence>
        {detailVendor && (
          <motion.div
            className="fixed inset-0 z-[300] flex justify-end"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => {
              setDetailVendor(null);
              setShowPreviousDetails(false);
            }}
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <motion.aside
              className="relative w-full max-w-md h-full overflow-y-auto bg-[#080808] border-l border-white/10 flex flex-col"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", damping: 30, stiffness: 280 }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Drawer header */}
              <div className="flex items-center justify-between px-6 py-5 border-b border-white/8 flex-shrink-0">
                <div className="flex items-center gap-2">
                  <h2 className="font-bold text-white text-base uppercase tracking-wide">
                    Vendor Details
                  </h2>
                  <StatusBadge status={detailVendor.status} />
                  {detailVendor.status === "approved" && (
                    <VisibilityBadge live={!!detailVendor.published} />
                  )}
                  {detailVendor.package === "mini_market" && <PackageBadge />}
                </div>
                <button
                  onClick={() => {
                    setDetailVendor(null);
                    setShowPreviousDetails(false);
                  }}
                  className="w-8 h-8 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Photo carousel */}
              {(detailVendor.imageUrls?.length || detailVendor.imageUrl) && (
                <DrawerImageCarousel
                  images={
                    detailVendor.imageUrls?.length
                      ? detailVendor.imageUrls
                      : [detailVendor.imageUrl!]
                  }
                  alt={detailVendor.brandName}
                />
              )}

              {/* Body */}
              <div className="flex-1 px-6 py-5 space-y-5">
                {/* Re-applicant notice + View Previous button */}
                {(detailVendor.reapplyCount ?? 0) > 0 && (
                  <div className="rounded-lg border border-[#FFFF00]/20 bg-[#FFFF00]/5 px-4 py-3 space-y-3">
                    <div>
                      <p className="text-[10px] uppercase tracking-widest text-[#FFFF00] font-bold mb-1">
                        ↩ Re-applicant — {detailVendor.reapplyCount}{" "}
                        re-application
                        {detailVendor.reapplyCount! > 1 ? "s" : ""}
                      </p>
                      <p className="text-gray-400 text-xs leading-relaxed">
                        This vendor has applied before. Their categories and
                        photos were automatically merged.
                        {(detailVendor.imageUrls?.length ?? 0) > 1
                          ? ` ${detailVendor.imageUrls!.length} photos in slideshow.`
                          : ""}
                      </p>
                    </div>
                    {detailVendor.previousSnapshot && (
                      <button
                        onClick={() => setShowPreviousDetails((p) => !p)}
                        className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest border rounded-lg px-3 py-2 transition-all w-full justify-center"
                        style={{
                          borderColor: showPreviousDetails
                            ? "#FFFF00"
                            : "rgba(255,255,0,0.25)",
                          color: showPreviousDetails
                            ? "#FFFF00"
                            : "rgba(255,255,0,0.6)",
                          background: showPreviousDetails
                            ? "rgba(255,255,0,0.08)"
                            : "transparent",
                        }}
                      >
                        {showPreviousDetails ? "▲ Hide" : "▼ View"} Previous
                        Application
                      </button>
                    )}
                    {showPreviousDetails && detailVendor.previousSnapshot && (
                      <div className="rounded-lg border border-white/8 bg-black/40 p-3 space-y-3">
                        <p className="text-[9px] uppercase tracking-widest text-gray-600 mb-2">
                          — Before last re-application —
                        </p>
                        {detailVendor.previousSnapshot.status && (
                          <p className="text-[10px] text-gray-500">
                            Status was:&nbsp;
                            <span
                              className="font-bold uppercase"
                              style={{
                                color:
                                  detailVendor.previousSnapshot.status ===
                                  "approved"
                                    ? "#00FF41"
                                    : detailVendor.previousSnapshot.status ===
                                        "declined"
                                      ? "#FF3333"
                                      : "#FFFF00",
                              }}
                            >
                              {detailVendor.previousSnapshot.status}
                            </span>
                          </p>
                        )}
                        {detailVendor.previousSnapshot.categories?.length ? (
                          <div>
                            <p className="text-[9px] uppercase tracking-widest text-gray-600 mb-1">
                              Previous Categories
                            </p>
                            <div className="flex flex-wrap gap-1">
                              {detailVendor.previousSnapshot.categories.map(
                                (c) => (
                                  <span
                                    key={c}
                                    className="text-[9px] px-1.5 py-0.5 rounded border border-white/10 text-gray-500 uppercase tracking-wide"
                                  >
                                    {c}
                                  </span>
                                ),
                              )}
                            </div>
                          </div>
                        ) : null}
                        {detailVendor.previousSnapshot.imageUrl && (
                          <div>
                            <p className="text-[9px] uppercase tracking-widest text-gray-600 mb-1">
                              Previous Photo
                            </p>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={detailVendor.previousSnapshot.imageUrl}
                              alt="previous"
                              className="w-full h-28 object-cover rounded-lg"
                              onError={(e) => {
                                (e.target as HTMLImageElement).style.display =
                                  "none";
                              }}
                            />
                          </div>
                        )}
                        <div>
                          <p className="text-[9px] uppercase tracking-widest text-gray-600 mb-1">
                            Previous Description
                          </p>
                          <p className="text-gray-400 text-xs leading-relaxed">
                            {detailVendor.previousSnapshot.description}
                          </p>
                        </div>
                        <div>
                          <p className="text-[9px] uppercase tracking-widest text-gray-600 mb-1">
                            Previous Products
                          </p>
                          <p className="text-gray-400 text-xs leading-relaxed">
                            {detailVendor.previousSnapshot.products}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Brand + owner + logo */}
                <div className="flex items-center gap-4">
                  {detailVendor.logoUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={detailVendor.logoUrl}
                      alt={`${detailVendor.brandName} logo`}
                      className="w-14 h-14 rounded-full object-contain border border-[#FFFF00]/20 bg-white/5 p-1 flex-shrink-0"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = "none";
                      }}
                    />
                  )}
                  <div>
                    <h3 className="text-xl font-bold text-white">
                      {detailVendor.brandName}
                    </h3>
                    <p className="text-gray-500 text-sm mt-0.5">
                      {detailVendor.ownerName}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3">
                  <DetailRow
                    icon={<Mail className="w-3.5 h-3.5" />}
                    label="Email"
                    value={detailVendor.email}
                  />
                  <DetailRow
                    icon={<Phone className="w-3.5 h-3.5" />}
                    label="Phone"
                    value={detailVendor.phone}
                  />
                  {detailVendor.instagram && (
                    <DetailRow
                      icon={<Instagram className="w-3.5 h-3.5" />}
                      label="Instagram"
                      value={detailVendor.instagram}
                    />
                  )}
                  {/* Categories chips */}
                  <div className="flex items-start gap-3">
                    <span className="text-gray-600 mt-0.5 flex-shrink-0">
                      <Tag className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[10px] uppercase tracking-widest text-gray-600 mb-1.5">
                        Categories
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {(detailVendor.categories?.length
                          ? detailVendor.categories
                          : detailVendor.category
                            ? [detailVendor.category]
                            : ["—"]
                        ).map((cat) => (
                          <span
                            key={cat}
                            className="text-[10px] px-2 py-0.5 rounded border border-[#FFFF00]/25 text-[#FFFF00] uppercase tracking-wide font-bold"
                          >
                            {cat}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                  {/* Events */}
                  {(detailVendor.events?.length ?? 0) > 0 && (
                    <div className="flex items-start gap-3">
                      <span className="text-gray-600 mt-0.5 flex-shrink-0">
                        <Calendar className="w-3.5 h-3.5" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[10px] uppercase tracking-widest text-gray-600 mb-1.5">
                          Events
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {detailVendor.events!.map((ev) => (
                            <span
                              key={ev}
                              className="text-[10px] px-2 py-0.5 rounded border border-white/15 text-gray-400 uppercase tracking-wide"
                            >
                              {ev}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="border-t border-white/6 pt-4 space-y-3">
                  <div>
                    <div className="flex items-center gap-1.5 text-gray-600 text-[10px] uppercase tracking-widest mb-1.5">
                      <FileText className="w-3 h-3" /> About
                    </div>
                    <p className="text-gray-300 text-sm leading-relaxed">
                      {detailVendor.description}
                    </p>
                  </div>
                  {[
                    { label: "Menu Pictures", urls: detailVendor.menuImages ?? [] },
                    { label: "Product Pictures", urls: detailVendor.productImages ?? [] },
                  ]
                    .filter((g) => g.urls.length > 0)
                    .map((g) => (
                      <div key={g.label}>
                        <div className="flex items-center gap-1.5 text-gray-600 text-[10px] uppercase tracking-widest mb-2">
                          <BookOpen className="w-3 h-3" /> {g.label}
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {g.urls.map((url, i) => (
                            <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="block aspect-[3/4] rounded-lg overflow-hidden border border-white/10">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={url} alt={`${g.label} ${i + 1}`} loading="lazy" className="w-full h-full object-cover" />
                            </a>
                          ))}
                        </div>
                      </div>
                    ))}
                  {(detailVendor.menu?.length ?? 0) > 0 && (
                    <div>
                      <div className="flex items-center gap-1.5 text-gray-600 text-[10px] uppercase tracking-widest mb-2">
                        <BookOpen className="w-3 h-3" /> Structured Menu
                      </div>
                      <div className="space-y-3">
                        {detailVendor.menu!.map((cat, ci) => (
                          <div
                            key={ci}
                            className="rounded-lg border border-white/8 bg-white/[0.02] p-3"
                          >
                            <p className="text-[11px] font-bold text-[#FFFF00] uppercase tracking-widest mb-2">
                              {cat.name}
                            </p>
                            <div className="space-y-1.5">
                              {cat.items.map((item, ii) => (
                                <div
                                  key={ii}
                                  className="flex items-center justify-between gap-4"
                                >
                                  <span className="text-gray-300 text-xs">
                                    {item.name}
                                  </span>
                                  {item.price && (
                                    <span className="text-gray-500 text-xs font-medium flex-shrink-0">
                                      ₦{item.price}
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {detailVendor.declineReason &&
                    detailVendor.status === "declined" && (
                      <div className="rounded-lg border border-[#FF3333]/20 bg-[#FF3333]/5 p-3">
                        <p className="text-[10px] uppercase tracking-widest text-[#FF3333] mb-1">
                          Decline Reason
                        </p>
                        <p className="text-gray-400 text-sm">
                          {detailVendor.declineReason}
                        </p>
                      </div>
                    )}
                  {detailVendor.submittedAt && (
                    <p className="text-gray-700 text-xs">
                      Applied{" "}
                      {new Date(
                        detailVendor.submittedAt.seconds * 1000,
                      ).toLocaleDateString("en-NG", {
                        day: "numeric",
                        month: "long",
                        year: "numeric",
                      })}
                    </p>
                  )}
                </div>
              </div>

              {/* Drawer footer — action buttons */}
              <div className="px-6 py-5 border-t border-white/8 flex-shrink-0 flex flex-wrap gap-2">
                {detailVendor.status !== "approved" && (
                  <button
                    onClick={() => handleApprove(detailVendor)}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-bold uppercase tracking-widest border flex-1 justify-center transition-all"
                    style={{
                      borderColor: "rgba(0,255,65,0.4)",
                      color: "#00FF41",
                      background: "rgba(0,255,65,0.06)",
                    }}
                  >
                    <Check className="w-4 h-4" /> Approve
                  </button>
                )}
                {detailVendor.status === "pending" && (
                  <button
                    onClick={() => {
                      openDecline(detailVendor);
                      setDetailVendor(null);
                    }}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-bold uppercase tracking-widest border flex-1 justify-center transition-all"
                    style={{
                      borderColor: "rgba(255,51,51,0.4)",
                      color: "#FF3333",
                      background: "rgba(255,51,51,0.06)",
                    }}
                  >
                    <X className="w-4 h-4" /> Decline
                  </button>
                )}
                {detailVendor.status === "approved" && (
                  <PublishToggle
                    live={!!detailVendor.published}
                    disabled={publishing}
                    onToggle={() =>
                      handlePublish([detailVendor], !detailVendor.published)
                    }
                  />
                )}
                {detailVendor.status === "approved" && (
                  <ResendEmailButton
                    status={resendStatus[detailVendor.id!]}
                    onClick={() => handleResendApproval(detailVendor)}
                  />
                )}
                {detailVendor.status === "approved" && (
                  <button
                    onClick={() => setStaffPassVendor(detailVendor)}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-bold uppercase tracking-widest border flex-1 justify-center transition-all border-[#FFFF00]/30 text-[#FFFF00] hover:border-[#FFFF00]"
                  >
                    <IdCardLanyard className="w-4 h-4" /> Staff Passes
                  </button>
                )}
                {detailVendor.status === "approved" && (
                  <button
                    onClick={() => openRevoke(detailVendor)}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-bold uppercase tracking-widest border flex-1 justify-center transition-all"
                    style={{
                      borderColor: "rgba(255,51,51,0.4)",
                      color: "#FF3333",
                      background: "rgba(255,51,51,0.06)",
                    }}
                  >
                    <X className="w-4 h-4" /> Revoke Approval
                  </button>
                )}
                {detailVendor.status === "declined" && (
                  <button
                    onClick={() => handleResubmit(detailVendor)}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-bold uppercase tracking-widest border flex-1 justify-center transition-all border-white/10 text-gray-400 hover:text-[#FFFF00]"
                  >
                    <RotateCcw className="w-4 h-4" /> Allow Resubmit
                  </button>
                )}
                <button
                  onClick={() => openEdit(detailVendor)}
                  className="w-10 h-10 rounded-lg border border-white/10 flex items-center justify-center text-gray-500 hover:text-[#FFFF00] hover:border-yellow-400/25 transition-all flex-shrink-0"
                  title="Edit vendor"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setDeleteTarget(detailVendor)}
                  className="w-10 h-10 rounded-lg border border-white/10 flex items-center justify-center text-gray-500 hover:text-[#FF3333] hover:border-red-400/25 transition-all flex-shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── DECLINE REASON MODAL ── */}
      <AnimatePresence>
        {declineTarget && (
          <motion.div
            className="fixed inset-0 z-[400] flex items-center justify-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setDeclineTarget(null)}
          >
            <div className="absolute inset-0 bg-black/80" />
            <motion.div
              className="relative w-full max-w-md bg-[#0a0a0a] border border-[#FF3333]/30 rounded-2xl p-6 mx-4"
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
            >
              <h3
                className="text-lg font-bold uppercase tracking-widest mb-1"
                style={{ color: "#FF3333" }}
              >
                Decline Vendor
              </h3>
              <p className="text-gray-500 text-sm mb-4">
                {declineTarget.brandName} — add an internal note (optional, not sent to the vendor)
              </p>
              <textarea
                rows={3}
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
                placeholder="e.g. Category already at capacity, please reapply next edition."
                className={`${inputCls} resize-none mb-4`}
              />
              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setDeclineTarget(null)}
                  className="px-5 py-2.5 rounded-lg text-sm border border-white/10 text-gray-400"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmDecline}
                  disabled={declining}
                  className="px-5 py-2.5 rounded-lg text-sm font-bold uppercase tracking-widest border flex items-center gap-2"
                  style={{ borderColor: "#FF3333", color: "#FF3333" }}
                >
                  {declining && (
                    <span className="w-3.5 h-3.5 border-2 border-[#FF3333] border-t-transparent rounded-full animate-spin" />
                  )}
                  Confirm Decline
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── REVOKE REASON MODAL ── */}
      <AnimatePresence>
        {revokeTarget && (
          <motion.div
            className="fixed inset-0 z-[400] flex items-center justify-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setRevokeTarget(null)}
          >
            <div className="absolute inset-0 bg-black/80" />
            <motion.div
              className="relative w-full max-w-md bg-[#0a0a0a] border border-[#FF3333]/30 rounded-2xl p-6 mx-4"
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
            >
              <h3
                className="text-lg font-bold uppercase tracking-widest mb-1"
                style={{ color: "#FF3333" }}
              >
                Revoke Approval
              </h3>
              <p className="text-gray-500 text-sm mb-4">
                {revokeTarget.brandName} — add an internal note (optional, not sent
                to the vendor)
              </p>
              <textarea
                rows={3}
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="e.g. Slot no longer available for this edition, please reapply next time."
                className={`${inputCls} resize-none mb-4`}
              />
              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setRevokeTarget(null)}
                  className="px-5 py-2.5 rounded-lg text-sm border border-white/10 text-gray-400"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmRevoke}
                  disabled={revoking}
                  className="px-5 py-2.5 rounded-lg text-sm font-bold uppercase tracking-widest border flex items-center gap-2"
                  style={{ borderColor: "#FF3333", color: "#FF3333" }}
                >
                  {revoking && (
                    <span className="w-3.5 h-3.5 border-2 border-[#FF3333] border-t-transparent rounded-full animate-spin" />
                  )}
                  Confirm Revoke
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── ADD VENDOR FORM MODAL ── */}
      <AnimatePresence>
        {formOpen && (
          <motion.div
            className="fixed inset-0 z-[300] flex items-center justify-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => { setFormOpen(false); setEditTarget(null); }}
          >
            <div className="absolute inset-0 bg-black/80" />
            <motion.div
              className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-[#0a0a0a] border border-[#FFFF00]/25 rounded-2xl p-6 mx-4"
              initial={{ scale: 0.9, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.9, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-6">
                <h3
                  className="text-xl font-bold uppercase tracking-widest"
                  style={{ color: "#FFFF00" }}
                >
                  {editTarget ? `Edit — ${editTarget.brandName}` : "Add Vendor Directly"}
                </h3>
                <button
                  onClick={() => { setFormOpen(false); setEditTarget(null); }}
                  className="text-gray-500 hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <form onSubmit={handleAddVendor} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                      Brand Name
                    </label>
                    <input
                      name="brandName"
                      value={form.brandName}
                      onChange={handleChange}
                      placeholder="Suya Spot Lagos"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                      Owner Name
                    </label>
                    <input
                      name="ownerName"
                      value={form.ownerName}
                      onChange={handleChange}
                      placeholder="Full name"
                      className={inputCls}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                      Email
                    </label>
                    <input
                      name="email"
                      type="email"
                      value={form.email}
                      onChange={handleChange}
                      placeholder="you@example.com"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                      Phone
                    </label>
                    <input
                      name="phone"
                      type="tel"
                      value={form.phone}
                      onChange={handleChange}
                      placeholder="+234 800 000 0000"
                      className={inputCls}
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Instagram
                  </label>
                  <input
                    name="instagram"
                    value={form.instagram}
                    onChange={handleChange}
                    placeholder="@yourbrand"
                    className={inputCls}
                  />
                </div>
                {/* Multi-select categories */}
                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Food Categories{" "}
                    <span className="text-gray-700 normal-case">
                      (select up to 3)
                    </span>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {FOOD_CATEGORIES.map((cat) => {
                      const sel = form.categories.includes(cat);
                      const atMax = form.categories.length >= 3 && !sel;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => {
                            if (cat === "Other") {
                              setShowOtherInput((prev) => !prev);
                              setEventInput("");
                            } else {
                              toggleFormCategory(cat);
                            }
                          }}
                          disabled={cat !== "Other" && atMax}
                          className="flex items-center gap-1 px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wide border transition-all"
                          style={{
                            borderColor: sel
                              ? "#FFFF00"
                              : "rgba(255,255,255,0.1)",
                            color: sel
                              ? "#FFFF00"
                              : atMax && cat !== "Other"
                                ? "rgba(255,255,255,0.2)"
                                : "rgba(255,255,255,0.45)",
                            background: sel
                              ? "rgba(255,255,0,0.08)"
                              : "transparent",
                          }}
                        >
                          {sel && <Check className="w-2.5 h-2.5" />}
                          {cat}
                        </button>
                      );
                    })}
                  </div>
                  {showOtherInput && (
                    <div className="flex gap-2 mt-2">
                      <input
                        autoFocus
                        value={eventInput}
                        onChange={(e) => setEventInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            const val = eventInput.trim();
                            if (val) toggleFormCategory(val);
                            setEventInput("");
                            setShowOtherInput(false);
                          }
                          if (e.key === "Escape") {
                            setShowOtherInput(false);
                            setEventInput("");
                          }
                        }}
                        placeholder="Enter food category"
                        className={`${inputCls} flex-1`}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const val = eventInput.trim();
                          if (val) toggleFormCategory(val);
                          setEventInput("");
                          setShowOtherInput(false);
                        }}
                        className="px-3 py-2.5 rounded-lg border border-white/10 text-gray-400 hover:text-white hover:border-white/25 text-xs font-bold uppercase tracking-wide transition-all flex-shrink-0"
                      >
                        + Add
                      </button>
                    </div>
                  )}
                  {form.categories.filter((c) => !FOOD_CATEGORIES.includes(c)).length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {form.categories
                        .filter((c) => !FOOD_CATEGORIES.includes(c))
                        .map((cat) => (
                          <span
                            key={cat}
                            className="flex items-center gap-1 text-[10px] px-2.5 py-1 rounded-full border font-bold uppercase tracking-wide"
                            style={{ borderColor: "#FFFF00", color: "#FFFF00", background: "rgba(255,255,0,0.08)" }}
                          >
                            <Check className="w-2.5 h-2.5" />
                            {cat}
                            <button
                              type="button"
                              onClick={() => toggleFormCategory(cat)}
                              className="ml-0.5 text-[#FFFF00] hover:text-[#FF3333] transition-colors"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                    </div>
                  )}
                  <p className="text-gray-700 text-xs mt-1">
                    {form.categories.length}/3 selected
                  </p>
                </div>
                {/* Events */}
                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Events
                  </label>
                  <select
                    className={`${inputCls} cursor-pointer`}
                    value=""
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val) addFormEvent(val);
                      e.target.value = "";
                    }}
                  >
                    <option value="">— Select an event —</option>
                    {allEvents.map((ev) => (
                      <option
                        key={ev.id}
                        value={ev.title}
                        disabled={form.events.includes(ev.title)}
                      >
                        {ev.title}
                        {form.events.includes(ev.title) ? " ✓" : ""}
                      </option>
                    ))}
                  </select>
                  {form.events.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {form.events.map((ev) => (
                        <span
                          key={ev}
                          className="flex items-center gap-1 text-[10px] px-2 py-1 rounded border border-white/12 text-gray-400 uppercase tracking-wide"
                        >
                          {ev}
                          <button
                            type="button"
                            onClick={() => removeFormEvent(ev)}
                            className="text-gray-600 hover:text-[#FF3333] ml-0.5"
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Description
                  </label>
                  <textarea
                    name="description"
                    value={form.description}
                    onChange={handleChange}
                    rows={2}
                    placeholder="About the brand"
                    className={`${inputCls} resize-none`}
                  />
                </div>
                {/* ── Structured Menu ── */}
                <div className="space-y-3">
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest">
                    Menu{" "}
                    <span className="text-gray-700 normal-case">(optional)</span>
                  </label>

                  {form.menu.map((cat, ci) => (
                    <div
                      key={ci}
                      className="rounded-xl border border-white/8 bg-white/[0.015] p-4 space-y-3"
                    >
                      {/* Category name + remove */}
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={cat.name}
                          onChange={(e) =>
                            setForm((p) => ({
                              ...p,
                              menu: p.menu.map((c, i) =>
                                i === ci ? { ...c, name: e.target.value } : c,
                              ),
                            }))
                          }
                          placeholder="Category name (e.g. Starters, Mains, Drinks)"
                          className="flex-1 px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-white text-sm font-bold focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700"
                        />
                        {form.menu.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setForm((p) => ({
                                ...p,
                                menu: p.menu.filter((_, i) => i !== ci),
                              }))
                            }
                            className="w-8 h-8 rounded-lg border border-white/8 flex items-center justify-center text-gray-600 hover:text-[#FF3333] hover:border-red-400/25 transition-all flex-shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {/* Items */}
                      <div className="space-y-2 pl-1">
                        {cat.items.map((item, ii) => (
                          <div key={ii} className="flex items-center gap-2">
                            <input
                              type="text"
                              value={item.name}
                              onChange={(e) =>
                                setForm((p) => ({
                                  ...p,
                                  menu: p.menu.map((c, i) =>
                                    i !== ci
                                      ? c
                                      : {
                                          ...c,
                                          items: c.items.map((it, j) =>
                                            j === ii
                                              ? { ...it, name: e.target.value }
                                              : it,
                                          ),
                                        },
                                  ),
                                }))
                              }
                              placeholder="Item name"
                              className="flex-1 px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700"
                            />
                            <div className="relative flex-shrink-0">
                              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600 text-sm pointer-events-none">
                                ₦
                              </span>
                              <input
                                type="text"
                                value={item.price}
                                onChange={(e) =>
                                  setForm((p) => ({
                                    ...p,
                                    menu: p.menu.map((c, i) =>
                                      i !== ci
                                        ? c
                                        : {
                                            ...c,
                                            items: c.items.map((it, j) =>
                                              j === ii
                                                ? { ...it, price: e.target.value }
                                                : it,
                                            ),
                                          },
                                    ),
                                  }))
                                }
                                placeholder="Price"
                                className="w-24 pl-7 pr-3 py-2 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700"
                              />
                            </div>
                            {cat.items.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setForm((p) => ({
                                    ...p,
                                    menu: p.menu.map((c, i) =>
                                      i !== ci
                                        ? c
                                        : {
                                            ...c,
                                            items: c.items.filter((_, j) => j !== ii),
                                          },
                                    ),
                                  }))
                                }
                                className="w-7 h-7 rounded-lg flex items-center justify-center text-gray-700 hover:text-[#FF3333] transition-all flex-shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Add item */}
                      <button
                        type="button"
                        onClick={() =>
                          setForm((p) => ({
                            ...p,
                            menu: p.menu.map((c, i) =>
                              i !== ci
                                ? c
                                : { ...c, items: [...c.items, { name: "", price: "" }] },
                            ),
                          }))
                        }
                        className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600 hover:text-[#FFFF00] transition-all ml-1"
                      >
                        <Plus className="w-3 h-3" /> Add item
                      </button>
                    </div>
                  ))}

                  {/* Add category */}
                  <button
                    type="button"
                    onClick={() =>
                      setForm((p) => ({
                        ...p,
                        menu: [
                          ...p.menu,
                          { name: "", items: [{ name: "", price: "" }] },
                        ],
                      }))
                    }
                    className="flex items-center gap-2 w-full px-4 py-3 rounded-xl border border-dashed border-white/15 text-gray-600 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all justify-center"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add New Category
                  </button>
                </div>

                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Main Picture{" "}
                    <span className="text-gray-700 normal-case">(shown on the vendor card — uses the logo if empty)</span>
                  </label>
                  <div className="w-48">
                    <ImageUpload
                      value={form.imageUrl}
                      onChange={(url) => setForm((p) => ({ ...p, imageUrl: url }))}
                      folder="vendors/photos"
                      hint="Food photo or brand image."
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Menu Pictures{" "}
                    <span className="text-gray-700 normal-case">(optional — shown on the site exactly as uploaded)</span>
                  </label>
                  <MultiImageUpload
                    value={form.menuImages}
                    onChange={(urls) => setForm((p) => ({ ...p, menuImages: urls }))}
                    folder="vendors/menus"
                    maxSide={MENU_MAX_SIDE}
                    addLabel="Add menu pictures"
                    hint="Photo or screenshot of the menu"
                    itemLabel="Menu page"
                  />
                </div>

                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Product Pictures{" "}
                    <span className="text-gray-700 normal-case">(optional)</span>
                  </label>
                  <MultiImageUpload
                    value={form.productImages}
                    onChange={(urls) => setForm((p) => ({ ...p, productImages: urls }))}
                    folder="vendors/products"
                    addLabel="Add product pictures"
                    hint="Photos of dishes or drinks"
                    itemLabel="Product picture"
                  />
                </div>

                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Brand Logo{" "}
                    <span className="text-gray-700 normal-case">(optional)</span>
                  </label>
                  <div className="w-32">
                    <ImageUpload
                      value={form.logoUrl}
                      onChange={(url) => setForm((p) => ({ ...p, logoUrl: url }))}
                      folder="vendors/logos"
                      square
                      hint="Square logo shown in the vendor strip."
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
                    Status
                  </label>
                  <select
                    name="status"
                    value={form.status}
                    onChange={handleChange}
                    className="w-full px-4 py-2.5 bg-[#0a0a0a] border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all cursor-pointer"
                  >
                    <option value="approved" className="bg-[#0a0a0a]">
                      Approved (show on site)
                    </option>
                    <option value="pending" className="bg-[#0a0a0a]">
                      Pending (review later)
                    </option>
                  </select>
                </div>
                <div className="flex gap-3 justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => setFormOpen(false)}
                    className="px-5 py-2.5 rounded-lg text-sm border border-white/10 text-gray-400"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-6 py-2.5 rounded-lg text-sm font-bold uppercase tracking-widest text-black flex items-center gap-2"
                    style={{
                      background: saving ? "rgba(255,255,0,0.5)" : "#FFFF00",
                    }}
                  >
                    {saving && (
                      <span className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                    )}
                    {saving ? "Saving…" : editTarget ? "Save Changes" : "Add Vendor"}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {exportOpen && (
        <VendorExportModal
          vendors={vendors}
          eventTitles={allEvents.map((e) => e.title)}
          initialStatus={activeTab === "reapplying" ? null : activeTab}
          initialEvents={eventFilter !== "all" ? [eventFilter] : []}
          onClose={() => setExportOpen(false)}
          onFixEvents={eventNamesToFix > 0 ? () => { setExportOpen(false); setFixEventsOpen(true); } : undefined}
        />
      )}

      {fixEventsOpen && (
        <VendorEventFixModal
          vendors={vendors}
          events={realEvents}
          onClose={() => setFixEventsOpen(false)}
          onSaved={(changes) => {
            const byId = new Map(changes.map((c) => [c.id, c.events]));
            setVendors((prev) => prev.map((v) => (byId.has(v.id!) ? { ...v, events: byId.get(v.id!)! } : v)));
            setFixEventsOpen(false);
          }}
        />
      )}

      {staffPassVendor && <StaffPassModal vendor={staffPassVendor} onClose={() => setStaffPassVendor(null)} />}

      {emailModal && (
        <VendorEmailModal
          mode={emailModal.mode}
          vendors={emailModal.vendors}
          eventFor={eventInfoFor}
          onRun={(choice, onProgress) => runVendorEmails(emailModal.mode, emailModal.vendors, choice, onProgress)}
          onClose={() => setEmailModal(null)}
        />
      )}

      {/* ── DELETE CONFIRM MODAL ── */}
      <AnimatePresence>
        {deleteTarget && (
          <motion.div
            className="fixed inset-0 z-[500] flex items-center justify-center px-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => setDeleteTarget(null)}
            />
            <motion.div
              className="relative w-full max-w-sm rounded-2xl border p-6 space-y-5"
              style={{ background: "#0a0a0a", borderColor: "rgba(255,51,51,0.35)" }}
              initial={{ scale: 0.94, y: 16 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.94, y: 16 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold uppercase tracking-widest text-red-500">
                  Delete Vendor
                </h2>
                <button onClick={() => setDeleteTarget(null)}>
                  <X className="w-4 h-4 text-gray-600 hover:text-white transition-colors" />
                </button>
              </div>

              <p className="text-gray-400 text-sm leading-relaxed">
                Delete{" "}
                <span className="text-white font-bold">{deleteTarget.brandName}</span>?
                This action{" "}
                <span className="text-red-400 font-bold">cannot be undone.</span>
              </p>

              <div className="flex gap-3">
                <button
                  onClick={() => setDeleteTarget(null)}
                  className="flex-1 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest border"
                  style={{ borderColor: "rgba(255,255,255,0.12)", color: "rgba(255,255,255,0.5)" }}
                >
                  Cancel
                </button>
                <button
                  onClick={confirmDelete}
                  disabled={deleting}
                  className="flex-1 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest disabled:opacity-50"
                  style={{ background: "#FF3333", color: "#fff" }}
                >
                  {deleting ? "Deleting…" : "Delete"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className="px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wide border transition-all"
      style={{
        borderColor: active ? "#FFFF00" : "rgba(255,255,255,0.1)",
        color: active ? "#FFFF00" : "rgba(255,255,255,0.45)",
        background: active ? "rgba(255,255,0,0.08)" : "transparent",
      }}
    >
      {label}
    </button>
  );
}

function PackageBadge() {
  return (
    <span
      className="text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full border"
      style={{ color: "#C084FC", borderColor: "rgba(192,132,252,0.35)" }}
    >
      {PACKAGE_LABELS.mini_market}
    </span>
  );
}

function VisibilityBadge({ live }: { live: boolean }) {
  return (
    <span
      className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full border"
      style={
        live
          ? { color: "#00FF41", borderColor: "rgba(0,255,65,0.3)" }
          : { color: "rgba(255,255,255,0.4)", borderColor: "rgba(255,255,255,0.12)" }
      }
    >
      {live ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
      {live ? "Live" : "Hidden"}
    </span>
  );
}

/** Re-sends the "selected" approval email; shows the result of the last attempt. */
function ResendEmailButton({
  status,
  onClick,
}: {
  status?: "sending" | "sent" | "failed";
  onClick: () => void;
}) {
  const color =
    status === "sent" ? "#00FF41" : status === "failed" ? "#FF3333" : "rgba(255,255,255,0.45)";
  return (
    <button
      onClick={onClick}
      disabled={status === "sending"}
      title="Re-send the approval email to this vendor"
      className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all border-white/10 hover:border-white/25 disabled:opacity-50"
      style={{ color }}
    >
      {status === "sending" ? (
        <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
      ) : status === "sent" ? (
        <Check className="w-3.5 h-3.5" />
      ) : (
        <Mail className="w-3.5 h-3.5" />
      )}
      {status === "sending"
        ? "Sending…"
        : status === "sent"
          ? "Sent"
          : status === "failed"
            ? "Failed — retry"
            : "Resend email"}
    </button>
  );
}

/** Switch that shows / hides an approved vendor on the public site. */
function PublishToggle({
  live,
  disabled,
  onToggle,
}: {
  live: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      role="switch"
      aria-checked={live}
      onClick={onToggle}
      disabled={disabled}
      title={live ? "Hide from public site" : "Publish to public site"}
      className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all disabled:opacity-50"
      style={{
        borderColor: live ? "rgba(0,255,65,0.4)" : "rgba(255,255,255,0.1)",
        color: live ? "#00FF41" : "rgba(255,255,255,0.45)",
      }}
    >
      <span
        className="relative w-7 h-4 rounded-full transition-colors"
        style={{ background: live ? "#00FF41" : "rgba(255,255,255,0.15)" }}
      >
        <span
          className="absolute top-0.5 w-3 h-3 rounded-full bg-black transition-all"
          style={{ left: live ? "14px" : "2px" }}
        />
      </span>
      On site
    </button>
  );
}

function DetailRow({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <span className="text-gray-600 mt-0.5 flex-shrink-0">{icon}</span>
      <div className="min-w-0">
        <p className="text-[10px] uppercase tracking-widest text-gray-600">
          {label}
        </p>
        <p className="text-gray-300 text-sm break-all">{value}</p>
      </div>
    </div>
  );
}
