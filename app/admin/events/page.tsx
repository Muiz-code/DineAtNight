"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Timestamp } from "firebase/firestore";
import {
  getAllEvents,
  getAllTickets,
  createEvent,
  updateEvent,
  archiveAndDeleteEvent,
  type DanEvent,
  type DanSponsor,
  type DanTicketType,
} from "@/lib/firestore";
import { storage } from "@/lib/firebase";
import { ref, uploadBytesResumable, getDownloadURL } from "firebase/storage";
import {
  Plus,
  Pencil,
  Trash2,
  X,
  AlertTriangle,
  Lock,
  UploadCloud,
  ChevronLeft,
  ChevronRight,
  Clock,
  CalendarDays,
  Ticket,
  DoorOpen,
  Sparkles,
  QrCode,
  Wand2,
  LayoutGrid,
  List as ListIcon,
  MapPin,
  EyeOff,
  Copy,
} from "lucide-react";
import { eventPhase } from "@/lib/eventDay";
import { eventChanges } from "@/lib/logChanges";
import { logAdminAction, currentAdmin } from "@/lib/adminLog";
import { toast } from "@/app/admin/_components/toastStore";
import ImageUpload from "@/app/_components/ImageUpload";
import VenueMapField from "@/app/admin/_components/VenueMapField";
import type { VenueLocation } from "@/lib/venueMap";
import EventQrModal from "@/app/admin/_components/EventQrModal";
import LogoEditor from "@/app/admin/_components/LogoEditor";
import { ageLimitLabel, parseAgeLimit } from "@/lib/ageLimits";
import { isStaffPass } from "@/lib/staffPassRules";
import { entryLabel, entryWindow, formatLagosMoment, isEntryTime, MAX_ENTRY_GRACE_MINUTES } from "@/lib/entryWindow";

const inputCls =
  "w-full px-4 py-3 bg-white/[0.04] border border-white/10 rounded-xl text-white text-sm [color-scheme:dark] hover:border-white/20 focus:outline-none focus:border-[#FFFF00]/70 focus:bg-white/[0.06] transition-all placeholder:text-gray-600";

/** The event form's tabs. Every tab stays in the form, so Save always sends all of it. */
type FormSection = "details" | "tickets" | "gate" | "extras";
const FORM_SECTIONS: { key: FormSection; label: string; short: string; icon: typeof Ticket }[] = [
  { key: "details", label: "Details", short: "Details", icon: CalendarDays },
  { key: "tickets", label: "Tickets", short: "Tickets", icon: Ticket },
  { key: "gate", label: "Gate entry", short: "Gate", icon: DoorOpen },
  { key: "extras", label: "Extras", short: "Extras", icon: Sparkles },
];

const STATUS_OPTIONS: { value: DanEvent["status"]; label: string; color: string; hint: string }[] = [
  { value: "draft", label: "Draft", color: "#AAAAAA", hint: "Not shown on the site and not on sale." },
  { value: "active", label: "Active", color: "#00FF41", hint: "Shown on the site, with tickets on sale." },
  { value: "ended", label: "Ended", color: "#FF3333", hint: "Not on sale. Mark it as a past event to show it under past events." },
];

const EMPTY_FORM = {
  title: "",
  date: "",
  time: "19:00",
  venue: "",
  venueAddress: "",
  venueLocation: null as VenueLocation | null,
  description: "",
  isPast: false,
  hidden: false,
  ticketPrice: 5000,
  totalTickets: 500,
  status: "draft" as DanEvent["status"],
  imageUrl: "",
  externalTicketUrl: "",
  minAge: "",
  maxAge: "",
  highlights: "",
  sponsors: [] as DanSponsor[],
  ticketTypes: [] as DanTicketType[],
  // Gate entry (only matters when a tier has entry times)
  graceEnabled: false,
  entryGraceMinutes: "15",
};

type FormState = typeof EMPTY_FORM;

type EventTab = "all" | "active" | "draft" | "ended";

const EVENT_TABS: { key: EventTab; label: string; accent: string }[] = [
  { key: "all", label: "All", accent: "#FFFF00" },
  { key: "active", label: "Active", accent: "#00FF41" },
  { key: "draft", label: "Draft", accent: "#888888" },
  { key: "ended", label: "Ended", accent: "#FF3333" },
];

/* Grid or list, remembered in this browser */
const VIEW_KEY = "dan.admin.eventsView";
type EventsView = "grid" | "list";
const viewListeners = new Set<() => void>();
const eventsView = {
  subscribe(cb: () => void) {
    viewListeners.add(cb);
    return () => {
      viewListeners.delete(cb);
    };
  },
  get(): EventsView {
    try {
      return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  },
  set(v: EventsView) {
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode: still switches for this visit below */
    }
    viewListeners.forEach((l) => l());
  },
};

export default function AdminEventsPage() {
  const [events, setEvents] = useState<DanEvent[]>([]);
  const [soldByEvent, setSoldByEvent] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [activeTab, setActiveTab] = useState<EventTab>("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DanEvent | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [ageError, setAgeError] = useState("");
  const [entryError, setEntryError] = useState("");
  const [section, setSection] = useState<FormSection>("details");
  const formRef = useRef<HTMLFormElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const sectionIndex = FORM_SECTIONS.findIndex((s) => s.key === section);
  const goSection = (step: number) => {
    const next = FORM_SECTIONS[sectionIndex + step];
    if (next) setSection(next.key);
  };
  // Each tab starts at its top
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [section]);
  // Create / Save stays off until the must-have details are filled in
  const missingInfo = (
    [
      [form.title, "event name"],
      [form.date, "date"],
      [form.time, "start time"],
      [form.venue, "venue"],
      [form.description, "description"],
    ] as const
  )
    .filter(([value]) => !value.trim())
    .map(([, label]) => label);
  const saveBlocked = missingInfo.length > 0;
  // A required field on another tab: open that tab, then let the browser point at the field
  const revealInvalid = (e: React.MouseEvent) => {
    const f = formRef.current;
    if (!f || f.checkValidity()) return;
    e.preventDefault();
    const bad = f.querySelector<HTMLElement>(":invalid");
    const key = bad?.closest<HTMLElement>("[data-section]")?.dataset.section as FormSection | undefined;
    if (key) setSection(key);
    setTimeout(() => f.reportValidity(), 60);
  };
  const setTier = (idx: number, patch: Partial<DanTicketType>) =>
    setForm((p) => {
      const types = [...p.ticketTypes];
      types[idx] = { ...types[idx], ...patch };
      return { ...p, ticketTypes: types };
    });
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [qrEvent, setQrEvent] = useState<DanEvent | null>(null);
  const [togglingPast, setTogglingPast] = useState<string | null>(null);
  const [revenueByEvent, setRevenueByEvent] = useState<Record<string, number>>(
    {},
  );
  // per-sponsor logo upload progress: index → 0-100 | "done" | "error"
  const [logoUploading, setLogoUploading] = useState<
    Record<number, number | "done" | "error">
  >({});

  // Sponsor logo editor (background removal, size, tile colour): index of the sponsor open in it
  const [logoEditIdx, setLogoEditIdx] = useState<number | null>(null);
  const uploadEditedLogo = async (png: Blob): Promise<string> => {
    const task = await uploadBytesResumable(ref(storage, `sponsors/${Date.now()}_edited.png`), png, { contentType: "image/png" });
    return getDownloadURL(task.ref);
  };

  const uploadSponsorLogo = (idx: number, file: File) => {
    const path = `sponsors/${Date.now()}_${file.name.replace(/\s+/g, "_")}`;
    const task = uploadBytesResumable(ref(storage, path), file);
    setLogoUploading((p) => ({ ...p, [idx]: 0 }));
    task.on(
      "state_changed",
      (snap) =>
        setLogoUploading((p) => ({
          ...p,
          [idx]: Math.round((snap.bytesTransferred / snap.totalBytes) * 100),
        })),
      (err) => {
        console.error("[admin/events] sponsor logo upload failed:", err);
        setLogoUploading((p) => ({ ...p, [idx]: "error" }));
        toast.error("The sponsor logo couldn't be uploaded. Please try again.");
      },
      async () => {
        const url = await getDownloadURL(task.snapshot.ref);
        setForm((p) => {
          const s = [...p.sponsors];
          s[idx] = { ...s[idx], logoUrl: url };
          return { ...p, sponsors: s };
        });
        setLogoUploading((p) => ({ ...p, [idx]: "done" }));
      },
    );
  };

  const load = async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const [evs, txs] = await Promise.all([getAllEvents(), getAllTickets()]);
      const counts: Record<string, number> = {};
      const revenue: Record<string, number> = {};
      for (const t of txs) {
        if (t.status !== "pending") {
          // Vendor staff passes don't use up the event's capacity (still in revenue)
          if (!isStaffPass(t)) counts[t.eventId] = (counts[t.eventId] ?? 0) + t.quantity;
          revenue[t.eventId] =
            (revenue[t.eventId] ?? 0) + (t.amount ?? 0) / 100;
        }
      }
      setEvents(evs);
      setSoldByEvent(counts);
      setRevenueByEvent(revenue);
    } catch (err) {
      console.error("[admin/events] load failed:", err);
      setLoadError(true);
      toast.error("Couldn't load events", { description: "Refresh the page. If it keeps happening, contact the site developer." });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setSection("details");
    setLogoUploading({});
    setModalOpen(true);
  };
  const openEdit = (ev: DanEvent) => {
    const d = ev.date?.toDate?.() ?? new Date();
    setEditing(ev);
    setForm({
      title: ev.title,
      date: d.toISOString().split("T")[0],
      time: d.toTimeString().slice(0, 5),
      venue: ev.venue,
      venueAddress: ev.venueAddress ?? "",
      venueLocation: ev.venueLocation ?? null,
      description: ev.description,
      isPast: ev.isPast,
      hidden: ev.hidden === true,
      ticketPrice: ev.ticketPrice,
      totalTickets: ev.totalTickets,
      status: ev.status,
      imageUrl: ev.imageUrl,
      externalTicketUrl: ev.externalTicketUrl ?? "",
      minAge: ev.minAge ? String(ev.minAge) : "",
      maxAge: ev.maxAge ? String(ev.maxAge) : "",
      highlights: (ev.highlights ?? []).join("\n"),
      sponsors: ev.sponsors ?? [],
      ticketTypes: ev.ticketTypes ?? [],
      graceEnabled: (ev.entryGraceMinutes ?? 0) > 0,
      entryGraceMinutes: String((ev.entryGraceMinutes ?? 0) > 0 ? ev.entryGraceMinutes : 15),
    });
    setEntryError("");
    setSection("details");
    setLogoUploading({});
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const ageLimit = parseAgeLimit(form.minAge, form.maxAge);
    if (typeof ageLimit === "string") {
      setAgeError(ageLimit);
      setSection("tickets");
      return;
    }
    setAgeError("");
    // Entry times: both or neither on each tier; grace minutes in range
    const halfSet = form.ticketTypes.find((t) => t.name.trim() && !!t.entryStart !== !!t.entryEnd);
    if (halfSet) {
      setEntryError(`Set both the entry start and end time for ${halfSet.name.trim()}, or clear both.`);
      setSection("gate");
      return;
    }
    const grace = Number(form.entryGraceMinutes);
    if (form.graceEnabled && (!Number.isInteger(grace) || grace < 1 || grace > MAX_ENTRY_GRACE_MINUTES)) {
      setEntryError(`Early-arrival grace must be a whole number of minutes from 1 to ${MAX_ENTRY_GRACE_MINUTES}.`);
      setSection("gate");
      return;
    }
    setEntryError("");
    setSaving(true);
    try {
      const dateTime = new Date(`${form.date}T${form.time}:00`);
      // Firestore rejects undefined, so optional fields are only included when set
      const validTicketTypes = form.ticketTypes
        .filter((t) => t.name.trim() && t.price > 0)
        .map((t) => ({
          name: t.name.trim(),
          price: t.price,
          ...(t.limit != null && { limit: t.limit }),
          ...(t.description?.trim() && { description: t.description.trim() }),
          ...(isEntryTime(t.entryStart) && isEntryTime(t.entryEnd) && { entryStart: t.entryStart, entryEnd: t.entryEnd }),
          ...(t.gatePrice != null && t.gatePrice > 0 && { gatePrice: t.gatePrice }),
        }));
      const hasTiers = validTicketTypes.length > 0;
      // Base price = lowest tier price (backward compat); falls back to manual entry
      const basePrice = hasTiers
        ? Math.min(...validTicketTypes.map((t) => t.price))
        : Number(form.ticketPrice);
      // Total = sum of all tier limits when tiers are active; otherwise manual entry
      const totalTickets = hasTiers
        ? validTicketTypes.reduce((sum, t) => sum + (t.limit ?? 0), 0) ||
          Number(form.totalTickets)
        : Number(form.totalTickets);

      const externalTicketUrl = form.externalTicketUrl?.trim() ?? "";
      const data = {
        title: form.title,
        edition: form.title,
        date: Timestamp.fromDate(dateTime),
        venue: form.venue,
        venueAddress: form.venueAddress.trim(),
        // null clears a map that was removed
        venueLocation: form.venueLocation ?? null,
        description: form.description,
        isPast: form.isPast,
        hidden: form.hidden,
        ticketPrice: basePrice,
        ticketTypes: validTicketTypes,
        totalTickets,
        status: form.status,
        imageUrl: form.imageUrl,
        ...(externalTicketUrl && { externalTicketUrl }),
        // null clears a previously set limit
        minAge: ageLimit.minAge ?? null,
        maxAge: ageLimit.maxAge ?? null,
        // null clears it; only stored as a number when grace is switched on
        entryGraceMinutes: form.graceEnabled ? grace : null,
        highlights: form.highlights
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        sponsors: form.sponsors.filter(
          (s) => s.name.trim() || s.logoUrl.trim(),
        ),
      };

      if (editing?.id) {
        // Always send the link on update: "" tells updateEvent to remove the stored value
        await updateEvent(editing.id, { ...data, externalTicketUrl });
        const changes = eventChanges(editing, { ...data, externalTicketUrl });
        await logAdminAction(
          "UPDATE_EVENT",
          `Updated event "${data.title}"${changes.length ? `: ${changes.map((c) => c.field).join(", ")}` : " (no changes)"}`,
          { type: "event", id: editing.id, name: data.title },
          changes,
        );
      } else {
        const newId = await createEvent(data);
        await logAdminAction("CREATE_EVENT", `Created event "${data.title}"`, {
          type: "event",
          id: newId,
          name: data.title,
        });
      }

      setModalOpen(false);
      toast.success(editing?.id ? "Event saved" : "Event created", { description: data.title });
      load();
    } catch (err) {
      console.error("[admin/events] save failed:", err);
      toast.error(editing?.id ? "Couldn't save the event. Please try again." : "Couldn't create the event. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    const ev = events.find((e) => e.id === id);
    if (!ev) return;
    // Archive instead of hard-delete: tickets (payment records) are kept intact
    const admin = currentAdmin();
    try {
      await archiveAndDeleteEvent(ev, ev.soldTickets ?? 0, revenueByEvent[id] ?? 0, admin.email, admin.name);
    } catch (err) {
      console.error("[admin/events] delete failed:", err);
      toast.error("Couldn't delete the event. Please try again.");
      return;
    }
    await logAdminAction("DELETE_EVENT", `Deleted event "${ev.title}"`, {
      type: "event",
      id,
      name: ev.title,
    });
    setDeleteConfirm(null);
    toast.success("Event deleted", { description: `${ev.title}. Its tickets are kept.` });
    load();
  };

  const togglePast = async (ev: DanEvent) => {
    if (!ev.id || togglingPast) return;
    setTogglingPast(ev.id);
    try {
      await updateEvent(ev.id, { isPast: !ev.isPast });
      await logAdminAction(
        "UPDATE_EVENT",
        `Marked event "${ev.title}" as ${!ev.isPast ? "past" : "upcoming"}`,
        { type: "event", id: ev.id, name: ev.title },
        [{ field: "Past", before: ev.isPast ? "Yes" : "No", after: !ev.isPast ? "Yes" : "No" }],
      );
      setEvents((prev) =>
        prev.map((e) => (e.id === ev.id ? { ...e, isPast: !ev.isPast } : e)),
      );
      toast.success(!ev.isPast ? "Marked as past" : "Marked as upcoming", { description: ev.title });
    } catch (err) {
      console.error("[admin/events] mark past/upcoming failed:", err);
      toast.error("Couldn't update the event. Please try again.");
    } finally {
      setTogglingPast(null);
    }
  };

  const statusColor = (s: string) =>
    s === "active" ? "#00FF41" : s === "ended" ? "#FF3333" : "#888";

  const tabCounts = {
    all: events.length,
    active: events.filter((e) => e.status === "active").length,
    draft: events.filter((e) => e.status === "draft").length,
    ended: events.filter((e) => e.status === "ended").length,
  };

  const filteredEvents =
    activeTab === "all" ? events : events.filter((e) => e.status === activeTab);
  const view = useSyncExternalStore(eventsView.subscribe, eventsView.get, () => "grid" as EventsView);

  return (
    <div className="w-full space-y-6">
      <div className="flex items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white uppercase tracking-widest">
            Events
          </h1>
          <p className="text-gray-600 text-sm mt-0.5">
            Manage past and upcoming events
          </p>
        </div>
        <motion.button
          onClick={openCreate}
          className="flex items-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 rounded-full text-xs sm:text-sm font-bold uppercase tracking-widest text-black flex-shrink-0"
          style={{
            background: "#FFFF00",
            boxShadow: "0 0 20px rgba(255,255,0,0.4)",
          }}
          whileHover={{ scale: 1.03 }}
          whileTap={{ scale: 0.97 }}
        >
          <Plus className="w-4 h-4" />
          <span className="hidden xs:inline">New Event</span>
          <span className="xs:hidden">New</span>
        </motion.button>
      </div>

      {/* Tabs — scrollable on mobile — and the grid / list switch */}
      <div className="flex items-center gap-3">
      <div className="overflow-x-auto -mx-4 sm:mx-0 px-4 sm:px-0 flex-1 min-w-0">
        <div className="flex gap-1 p-1 rounded-xl border border-white/8 bg-white/[0.02] w-fit min-w-max">
          {EVENT_TABS.map(({ key, label, accent }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                onClick={() => setActiveTab(key)}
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
                  {tabCounts[key]}
                </span>
                {active && (
                  <motion.span
                    layoutId="event-tab-underline"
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
        <div role="group" aria-label="Layout" className="flex gap-1 p-1 rounded-xl border border-white/8 bg-white/[0.02] flex-shrink-0">
          {([
            ["grid", LayoutGrid, "Grid"],
            ["list", ListIcon, "List"],
          ] as const).map(([key, Icon, label]) => (
            <button
              key={key}
              onClick={() => eventsView.set(key)}
              aria-pressed={view === key}
              aria-label={`${label} view`}
              title={`${label} view`}
              className={`w-9 h-9 rounded-lg flex items-center justify-center transition-all ${
                view === key ? "bg-[#FFFF00]/10 text-[#FFFF00]" : "text-gray-500 hover:text-white"
              }`}
            >
              <Icon className="w-4 h-4" />
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center h-48">
          <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
        </div>
      ) : loadError && events.length === 0 ? (
        <div className="text-center py-16 space-y-3">
          <p className="text-gray-500 text-sm">Events couldn&apos;t be loaded.</p>
          <button onClick={load} className="px-4 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
            Try again
          </button>
        </div>
      ) : filteredEvents.length === 0 ? (
        <div
          className="rounded-xl border border-dashed py-16 text-center"
          style={{ borderColor: "rgba(255,255,255,0.1)" }}
        >
          <p className="text-gray-600 text-sm">
            {activeTab === "all" ? "No events yet." : `No ${activeTab} events.`}
          </p>
          {activeTab === "all" && (
            <button
              onClick={openCreate}
              className="mt-4 text-[#FFFF00] text-sm underline"
            >
              Create your first event
            </button>
          )}
        </div>
      ) : (
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab + view}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className={view === "grid" ? "grid sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4" : "space-y-3"}
          >
            {filteredEvents.map((ev) => {
              const evDate = ev.date
                ?.toDate?.()
                ?.toLocaleString("en-GB", {
                  timeZone: "Africa/Lagos",
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                });
              const sold = soldByEvent[ev.id ?? ""] ?? 0;
              const remaining = Math.max(0, ev.totalTickets - sold);
              const pct =
                ev.totalTickets > 0
                  ? Math.min(100, Math.round((sold / ev.totalTickets) * 100))
                  : 0;
              const sc = statusColor(ev.status);
              const prices = ev.ticketTypes?.length ? ev.ticketTypes.map((t) => t.price).filter((p) => p > 0) : [ev.ticketPrice];
              const fromPrice = prices.length ? Math.min(...prices) : ev.ticketPrice;
              const live = !ev.isPast && ev.status === "active" && eventPhase(ev.date?.toMillis?.()) === "live";

              const image = (
                <div className="relative w-full h-full bg-white/[0.03] overflow-hidden">
                  {ev.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={ev.imageUrl} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center text-gray-700">
                      <CalendarDays className="w-7 h-7" />
                    </div>
                  )}
                </div>
              );
              const statusPill = (
                <span
                  className="text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full backdrop-blur-sm"
                  style={{ background: `${sc}22`, color: sc }}
                >
                  {ev.status}
                </span>
              );
              const chips = (
                <>
                  {live && (
                    <span className="inline-flex items-center gap-1.5 text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full bg-[#00FF41]/15 text-[#00FF41] backdrop-blur-sm">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#00FF41] animate-pulse" /> Happening now
                    </span>
                  )}
                  {ev.hidden && (
                    <span className="inline-flex items-center gap-1 text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full bg-[#C084FC]/15 text-[#C084FC] backdrop-blur-sm">
                      <EyeOff className="w-3 h-3" /> Test · hidden
                    </span>
                  )}
                  {ev.gateSalesOpen && !ev.isPast && (
                    <span className="text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full bg-[#FF9F1C]/15 text-[#FF9F1C] backdrop-blur-sm">
                      Door sales on
                    </span>
                  )}
                </>
              );
              const salesBar = (
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="text-white font-bold tabular-nums">
                      {sold}/{ev.totalTickets} <span className="text-gray-600 font-normal">sold</span>
                    </span>
                    <span className="text-gray-500 tabular-nums">{remaining} left</span>
                  </div>
                  <div className="h-1.5 bg-white/10 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${pct}%`, background: pct >= 90 ? "#FF3333" : "#FFFF00" }}
                    />
                  </div>
                </div>
              );
              const priceLabel = (
                <span className="text-white text-sm font-bold whitespace-nowrap">
                  {prices.length > 1 && <span className="text-gray-500 font-normal text-xs">From </span>}₦{fromPrice.toLocaleString()}
                </span>
              );
              const pastToggle = (
                <button
                  onClick={() => togglePast(ev)}
                  disabled={togglingPast === ev.id}
                  title={ev.isPast ? "Mark as upcoming" : "Mark as past"}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-bold uppercase tracking-widest transition-all"
                  style={{
                    borderColor: ev.isPast ? "rgba(255,51,51,0.4)" : "rgba(255,255,255,0.1)",
                    background: ev.isPast ? "rgba(255,51,51,0.1)" : "rgba(255,255,255,0.04)",
                    color: ev.isPast ? "#FF3333" : "rgba(255,255,255,0.4)",
                    opacity: togglingPast === ev.id ? 0.5 : 1,
                  }}
                >
                  {togglingPast === ev.id ? (
                    <span className="w-2.5 h-2.5 border border-current border-t-transparent rounded-full animate-spin inline-block" />
                  ) : (
                    <span
                      className="w-2 h-2 rounded-full inline-block"
                      style={{ background: ev.isPast ? "#FF3333" : "rgba(255,255,255,0.25)" }}
                    />
                  )}
                  {ev.isPast ? "Past" : "Upcoming"}
                </button>
              );
              const iconBtn =
                "w-9 h-9 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 transition-all";
              const actions = (
                <div className="flex items-center gap-2">
                  {!ev.isPast && (
                    <button
                      onClick={() => setQrEvent(ev)}
                      title="Door QR poster"
                      aria-label={`Door QR poster for ${ev.title}`}
                      className={`${iconBtn} hover:text-[#FFFF00] hover:border-[#FFFF00]/30`}
                    >
                      <QrCode className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    onClick={() => openEdit(ev)}
                    title="Edit"
                    aria-label={`Edit ${ev.title}`}
                    className={`${iconBtn} hover:text-white hover:border-white/30`}
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setDeleteConfirm(ev.id!)}
                    title="Delete"
                    aria-label={`Delete ${ev.title}`}
                    className={`${iconBtn} hover:text-[#FF3333] hover:border-[#FF3333]/30`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );

              if (view === "grid") {
                return (
                  <div
                    key={ev.id}
                    className="group rounded-2xl border border-white/[0.06] bg-[#0a0a0a] overflow-hidden flex flex-col hover:border-white/15 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => openEdit(ev)}
                      aria-label={`Edit ${ev.title}`}
                      className="relative aspect-[16/9] block w-full text-left"
                    >
                      {image}
                      <div className="absolute inset-0 bg-gradient-to-t from-[#0a0a0a] via-transparent to-black/40" />
                      <div className="absolute top-3 left-3 right-3 flex flex-wrap gap-1.5">
                        {statusPill}
                        {chips}
                      </div>
                    </button>
                    <div className="p-4 pt-3 flex-1 flex flex-col gap-3">
                      <div className="min-w-0">
                        {ev.edition && <p className="text-gray-600 text-[10px] uppercase tracking-widest">{ev.edition}</p>}
                        <h3 className="text-white font-bold text-base leading-snug line-clamp-2">{ev.title}</h3>
                        <p className="text-gray-500 text-xs mt-1">{evDate}</p>
                        {ev.venue && (
                          <p className="text-gray-500 text-xs mt-0.5 flex items-center gap-1 min-w-0">
                            <MapPin className="w-3 h-3 shrink-0" />
                            <span className="truncate">{ev.venue}</span>
                          </p>
                        )}
                      </div>
                      <div className="mt-auto space-y-3">
                        {salesBar}
                        <div className="flex items-center justify-between gap-2">
                          {priceLabel}
                          {pastToggle}
                        </div>
                      </div>
                    </div>
                    <div className="border-t border-white/[0.06] px-4 py-3 flex justify-end">{actions}</div>
                  </div>
                );
              }

              return (
                <div
                  key={ev.id}
                  className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-3 sm:p-4 flex items-start sm:items-center gap-3 sm:gap-5"
                >
                  <button
                    type="button"
                    onClick={() => openEdit(ev)}
                    aria-label={`Edit ${ev.title}`}
                    className="relative w-20 h-20 sm:w-32 sm:h-[4.5rem] rounded-lg overflow-hidden flex-shrink-0"
                  >
                    {image}
                  </button>
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {statusPill}
                      {chips}
                      {ev.edition && <span className="text-gray-600 text-xs">{ev.edition}</span>}
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-white font-bold text-base truncate">{ev.title}</h3>
                      <p className="text-gray-500 text-xs mt-0.5 truncate">
                        {evDate}
                        {ev.venue ? ` · ${ev.venue}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-4 max-w-md">
                      <div className="flex-1 min-w-0">{salesBar}</div>
                      {priceLabel}
                    </div>
                    {/* Phone: controls under the details */}
                    <div className="flex sm:hidden items-center justify-between gap-2 pt-1">
                      {pastToggle}
                      {actions}
                    </div>
                  </div>
                  <div className="hidden sm:flex flex-col items-end gap-2 flex-shrink-0">
                    {pastToggle}
                    {actions}
                  </div>
                </div>
              );
            })}
          </motion.div>
        </AnimatePresence>
      )}

      {/* Sponsor logo editor (opens over the event form) */}
      <AnimatePresence>
        {logoEditIdx !== null && form.sponsors[logoEditIdx] && (
          <LogoEditor
            sponsor={form.sponsors[logoEditIdx]}
            upload={uploadEditedLogo}
            onClose={() => setLogoEditIdx(null)}
            onSave={(sp) => {
              const idx = logoEditIdx;
              setForm((p) => {
                const s = [...p.sponsors];
                s[idx] = sp;
                return { ...p, sponsors: s };
              });
              setLogoEditIdx(null);
            }}
          />
        )}
      </AnimatePresence>

      {/* Door QR poster */}
      <AnimatePresence>
        {qrEvent && (
          <EventQrModal
            event={qrEvent}
            onClose={() => setQrEvent(null)}
            onChange={(ev) => setEvents((prev) => prev.map((e) => (e.id === ev.id ? ev : e)))}
          />
        )}
      </AnimatePresence>

      {/* Delete confirm */}
      <AnimatePresence>
        {deleteConfirm && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div
              className="absolute inset-0 bg-black/80"
              onClick={() => setDeleteConfirm(null)}
            />
            <motion.div
              className="relative z-10 bg-[#0a0a0a] border border-[#FF3333]/30 rounded-2xl p-7 max-w-sm w-full mx-4 text-center"
              initial={{ scale: 0.9 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.9 }}
            >
              <AlertTriangle
                className="w-10 h-10 mx-auto mb-4"
                style={{ color: "#FF3333" }}
              />
              <h3 className="text-white font-bold uppercase tracking-wide mb-2">
                Delete Event?
              </h3>
              <p className="text-gray-500 text-sm mb-6">
                This action cannot be undone. All data for this event will be
                lost.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => setDeleteConfirm(null)}
                  className="flex-1 py-2.5 rounded-full border border-white/15 text-gray-400 text-sm hover:text-white transition-all"
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleDelete(deleteConfirm)}
                  className="flex-1 py-2.5 rounded-full bg-[#FF3333] text-black text-sm font-bold hover:opacity-90 transition-all"
                >
                  Delete
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Create / Edit modal — four tabs, Save always at the bottom */}
      <AnimatePresence>
        {modalOpen && (
          <motion.div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div
              className="absolute inset-0 bg-black/85 backdrop-blur-sm"
              onClick={() => setModalOpen(false)}
            />
            <motion.div
              className="relative w-full sm:max-w-2xl bg-[#070707] border border-[#FFFF00]/20 sm:rounded-2xl rounded-t-3xl flex flex-col max-h-[93svh]"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 28, stiffness: 260 }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Corner decorations */}
              <span
                className="absolute top-0 left-0 w-8 h-8 z-10 pointer-events-none"
                style={{ borderTop: "2px solid #FFFF00", borderLeft: "2px solid #FFFF00" }}
              />
              <span
                className="absolute bottom-0 right-0 w-8 h-8 z-10 pointer-events-none"
                style={{ borderBottom: "2px solid #FFFF00", borderRight: "2px solid #FFFF00" }}
              />

              {/* Header: title + tabs */}
              <div className="flex-shrink-0 px-6 sm:px-8 pt-4 sm:pt-7 border-b border-white/8">
                <div className="sm:hidden flex justify-center pb-3">
                  <div className="w-10 h-1 bg-white/20 rounded-full" />
                </div>
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="text-xl font-bold uppercase tracking-widest" style={{ color: "#FFFF00" }}>
                      {editing ? "Edit Event" : "New Event"}
                    </h2>
                    <p className="text-gray-500 text-xs mt-1 truncate">
                      {editing ? form.title || "Untitled event" : "Fill in each tab, then create the event."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    aria-label="Close"
                    className="w-9 h-9 flex-shrink-0 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div role="tablist" aria-label="Event form sections" className="flex sm:gap-1 mt-5 -mx-2 sm:mx-0 -mb-px overflow-x-auto">
                  {FORM_SECTIONS.map((s, i) => {
                    const active = section === s.key;
                    const Icon = s.icon;
                    const flagged = (s.key === "tickets" && !!ageError) || (s.key === "gate" && !!entryError);
                    const count = s.key === "tickets" ? form.ticketTypes.length : s.key === "extras" ? form.sponsors.length : 0;
                    return (
                      <button
                        key={s.key}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setSection(s.key)}
                        className="relative flex items-center gap-1.5 sm:gap-2 px-2 sm:px-4 py-3 text-[10px] sm:text-xs font-bold uppercase tracking-wider sm:tracking-widest whitespace-nowrap transition-colors"
                        style={{ color: active ? "#FFFF00" : "rgba(255,255,255,0.45)" }}
                      >
                        <span
                          className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] border"
                          style={{
                            borderColor: active ? "#FFFF00" : "rgba(255,255,255,0.15)",
                            background: active ? "rgba(255,255,0,0.1)" : "transparent",
                          }}
                        >
                          {i + 1}
                        </span>
                        <Icon className="w-3.5 h-3.5 hidden sm:block" />
                        <span className="sm:hidden">{s.short}</span>
                        <span className="hidden sm:inline">{s.label}</span>
                        {count > 0 && <span className="hidden sm:inline text-[10px] opacity-60 tabular-nums">{count}</span>}
                        {flagged && <span className="w-1.5 h-1.5 rounded-full bg-[#FF3333]" aria-label="needs attention" />}
                        {active && (
                          <motion.span
                            layoutId="event-form-tab"
                            className="absolute left-2 right-2 bottom-0 h-0.5 rounded-full bg-[#FFFF00]"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <form ref={formRef} onSubmit={handleSave} className="flex flex-col min-h-0 flex-1">
                <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto px-6 sm:px-8 py-6">
                  {/* ── 1. Details ── */}
                  <div data-section="details" hidden={section !== "details"} className="space-y-5">
                    <Field label="Event name *" htmlFor="ev-title">
                      <input
                        id="ev-title"
                        required
                        value={form.title}
                        onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                        placeholder="Dine At Night — Edition 2"
                        className={inputCls}
                      />
                    </Field>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <Field label="Date *" htmlFor="ev-date">
                        <input
                          id="ev-date"
                          required
                          type="date"
                          value={form.date}
                          onChange={(e) => setForm((p) => ({ ...p, date: e.target.value }))}
                          className={inputCls}
                        />
                      </Field>
                      <Field label="Starts at *" htmlFor="ev-time">
                        <input
                          id="ev-time"
                          required
                          type="time"
                          value={form.time}
                          onChange={(e) => setForm((p) => ({ ...p, time: e.target.value }))}
                          className={inputCls}
                        />
                      </Field>
                    </div>

                    <Field label="Venue *" htmlFor="ev-venue">
                      <input
                        id="ev-venue"
                        required
                        value={form.venue}
                        onChange={(e) => setForm((p) => ({ ...p, venue: e.target.value }))}
                        placeholder="Eko Atlantic, Lagos"
                        className={inputCls}
                      />
                    </Field>

                    <VenueMapField
                      venue={form.venue}
                      address={form.venueAddress}
                      onAddress={(v) => setForm((p) => ({ ...p, venueAddress: v }))}
                      location={form.venueLocation}
                      onLocation={(v) => setForm((p) => ({ ...p, venueLocation: v }))}
                    />

                    <Field label="Description *" htmlFor="ev-description">
                      <textarea
                        id="ev-description"
                        required
                        rows={6}
                        value={form.description}
                        onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                        placeholder="What makes this edition special…"
                        className={`${inputCls} resize-y leading-relaxed`}
                      />
                    </Field>

                    <Field label="Cover image">
                      <ImageUpload
                        value={form.imageUrl}
                        onChange={(url) => setForm((p) => ({ ...p, imageUrl: url }))}
                        folder="events"
                        noCrop
                      />
                    </Field>

                    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
                      <p className="flex items-center gap-1.5 text-[11px] text-gray-400 uppercase tracking-widest">
                        Status {form.isPast && <Lock className="w-3 h-3 text-gray-500" />}
                      </p>
                      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Status">
                        {STATUS_OPTIONS.map((o) => {
                          const active = form.status === o.value;
                          return (
                            <button
                              key={o.value}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              disabled={form.isPast}
                              onClick={() => setForm((p) => ({ ...p, status: o.value }))}
                              className="py-2.5 rounded-lg border text-xs font-bold uppercase tracking-widest transition-all disabled:cursor-not-allowed"
                              style={{
                                borderColor: active ? o.color : "rgba(255,255,255,0.1)",
                                background: active ? `${o.color}14` : "transparent",
                                color: active ? o.color : "rgba(255,255,255,0.45)",
                                opacity: form.isPast && !active ? 0.4 : 1,
                              }}
                            >
                              {o.label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[11px] text-gray-500">
                        {STATUS_OPTIONS.find((o) => o.value === form.status)?.hint}
                      </p>
                      <label className="flex items-center gap-3 pt-3 border-t border-white/5 text-sm text-gray-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.isPast}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setForm((p) => ({
                              ...p,
                              isPast: checked,
                              ...(checked ? { status: "ended" as DanEvent["status"] } : {}),
                            }));
                          }}
                          className="w-4 h-4 accent-yellow-400"
                        />
                        <span>
                          Mark as past event
                          <span className="block text-[11px] text-gray-500">Shows it under past events on the site and locks the status to Ended.</span>
                        </span>
                      </label>
                      <label className="flex items-center gap-3 pt-3 border-t border-white/5 text-sm text-gray-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.hidden}
                          onChange={(e) => setForm((p) => ({ ...p, hidden: e.target.checked }))}
                          className="w-4 h-4 accent-yellow-400"
                        />
                        <span>
                          Hidden test event
                          <span className="block text-[11px] text-gray-500">
                            Never shown on the site. When Active it sells only through its private link and the door QR. Left out of
                            dashboard revenue, the Meta Pixel and the check-in partner.
                          </span>
                        </span>
                      </label>
                      {form.hidden && editing?.id && (
                        <button
                          type="button"
                          onClick={() => {
                            const link = `${window.location.origin}/event?buy=${editing.id}`;
                            navigator.clipboard.writeText(link).then(
                              () => toast.success("Private link copied", { description: "Share it only with your testers." }),
                              () => toast.error("Couldn't copy the link", { description: link }),
                            );
                          }}
                          className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[#C084FC] hover:text-white transition-colors"
                        >
                          <Copy className="w-3.5 h-3.5" /> Copy private ticket link
                        </button>
                      )}
                    </div>
                  </div>

                  {/* ── 2. Tickets ── */}
                  <div data-section="tickets" hidden={section !== "tickets"} className="space-y-6">
                    {(() => {
                      const hasTiers = form.ticketTypes.length > 0;
                      const autoTotal = form.ticketTypes.reduce((sum, t) => sum + (t.limit ?? 0), 0);
                      const autoPrice =
                        hasTiers && form.ticketTypes.some((t) => t.price > 0)
                          ? Math.min(...form.ticketTypes.filter((t) => t.price > 0).map((t) => t.price))
                          : form.ticketPrice;
                      return hasTiers ? (
                        <div className="grid grid-cols-2 gap-3">
                          <div className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
                            <p className="text-[11px] text-gray-500 uppercase tracking-widest">Tickets from</p>
                            <p className="text-white text-lg font-bold tabular-nums mt-0.5">₦{Number(autoPrice || 0).toLocaleString()}</p>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
                            <p className="text-[11px] text-gray-500 uppercase tracking-widest">Tickets in total</p>
                            <p className="text-white text-lg font-bold tabular-nums mt-0.5">
                              {autoTotal > 0 ? autoTotal.toLocaleString() : Number(form.totalTickets).toLocaleString()}
                            </p>
                          </div>
                          <p className="col-span-2 text-[11px] text-gray-500 -mt-1">Worked out from the ticket types below.</p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <Field label="Ticket price (₦)" htmlFor="ev-price">
                            <input
                              id="ev-price"
                              type="number"
                              min="0"
                              value={autoPrice}
                              onChange={(e) => setForm((p) => ({ ...p, ticketPrice: Number(e.target.value) }))}
                              className={inputCls}
                            />
                          </Field>
                          <Field label="Total tickets" htmlFor="ev-total">
                            <input
                              id="ev-total"
                              type="number"
                              min="1"
                              value={form.totalTickets}
                              onChange={(e) => setForm((p) => ({ ...p, totalTickets: Number(e.target.value) }))}
                              className={inputCls}
                            />
                          </Field>
                        </div>
                      );
                    })()}

                    {/* Ticket types */}
                    <div className="space-y-3">
                      <div className="flex items-end justify-between gap-3">
                        <div>
                          <p className="text-[11px] text-gray-400 uppercase tracking-widest">Ticket types</p>
                          <p className="text-[11px] text-gray-500 mt-1">Optional, e.g. Early Bird, VIP. Each has its own price and limit.</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setForm((p) => ({ ...p, ticketTypes: [...p.ticketTypes, { name: "", price: 0 }] }))}
                          className="flex items-center gap-1.5 px-3 py-2 rounded-full border border-[#FFFF00]/40 text-[#FFFF00] text-[11px] font-bold uppercase tracking-widest hover:border-[#FFFF00] transition-colors flex-shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" /> Add type
                        </button>
                      </div>

                      {form.ticketTypes.length === 0 && (
                        <p className="rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-xs text-gray-500">
                          No ticket types. The single price above applies to every ticket.
                        </p>
                      )}

                      {form.ticketTypes.map((tt, idx) => (
                        <div key={idx} className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-xs font-bold text-white truncate">
                              <span className="text-gray-500 font-normal mr-2 tabular-nums">{idx + 1}.</span>
                              {tt.name.trim() || "New ticket type"}
                            </p>
                            <div className="flex items-center gap-2 flex-shrink-0">
                              {entryLabel(tt) && (
                                <button
                                  type="button"
                                  onClick={() => setSection("gate")}
                                  className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white/5 text-[10px] text-gray-400 hover:text-white transition-colors"
                                  title="Change in Gate entry"
                                >
                                  <Clock className="w-3 h-3" /> Entry {entryLabel(tt)}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setForm((p) => ({ ...p, ticketTypes: p.ticketTypes.filter((_, i) => i !== idx) }))}
                                aria-label={`Remove ${tt.name.trim() || "this ticket type"}`}
                                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-500 hover:text-[#FF3333] hover:bg-[#FF3333]/10 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-[1.4fr_1fr_1fr] gap-3">
                            <Field label="Name" htmlFor={`tt-name-${idx}`} className="col-span-2 sm:col-span-1" small>
                              <input
                                id={`tt-name-${idx}`}
                                value={tt.name}
                                onChange={(e) => setTier(idx, { name: e.target.value })}
                                placeholder="e.g. VIP"
                                className={inputCls}
                              />
                            </Field>
                            <Field label="Price" htmlFor={`tt-price-${idx}`} small>
                              <div className="relative">
                                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">₦</span>
                                <input
                                  id={`tt-price-${idx}`}
                                  type="number"
                                  min="0"
                                  value={tt.price || ""}
                                  onChange={(e) => setTier(idx, { price: Number(e.target.value) })}
                                  placeholder="0"
                                  className={`${inputCls} pl-8`}
                                />
                              </div>
                            </Field>
                            <Field label="Limit" htmlFor={`tt-limit-${idx}`} small>
                              <input
                                id={`tt-limit-${idx}`}
                                type="number"
                                min="1"
                                value={tt.limit ?? ""}
                                onChange={(e) => setTier(idx, { limit: e.target.value === "" ? undefined : Number(e.target.value) })}
                                placeholder="Unlimited"
                                className={inputCls}
                              />
                            </Field>
                          </div>
                          {/* What this tier includes — shown under the tier at checkout */}
                          <Field label="What's included" htmlFor={`tt-desc-${idx}`} small>
                            <textarea
                              id={`tt-desc-${idx}`}
                              value={tt.description ?? ""}
                              onChange={(e) => setTier(idx, { description: e.target.value })}
                              rows={3}
                              placeholder={`Optional, one item per line, e.g.\nPriority entry\nReserved seating`}
                              className={`${inputCls} resize-y text-xs leading-relaxed`}
                            />
                          </Field>
                        </div>
                      ))}
                    </div>

                    {/* Age limit */}
                    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
                      <div>
                        <p className="text-[11px] text-gray-400 uppercase tracking-widest">Age limit</p>
                        <p className="text-[11px] text-gray-500 mt-1">Optional. Buyers must confirm it at checkout.</p>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <input
                          type="number"
                          min="1"
                          max="120"
                          value={form.minAge}
                          onChange={(e) => setForm((p) => ({ ...p, minAge: e.target.value }))}
                          placeholder="Minimum, e.g. 18"
                          aria-label="Minimum age"
                          className={inputCls}
                        />
                        <input
                          type="number"
                          min="1"
                          max="120"
                          value={form.maxAge}
                          onChange={(e) => setForm((p) => ({ ...p, maxAge: e.target.value }))}
                          placeholder="Maximum (optional)"
                          aria-label="Maximum age"
                          className={inputCls}
                        />
                      </div>
                      {ageError ? (
                        <p className="text-[#FF3333] text-xs">{ageError}</p>
                      ) : (
                        ageLimitLabel({ minAge: Number(form.minAge) || null, maxAge: Number(form.maxAge) || null }) && (
                          <p className="text-gray-500 text-xs">
                            Checkout will show &ldquo;Age limit:{" "}
                            {ageLimitLabel({ minAge: Number(form.minAge) || null, maxAge: Number(form.maxAge) || null })}
                            &rdquo; and ask buyers to confirm it.
                          </p>
                        )
                      )}
                    </div>
                  </div>

                  {/* ── 3. Gate entry ── */}
                  <div data-section="gate" hidden={section !== "gate"} className="space-y-5">
                    <p className="text-xs text-gray-400 leading-relaxed">
                      Give a ticket type an entry time and the gate refuses it before that time and from its end time on. Buyers see
                      their entry time at checkout and on their ticket. Leave both empty to let a ticket in any time.
                    </p>
                    <p className="text-xs text-gray-400 leading-relaxed">
                      <strong className="text-gray-200">Door price:</strong> what a ticket costs when bought at the venue through the
                      door QR. Leave it empty to charge the online price. Door prices never show on the site, and only apply once you
                      switch on door sales (the QR button on the event).
                    </p>

                    {form.ticketTypes.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-xs text-gray-500">
                        Entry times are set per ticket type.{" "}
                        <button type="button" onClick={() => setSection("tickets")} className="text-[#FFFF00] hover:underline">
                          Add ticket types first
                        </button>
                        .
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {form.ticketTypes.map((tt, idx) => {
                          // Preview the exact window on the event date, so a past-midnight slot is obvious
                          const eventMs = form.date ? new Date(`${form.date}T${form.time || "00:00"}:00`).getTime() : NaN;
                          const w = entryWindow(eventMs, tt, form.graceEnabled ? Number(form.entryGraceMinutes) : 0);
                          return (
                            <div key={idx} className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
                              <p className="text-xs font-bold text-white">{tt.name.trim() || `Ticket type ${idx + 1}`}</p>
                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                <Field label="Entry from" htmlFor={`tt-from-${idx}`} small>
                                  <input
                                    id={`tt-from-${idx}`}
                                    type="time"
                                    value={tt.entryStart ?? ""}
                                    onChange={(e) => setTier(idx, { entryStart: e.target.value || undefined })}
                                    className={inputCls}
                                  />
                                </Field>
                                <Field label="Until" htmlFor={`tt-until-${idx}`} small>
                                  <input
                                    id={`tt-until-${idx}`}
                                    type="time"
                                    value={tt.entryEnd ?? ""}
                                    onChange={(e) => setTier(idx, { entryEnd: e.target.value || undefined })}
                                    className={inputCls}
                                  />
                                </Field>
                                <Field label="Door price" htmlFor={`tt-door-${idx}`} className="col-span-2 sm:col-span-1" small>
                                  <div className="relative">
                                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">₦</span>
                                    <input
                                      id={`tt-door-${idx}`}
                                      type="number"
                                      min="0"
                                      value={tt.gatePrice || ""}
                                      onChange={(e) => setTier(idx, { gatePrice: e.target.value === "" ? undefined : Number(e.target.value) })}
                                      placeholder={tt.price ? `Same: ${tt.price.toLocaleString()}` : "Same as online"}
                                      className={`${inputCls} pl-8`}
                                    />
                                  </div>
                                </Field>
                              </div>
                              {w ? (
                                <p className="flex items-start gap-1.5 text-[11px] text-gray-400">
                                  <Clock className="w-3.5 h-3.5 mt-px flex-shrink-0 text-[#FFFF00]/70" />
                                  Gate admits {formatLagosMoment(w.opensMs)} → {formatLagosMoment(w.endMs)} (Lagos time)
                                  {w.opensMs < w.startMs ? ", including early arrivals" : ""}.
                                </p>
                              ) : (
                                <p className="text-[11px] text-gray-500">No entry times: this ticket can enter any time.</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
                      <label className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-gray-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.graceEnabled}
                          onChange={(e) => setForm((p) => ({ ...p, graceEnabled: e.target.checked }))}
                          className="w-4 h-4 accent-[#FFFF00] cursor-pointer"
                        />
                        Let early arrivals in up to
                        <input
                          type="number"
                          min="1"
                          max={MAX_ENTRY_GRACE_MINUTES}
                          value={form.entryGraceMinutes}
                          disabled={!form.graceEnabled}
                          onChange={(e) => setForm((p) => ({ ...p, entryGraceMinutes: e.target.value }))}
                          aria-label="Early-arrival grace in minutes"
                          className="w-20 px-3 py-2 bg-white/[0.04] border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00]/70 disabled:opacity-40"
                        />
                        minutes before their entry time
                      </label>
                      <p className="text-gray-500 text-xs leading-relaxed pt-3 border-t border-white/5">
                        <strong className="text-gray-300">Override:</strong> admins, and the one gate agent you give override to on
                        the Check-in page, can <strong className="text-gray-300">Admit anyway</strong> outside a ticket&apos;s entry
                        time and extend a ticket type&apos;s entry time for everyone on the night.
                      </p>
                      {entryError && <p className="text-[#FF3333] text-xs">{entryError}</p>}
                    </div>
                  </div>

                  {/* ── 4. Extras ── */}
                  <div data-section="extras" hidden={section !== "extras"} className="space-y-6">
                    <Field label="Highlights" htmlFor="ev-highlights" hint="One per line. Shown as tags on the event.">
                      <textarea
                        id="ev-highlights"
                        rows={4}
                        value={form.highlights}
                        onChange={(e) => setForm((p) => ({ ...p, highlights: e.target.value }))}
                        placeholder={"50+ Vendors\nmusic\nBar Activations"}
                        className={`${inputCls} resize-y leading-relaxed`}
                      />
                    </Field>

                    {/* Sponsors */}
                    <div className="space-y-3">
                      <div className="flex items-end justify-between gap-3">
                        <p className="text-[11px] text-gray-400 uppercase tracking-widest">Sponsors &amp; partners</p>
                        <button
                          type="button"
                          onClick={() => setForm((p) => ({ ...p, sponsors: [...p.sponsors, { name: "", logoUrl: "" }] }))}
                          className="flex items-center gap-1.5 px-3 py-2 rounded-full border border-[#FFFF00]/40 text-[#FFFF00] text-[11px] font-bold uppercase tracking-widest hover:border-[#FFFF00] transition-colors flex-shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" /> Add sponsor
                        </button>
                      </div>
                      {form.sponsors.length === 0 && (
                        <p className="rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-xs text-gray-500">
                          No sponsors yet.
                        </p>
                      )}
                      {form.sponsors.map((sp, idx) => (
                        <div key={idx} className="flex gap-2 items-center rounded-xl border border-white/10 bg-white/[0.02] p-2 pl-3">
                          {/* Logo upload */}
                          <label
                            className="relative w-11 h-11 flex-shrink-0 rounded-lg border flex items-center justify-center cursor-pointer transition-all overflow-hidden"
                            style={{
                              borderColor:
                                logoUploading[idx] === "error" ? "#FF3333" : sp.logoUrl ? "rgba(255,255,0,0.3)" : "rgba(255,255,255,0.12)",
                              background: sp.logoBg === "light" ? "#f4f4ef" : "rgba(255,255,255,0.03)",
                            }}
                            title={sp.logoUrl ? "Change logo" : "Upload logo"}
                          >
                            {typeof logoUploading[idx] === "number" ? (
                              <span className="text-[10px] text-[#FFFF00] tabular-nums">{logoUploading[idx]}%</span>
                            ) : sp.logoUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={sp.logoUrl} alt="" className="w-8 h-8 object-contain" />
                            ) : (
                              <UploadCloud className="w-4 h-4 text-gray-500" />
                            )}
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              aria-label={sp.logoUrl ? "Change logo" : "Upload logo"}
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) uploadSponsorLogo(idx, f);
                                e.target.value = "";
                              }}
                            />
                          </label>
                          <div className="flex-1 min-w-0">
                            <input
                              value={sp.name}
                              onChange={(e) =>
                                setForm((p) => {
                                  const s = [...p.sponsors];
                                  s[idx] = { ...s[idx], name: e.target.value };
                                  return { ...p, sponsors: s };
                                })
                              }
                              placeholder="Sponsor name (e.g. FirstBank)"
                              aria-label="Sponsor name"
                              className={inputCls}
                            />
                            {logoUploading[idx] === "error" && (
                              <p className="text-[#FF3333] text-[11px] mt-1">The logo didn&apos;t upload. Tap the box to try again.</p>
                            )}
                          </div>
                          {/* Logo editor: background removal, size, tile colour */}
                          <button
                            type="button"
                            onClick={() => setLogoEditIdx(idx)}
                            disabled={!sp.logoUrl || typeof logoUploading[idx] === "number"}
                            title={sp.logoUrl ? "Edit logo: remove background, size, tile colour" : "Upload a logo first"}
                            aria-label={`Edit logo for ${sp.name.trim() || "this sponsor"}`}
                            className="w-9 h-9 rounded-lg border border-white/10 flex items-center justify-center text-gray-400 hover:text-[#FFFF00] hover:border-[#FFFF00]/30 transition-colors flex-shrink-0 disabled:opacity-30"
                          >
                            <Wand2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setForm((p) => ({ ...p, sponsors: p.sponsors.filter((_, i) => i !== idx) }))}
                            aria-label={`Remove ${sp.name.trim() || "sponsor"}`}
                            className="w-9 h-9 rounded-lg flex items-center justify-center text-gray-500 hover:text-[#FF3333] hover:bg-[#FF3333]/10 transition-colors flex-shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <Field
                      label="External ticket link"
                      htmlFor="ev-external"
                      hint="Optional. Saved only: the buy buttons use the site's own checkout."
                    >
                      <input
                        id="ev-external"
                        type="url"
                        value={form.externalTicketUrl}
                        onChange={(e) => setForm((p) => ({ ...p, externalTicketUrl: e.target.value }))}
                        placeholder="https://paystack.com/buy/your-event"
                        className={inputCls}
                      />
                    </Field>
                  </div>
                </div>

                {/* Footer: Back / Next / Save — always visible */}
                <div className="flex-shrink-0 px-6 sm:px-8 pt-3 pb-6 sm:pb-7 border-t border-white/8 space-y-2.5">
                  {saveBlocked && (
                    <p className="text-[11px] text-gray-500">
                      To {editing ? "save" : "create the event"}, fill in the{" "}
                      {missingInfo.length === 1
                        ? missingInfo[0]
                        : `${missingInfo.slice(0, -1).join(", ")} and ${missingInfo[missingInfo.length - 1]}`}{" "}
                      on the{" "}
                      <button type="button" onClick={() => setSection("details")} className="text-[#FFFF00] hover:underline">
                        Details
                      </button>{" "}
                      tab.
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => goSection(-1)}
                      disabled={sectionIndex === 0}
                      aria-label="Previous tab"
                      className="w-12 h-12 flex-shrink-0 rounded-full border border-white/15 flex items-center justify-center text-gray-300 hover:text-white hover:border-white/30 transition-all disabled:opacity-25 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    {sectionIndex < FORM_SECTIONS.length - 1 && (
                      <button
                        type="button"
                        onClick={() => goSection(1)}
                        className="h-12 px-5 flex-shrink-0 rounded-full border border-white/15 flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-gray-300 hover:text-white hover:border-white/30 transition-all"
                      >
                        Next <ChevronRight className="w-4 h-4" />
                      </button>
                    )}
                    <motion.button
                      type="submit"
                      disabled={saving || saveBlocked}
                      onClick={revealInvalid}
                      className="flex-1 h-12 rounded-full font-bold uppercase tracking-widest text-sm disabled:cursor-not-allowed"
                      style={{
                        background: saving ? "transparent" : "#FFFF00",
                        color: saving ? "#FFFF00" : "#000",
                        border: "2px solid #FFFF00",
                        boxShadow: saving ? "0 0 15px rgba(255,255,0,0.2)" : saveBlocked ? "none" : "0 0 25px rgba(255,255,0,0.4)",
                        opacity: saveBlocked && !saving ? 0.35 : 1,
                      }}
                      whileHover={!saving && !saveBlocked ? { scale: 1.01 } : {}}
                      whileTap={!saving && !saveBlocked ? { scale: 0.98 } : {}}
                    >
                      {saving ? (
                        <span className="flex items-center justify-center gap-3">
                          <span className="w-4 h-4 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
                          Saving…
                        </span>
                      ) : editing ? (
                        "Save Changes"
                      ) : (
                        "Create Event"
                      )}
                    </motion.button>
                  </div>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** A labelled form field: label on top, optional hint underneath. */
function Field({
  label,
  hint,
  htmlFor,
  className = "",
  small = false,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  className?: string;
  small?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={className}>
      <label
        htmlFor={htmlFor}
        className={`block uppercase tracking-widest mb-2 ${small ? "text-[10px] text-gray-500" : "text-[11px] text-gray-400"}`}
      >
        {label}
      </label>
      {children}
      {hint && <p className="text-[11px] text-gray-500 mt-1.5 leading-relaxed">{hint}</p>}
    </div>
  );
}
