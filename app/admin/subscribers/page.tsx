"use client";

import { useEffect, useMemo, useState } from "react";
import {
  collection, getDocs, orderBy, query, where,
  doc, deleteDoc, setDoc, serverTimestamp, Timestamp,
  type DocumentData,
} from "firebase/firestore";
import { db, getAuthClient } from "@/lib/firebase";
import { motion, AnimatePresence } from "framer-motion";
import {
  Copy, Download, Mail, Ticket, Trash2, Send,
  X, Link2, RotateCcw, Store, Eye, FileText, Search, Paperclip, CreditCard, PencilLine, Keyboard,
  UserPlus,
} from "lucide-react";
import * as XLSX from "xlsx";
import RichTextEditor from "@/app/admin/_components/RichTextEditor";
import EmailAttachmentPicker from "@/app/admin/_components/EmailAttachmentPicker";
import EmailPreviewModal, { type BroadcastPreviewInput } from "@/app/admin/_components/EmailPreviewModal";
import CampaignCounter, { type CampaignAction, type CampaignInfo } from "@/app/admin/_components/CampaignCounter";
import { formatBytes, type EmailAttachment } from "@/lib/emailAttachments";
import { MAX_COPY_RECIPIENTS, copyListProblem, parseCopyList } from "@/lib/emailCopies";
import { attachmentDownloadUrl, uploadEmailImage } from "@/lib/emailUploads";
import { estimateQueue, isActiveStatus, readProgress, type CampaignStatus } from "@/lib/newsletterQueue";
import { toast } from "@/app/admin/_components/toastStore";
import { matchesSearch, normalizeSearch } from "@/lib/emailListSearch";
import {
  TypedEmailsPanel, UnpaidCheckoutsPanel, matchesUnpaidFilter, parseTypedEmails,
  type UnpaidFilter, type UnpaidRow,
} from "@/app/admin/_components/FollowUpAudiences";

/** Column widths of the email and vendor lists on wider screens */
const EMAIL_COLS = "md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.4fr)_6.5rem_6rem_1.75rem]";
const VENDOR_COLS = "md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_9rem]";

/** Sent history in month groups ("December 2026"), newest first as given. */
function sentByMonth<T extends { sentAt?: { toDate?: () => Date } | null }>(items: T[]) {
  const groups: { key: string; label: string; items: T[] }[] = [];
  for (const item of items) {
    const d = item.sentAt?.toDate?.();
    const key = d ? `${d.getFullYear()}-${d.getMonth()}` : "unknown";
    const label = d ? d.toLocaleDateString("en-NG", { month: "long", year: "numeric" }) : "Date unknown";
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label, items: [item] });
  }
  return groups;
}

// ── Types ─────────────────────────────────────────────────────────────────────
interface SubscriberRow { id: string; email: string; subscribedAt?: string; source: "newsletter" }
interface TicketEmailRow { email: string; name: string; eventTitle: string; source: "ticket" }
interface VendorRow { id: string; email: string; brandName: string; ownerName: string; phone: string; source: "vendor" }
type EmailRow = SubscriberRow | TicketEmailRow;
type Tab = "all" | "newsletter" | "tickets" | "vendors" | "unpaid" | "sent";
/**
 * Who a send went to. Vendors are kept separate from the newsletter audience;
 * checkouts = people who didn't finish paying, typed = addresses typed in.
 */
type Audience = "subscribers" | "vendors" | "checkouts" | "typed";
const AUDIENCE_LABEL: Record<Audience, string> = {
  subscribers: "Newsletter",
  vendors: "Vendors",
  checkouts: "Didn't finish paying",
  typed: "Typed-in emails",
};
const readAudience = (v: unknown): Audience => (v === "vendors" || v === "checkouts" || v === "typed" ? v : "subscribers");
/** Only the list and vendors can be sent again to people who joined later */
const canResendTo = (a: Audience) => a === "subscribers" || a === "vendors";
/** "Use a template" choices for Didn't Finish Paying */
type FollowUp = "auto" | "ticket_checkout_reminder" | "ticket_payment_failed";

interface SentNewsletter {
  id: string;
  subject: string;
  /** Plain text. Older sends only have this; newer ones keep the plain-text version of bodyHtml here. */
  body: string;
  /** Rich text as sent (sanitized by the server). Absent on sends from before the editor. */
  bodyHtml?: string;
  attachments: EmailAttachment[];
  linkUrl?: string;
  linkLabel?: string;
  sentAt: Timestamp;
  recipientCount: number;
  /** Older sends: who got it. Queued campaigns: everyone it's for (sent or still queued). */
  recipients: string[];
  /** False when a campaign's recipients couldn't be loaded (Resend to new is then held back) */
  recipientsLoaded: boolean;
  /** "Send a copy to" addresses that got a copy (not on the list; never resent) */
  copiedTo?: string[];
  audience: Audience;
  /**
   * Queued campaigns (sent by the server, lib/newsletterSender.ts) — absent on
   * older sends, which the page sent itself and saved here.
   */
  campaign?: CampaignInfo;
  /** "Resend to new": the Sent item this went out again for */
  resendOf?: string;
}

/** What the page sends to the newsletter routes, apart from the recipients */
interface SendPayload {
  subject: string;
  bodyHtml?: string;
  body?: string;
  linkUrl?: string;
  linkLabel?: string;
  audience: Audience;
  attachments: EmailAttachment[];
}

type ApiResult = { ok: boolean; error?: string; message?: string; status?: CampaignStatus | null };

/** Calls an admin route with JSON. Never throws: failures come back as a plain-language `error`. */
async function callApi(url: string, method: "GET" | "POST" | "DELETE", body?: object): Promise<ApiResult & Record<string, unknown>> {
  try {
    const res = await fetch(url, {
      method,
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    // A crashed or timed-out route replies with an HTML error page, not JSON
    const data = await res.json().catch(() => null);
    if (!data) {
      console.error(`[subscribers] ${url} returned no JSON, status`, res.status);
      return { ok: false, error: "Something went wrong. Refresh the page — the Sent tab shows what was sent." };
    }
    return data.ok ? data : { ok: false, error: (data.error as string) ?? "That didn't work. Please try again." };
  } catch {
    return { ok: false, error: "Network error. Refresh the page — the Sent tab shows what was sent." };
  }
}

/** A `newsletters` doc as a Sent item */
function toSentItem(id: string, data: DocumentData): SentNewsletter {
  const isCampaign = data.campaign === true;
  const progress = readProgress(data.progress);
  return {
    id,
    subject: data.subject,
    body: data.body ?? "",
    bodyHtml: typeof data.bodyHtml === "string" && data.bodyHtml ? data.bodyHtml : undefined,
    attachments: Array.isArray(data.attachments) ? data.attachments : [],
    linkUrl: data.linkUrl,
    linkLabel: data.linkLabel,
    sentAt: data.sentAt,
    recipientCount: isCampaign ? progress.sent : data.recipientCount ?? 0,
    recipients: isCampaign ? [] : data.recipients ?? [],
    recipientsLoaded: !isCampaign,
    copiedTo: Array.isArray(data.copiedTo) && data.copiedTo.length ? data.copiedTo : undefined,
    audience: readAudience(data.audience),
    resendOf: typeof data.resendOf === "string" ? data.resendOf : undefined,
    campaign: isCampaign
      ? {
          status: (["sending", "scheduled", "paused", "cancelled", "done"] as const).includes(data.status) ? data.status : "scheduled",
          progress,
          lastError: typeof data.lastError === "string" ? data.lastError : "",
          nextRunAt: typeof data.nextRunAt === "number" ? data.nextRunAt : null,
          createdAtMs: typeof data.createdAtMs === "number" ? data.createdAtMs : 0,
          leaseUntil: typeof data.leaseUntil === "number" ? data.leaseUntil : 0,
        }
      : undefined,
  };
}

/** Sent history, with each queued campaign's recipients (stored in chunks) for "Resend to new" */
async function loadSent(): Promise<SentNewsletter[] | null> {
  const snap = await getDocs(query(collection(db, "newsletters"), orderBy("sentAt", "desc"))).catch((err) => {
    console.error("[subscribers] failed to load sent history:", err);
    return null;
  });
  if (!snap) return null;
  const list = snap.docs.map((d) => toSentItem(d.id, d.data()));
  await Promise.all(
    list.filter((n) => n.campaign).map(async (n) => {
      try {
        const chunks = await getDocs(query(collection(db, "newsletter_recipients"), where("campaignId", "==", n.id)));
        n.recipients = chunks.docs
          .map((c) => c.data())
          .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
          .flatMap((c) => (Array.isArray(c.emails) ? (c.emails as string[]) : []));
        n.recipientsLoaded = true;
      } catch (err) {
        console.error(`[subscribers] couldn't load the recipients of ${n.id}:`, err);
      }
    }),
  );
  return list;
}

// ── Site pages the admin can link to ─────────────────────────────────────────
const SITE_LINKS = [
  { label: "Events",  path: "/event" },
  { label: "Vendors", path: "/vendors" },
  { label: "Gallery", path: "/gallery" },
  { label: "Shop",    path: "/shop" },
  { label: "About",   path: "/aboutUs" },
  { label: "Contact", path: "/contact" },
  { label: "Custom URL…", path: "__custom__" },
];

/** Toast heading after a Sent tab action on a queued campaign */
const CAMPAIGN_DONE: Record<CampaignAction, string> = {
  pause: "Sending paused",
  resume: "Sending resumed",
  cancel: "Remaining emails cancelled",
  "send-now": "Sending more now",
};

const inputCls = "w-full px-4 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://dineatnight.com").replace(/\/$/, "");

// ── Main page ─────────────────────────────────────────────────────────────────
export default function SubscribersPage() {
  const [rows, setRows]               = useState<EmailRow[]>([]);
  const [vendors, setVendors]         = useState<VendorRow[]>([]);
  const [sent, setSent]            = useState<SentNewsletter[]>([]);
  const [suppressed, setSuppressed]   = useState<Set<string>>(new Set());
  const [loading, setLoading]         = useState(true);
  const [loadError, setLoadError]     = useState(false);
  const [tab, setTab]                 = useState<Tab>("all");

  // delete
  const [deleting, setDeleting]         = useState<string | null>(null);
  const [deletingSent, setDeletingSent] = useState<string | null>(null);

  // search (current tab's list, Copy and Export only)
  const [search, setSearch] = useState("");

  // compose
  const [compose, setCompose]     = useState(false);
  const [subject, setSubject]     = useState("");
  const [bodyHtml, setBodyHtml]   = useState(""); // "" when the editor is empty
  const [editorKey, setEditorKey] = useState(0);  // bump to clear the editor
  const [attachments, setAttachments] = useState<EmailAttachment[]>([]);
  const [imageUploading, setImageUploading]   = useState(false);
  const [attachUploading, setAttachUploading] = useState(false);
  const [linkChoice, setLinkChoice] = useState(""); // path or "__custom__" or ""
  const [customUrl, setCustomUrl] = useState("");
  const [sending, setSending]     = useState(false);
  const [copyText, setCopyText]     = useState(""); // "Send a copy to" (lib/emailCopies.ts)

  // test send (one "[TEST]" copy) and preview
  const [testTo, setTestTo]         = useState("");
  const [testing, setTesting]       = useState(false);
  const [testError, setTestError]   = useState(""); // the test address needs fixing (inline)
  const [preview, setPreview]       = useState<{ email: BroadcastPreviewInput; attachments: EmailAttachment[] } | null>(null);

  // resend
  const [resendItem, setResendItem] = useState<SentNewsletter | null>(null);
  const [resending, setResending]   = useState(false);
  /** Why this can't be resent (stays in the modal); action results are toasts */
  const [resendNotice, setResendNotice] = useState("");

  // sent history expand
  /** The Sent item open in the preview (the email as sent, with its details) */
  const [sentPreviewId, setSentPreviewId] = useState<string | null>(null);
  const [confirmDeleteSent, setConfirmDeleteSent] = useState(false);

  // queued campaigns (lib/newsletterQueue.ts): today's allowance and Sent tab actions
  const [quota, setQuota]                 = useState<{ leftToday: number; perDay: number } | null>(null);
  const [now, setNow]                     = useState(0); // when the Sent list was loaded (ms)
  const [campaignBusy, setCampaignBusy]   = useState<string | null>(null);

  // Didn't Finish Paying (lib/unpaidCheckouts.ts) and Type Emails
  const [unpaid, setUnpaid]               = useState<{ rows: UnpaidRow[]; paystackChecked: boolean } | null>(null);
  const [unpaidLoading, setUnpaidLoading] = useState(false);
  const [unpaidError, setUnpaidError]     = useState("");
  const [unpaidPicked, setUnpaidPicked]   = useState<Set<string>>(new Set()); // lower-cased emails
  const [unpaidFilter, setUnpaidFilter]   = useState<UnpaidFilter>("all");
  const [typedText, setTypedText]         = useState("");
  /** "Add emails manually": the compose window with a box to type addresses into, whatever tab is open */
  const [manual, setManual]               = useState(false);
  const [composeMode, setComposeMode]     = useState<"template" | "write">("template");
  const [followUp, setFollowUp]           = useState<FollowUp>("auto");
  const [tplPreview, setTplPreview]       = useState<{ to: string; subject: string; html: string } | null>(null);
  const [tplBusy, setTplBusy]             = useState(false);

  useEffect(() => { fetchData(); loadUnpaid(); }, []);

  /** Who didn't finish paying; people already emailed start unticked */
  const loadUnpaid = async () => {
    setUnpaidLoading(true);
    setUnpaidError("");
    const data = await callApi("/api/admin/newsletter/checkouts", "GET");
    if (data.ok) {
      const rows = (data.rows as UnpaidRow[] | undefined) ?? [];
      setUnpaid({ rows, paystackChecked: data.paystackChecked === true });
      setUnpaidPicked(new Set(rows.filter((r) => !r.reminderSentAt).map((r) => r.email.toLowerCase())));
      if (data.paystackChecked !== true) setFollowUp((f) => (f === "auto" ? "ticket_checkout_reminder" : f));
    } else {
      console.error("[subscribers] couldn't load unfinished checkouts:", data.error);
      setUnpaidError(data.error ?? "Couldn't load who didn't finish paying. Please try again.");
    }
    setUnpaidLoading(false);
  };

  const loadQuota = async () => {
    const data = await callApi("/api/admin/newsletter/campaigns", "GET");
    const q = data.ok ? (data.quota as { leftToday: number; perDay: number } | undefined) : undefined;
    setQuota(q ? { leftToday: q.leftToday, perDay: q.perDay } : null);
  };

  /** Reloads the Sent tab (progress of queued campaigns) and today's allowance */
  const refreshSent = async () => {
    const [list] = await Promise.all([loadSent(), loadQuota()]);
    if (list) setSent(list);
    setNow(Date.now());
  };

  // While a campaign is going out on the server, keep its counter moving
  const sendingSomewhere = tab === "sent" && sent.some((n) => (n.campaign?.leaseUntil ?? 0) > now);
  useEffect(() => {
    if (!sendingSomewhere) return;
    const timer = setInterval(() => { refreshSent(); }, 15_000);
    return () => clearInterval(timer);
    // refreshSent only reads module-level loaders and state setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendingSomewhere]);

  // Test sends default to the signed-in admin
  useEffect(() => {
    const email = getAuthClient()?.currentUser?.email;
    if (email) setTestTo((prev) => prev || email);
  }, [compose]);

  const fetchData = async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const [subSnap, ticketSnap, sentList, suppressedSnap, vendorSnap] = await Promise.all([
        getDocs(query(collection(db, "subscribers"), orderBy("subscribedAt", "desc"))).catch(() => null),
        getDocs(collection(db, "tickets")),
        loadSent(),
        getDocs(collection(db, "suppressed_emails")).catch(() => null),
        getDocs(query(collection(db, "vendors"), where("status", "==", "approved"))).catch((err) => {
          console.error("[subscribers] failed to load approved vendors:", err);
          return null;
        }),
      ]);

      const suppressedSet = new Set<string>();
      suppressedSnap?.forEach((d) => suppressedSet.add(d.id.toLowerCase()));
      setSuppressed(suppressedSet);

      const subs: SubscriberRow[] = [];
      subSnap?.forEach((d) => {
        const data = d.data();
        const email = (data.email ?? d.id) as string;
        if (suppressedSet.has(email.toLowerCase())) return;
        subs.push({ id: d.id, email, subscribedAt: data.subscribedAt?.toDate?.()?.toLocaleDateString("en-NG") ?? "", source: "newsletter" });
      });

      const ticketEmails: TicketEmailRow[] = [];
      const seen = new Set<string>();
      ticketSnap.forEach((d) => {
        const data = d.data();
        if (data.status !== "paid" && data.status !== "confirmed") return;
        if (!data.email || seen.has(data.email.toLowerCase())) return;
        if (suppressedSet.has(data.email.toLowerCase())) return;
        seen.add(data.email.toLowerCase());
        ticketEmails.push({ email: data.email, name: data.name ?? "", eventTitle: data.eventTitle ?? "", source: "ticket" });
      });

      const vendorList: VendorRow[] = [];
      const seenVendor = new Set<string>();
      vendorSnap?.forEach((d) => {
        const data = d.data();
        const email = typeof data.email === "string" ? data.email.trim() : "";
        if (!email.includes("@")) return;
        const key = email.toLowerCase();
        if (seenVendor.has(key) || suppressedSet.has(key)) return;
        seenVendor.add(key);
        vendorList.push({ id: d.id, email, brandName: data.brandName ?? "", ownerName: data.ownerName ?? "", phone: data.phone ?? "", source: "vendor" });
      });
      vendorList.sort((a, b) => a.brandName.localeCompare(b.brandName));

      setRows([...subs, ...ticketEmails]);
      setVendors(vendorList);
      setSent(sentList ?? []);
      setNow(Date.now());
    } catch (err) {
      console.error("[subscribers] failed to load the email list:", err);
      setLoadError(true);
      toast.error("Couldn't load the email list", { description: "Refresh the page. If it keeps happening, contact the site developer." });
    } finally {
      setLoading(false);
    }
    loadQuota();
  };

  // ── Derived ───────────────────────────────────────────────────────────────
  const tabRows = rows.filter((r) => {
    if (tab === "newsletter") return r.source === "newsletter";
    if (tab === "tickets")    return r.source === "ticket";
    return true; // "all"
  });
  // Who the compose window sends to (manual entry wins over the tab)
  const isManual        = manual;
  const isVendorTab     = !manual && tab === "vendors";
  const isUnpaidTab     = !manual && tab === "unpaid";
  const vendorEmails    = vendors.map((v) => v.email);
  const unpaidRows      = unpaid?.rows ?? [];
  const unpaidShown     = unpaidRows.filter((r) => matchesUnpaidFilter(r, unpaidFilter) && matchesSearch(search, [r.email, r.name, r.ticketType ?? ""]));
  const unpaidSelected  = unpaidRows.filter((r) => unpaidPicked.has(r.email.toLowerCase()));
  const typed           = parseTypedEmails(typedText, suppressed);
  const templateMode    = isUnpaidTab && composeMode === "template";
  /** Everyone on the tab: who a newsletter goes to. The search never changes this (Didn't Finish Paying: who's ticked). */
  const audienceEmails  = isVendorTab ? vendorEmails
    : isUnpaidTab ? unpaidSelected.map((r) => r.email)
    : isManual ? typed.valid
    : Array.from(new Set(tabRows.map((r) => r.email)));
  // The search (lib/emailListSearch.ts) filters what's listed, copied and exported
  const searching       = normalizeSearch(search) !== "";
  const emailRows       = tabRows.filter((r) => matchesSearch(search, [r.email, r.source === "ticket" ? r.name : ""]));
  const vendorRows      = vendors.filter((v) => matchesSearch(search, [v.email, v.brandName, v.ownerName]));
  const uniqueEmails    = tab === "vendors" ? vendorRows.map((v) => v.email) : Array.from(new Set(emailRows.map((r) => r.email)));
  const newsletterRows  = rows.filter((r): r is SubscriberRow => r.source === "newsletter");
  const newsletterCount = newsletterRows.length;
  const ticketCount     = new Set(rows.filter((r) => r.source === "ticket").map((r) => r.email)).size;
  const composeAudience: Audience = isVendorTab ? "vendors" : isUnpaidTab ? "checkouts" : isManual ? "typed" : "subscribers";
  const peopleWord = (n: number) => (n === 1 ? "person" : "people");
  const closeCompose = () => { setCompose(false); setManual(false); };

  /** The original send and every "Resend to new" of it */
  const familyOf = (item: SentNewsletter) => {
    const root = item.resendOf ?? item.id;
    return { root, items: sent.filter((n) => n.id === root || n.resendOf === root) };
  };

  /**
   * Everyone currently in a send's audience who wasn't in the original send or
   * any resend of it (queued campaigns count everyone they're for, sent or not).
   * The server checks this again before queueing.
   */
  const newRecipientsFor = (item: SentNewsletter) => {
    const { items } = familyOf(item);
    if (!canResendTo(item.audience)) return [];
    if (items.some((n) => !n.recipientsLoaded)) return []; // couldn't load who it went to: don't guess
    const pool = item.audience === "vendors" ? vendorEmails : Array.from(new Set(rows.map((r) => r.email)));
    const originalSet = new Set(items.flatMap((n) => n.recipients).map((e) => e.toLowerCase()));
    return pool.filter((e) => !originalSet.has(e.toLowerCase()));
  };

  /** "Next run: 190 · about 2 days left" for every waiting campaign, oldest first */
  const estimates = estimateQueue(
    sent.flatMap((n) => n.campaign
      ? [{ id: n.id, createdAtMs: n.campaign.createdAtMs, active: isActiveStatus(n.campaign.status), remaining: n.campaign.progress.pending + n.campaign.progress.copiesPending }]
      : []),
    quota?.perDay ?? 0,
  );

  const resolvedLink = linkChoice === "__custom__" ? customUrl.trim() : linkChoice ? `${APP_URL}${linkChoice}` : "";
  const resolvedLabel = linkChoice === "__custom__" ? "Visit" : SITE_LINKS.find((l) => l.path === linkChoice)?.label ?? "";

  // ── Handlers ──────────────────────────────────────────────────────────────
  const handleCopy = async () => {
    if (uniqueEmails.length === 0) {
      toast.info(searching ? "No one matches the search, so there's nothing to copy." : "There are no emails to copy yet.");
      return;
    }
    try {
      await navigator.clipboard.writeText(uniqueEmails.join(", "));
      toast.success("Emails copied", { description: `${uniqueEmails.length} address${uniqueEmails.length === 1 ? "" : "es"} on your clipboard.` });
    } catch (err) {
      console.error("[subscribers] couldn't copy to the clipboard:", err);
      toast.error("Couldn't copy the emails", { description: "Your browser blocked it. Try Export instead." });
    }
  };

  const handleExport = () => {
    const count = tab === "vendors" ? vendorRows.length : emailRows.length;
    if (count === 0) {
      toast.info(searching ? "No one matches the search, so there's nothing to export." : "There are no emails to export yet.");
      return;
    }
    try {
      if (tab === "vendors") {
        const data = vendorRows.map((v) => ({ Email: v.email, Brand: v.brandName, Owner: v.ownerName, Phone: v.phone }));
        const ws = XLSX.utils.json_to_sheet(data);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Vendors");
        XLSX.writeFile(wb, `dan-emails-vendors-${new Date().toISOString().slice(0, 10)}.xlsx`);
      } else {
        const data = emailRows.map((r) => ({ Email: r.email, Source: r.source === "newsletter" ? "Newsletter" : "Ticket Buyer", Name: r.source === "ticket" ? r.name : "", Event: r.source === "ticket" ? r.eventTitle : "", "Subscribed At": r.source === "newsletter" ? r.subscribedAt : "" }));
        const ws = XLSX.utils.json_to_sheet(data);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Emails");
        XLSX.writeFile(wb, `dan-emails-${tab}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      }
      toast.success("Spreadsheet downloaded", { description: `${count} row${count === 1 ? "" : "s"}${searching ? " matching the search" : ""}.` });
    } catch (err) {
      console.error("[subscribers] export failed:", err);
      toast.error("Couldn't create the spreadsheet. Please try again.");
    }
  };

  const handleDelete = async (row: SubscriberRow) => {
    setDeleting(row.id);
    try {
      await deleteDoc(doc(db, "subscribers", row.id));
      setRows((prev) => prev.filter((r) => !(r.source === "newsletter" && (r as SubscriberRow).id === row.id)));
      toast.success("Subscriber deleted", { description: row.email });
    } catch (err) {
      console.error("[subscribers] couldn't delete subscriber:", err);
      toast.error("Couldn't delete this subscriber. Please try again.");
    } finally { setDeleting(null); }
  };

  const handleSuppress = async (email: string) => {
    setDeleting(email);
    try {
      await setDoc(doc(db, "suppressed_emails", email.toLowerCase()), { suppressedAt: serverTimestamp() });
      setSuppressed((prev) => new Set([...prev, email.toLowerCase()]));
      setRows((prev) => prev.filter((r) => r.email.toLowerCase() !== email.toLowerCase()));
      toast.success("Removed from the email list", { description: email });
    } catch (err) {
      console.error("[subscribers] couldn't remove email:", err);
      toast.error("Couldn't remove this email. Please try again.");
    } finally { setDeleting(null); }
  };


  const handleDeleteSent = async (item: SentNewsletter) => {
    setDeletingSent(item.id);
    try {
      if (item.campaign) {
        // Queued campaigns (and their recipient lists) are deleted by the server
        const data = await callApi(`/api/admin/newsletter/campaigns/${item.id}`, "DELETE");
        if (!data.ok) {
          toast.error(data.error ?? "This email couldn't be deleted.");
          return;
        }
      } else {
        await deleteDoc(doc(db, "newsletters", item.id));
      }
      setSent((prev) => prev.filter((n) => n.id !== item.id));
      if (sentPreviewId === item.id) setSentPreviewId(null);
      toast.success("Sent email deleted", { description: item.subject });
    } catch (err) {
      console.error("[subscribers] couldn't delete sent newsletter:", err);
      toast.error("This email couldn't be deleted. Please try again.");
    } finally { setDeletingSent(null); }
  };

  const hasBody     = bodyHtml !== "";
  const uploadsBusy = imageUploading || attachUploading;
  const copyList    = parseCopyList(templateMode ? "" : copyText, audienceEmails);
  const copyProblem = copyListProblem(copyList);
  const canSend     = templateMode ? audienceEmails.length > 0 : !!subject.trim() && hasBody && !uploadsBusy && !copyProblem;

  const composePayload = (): SendPayload => ({
    subject: subject.trim(),
    bodyHtml,
    linkUrl: resolvedLink || undefined,
    linkLabel: resolvedLabel || undefined,
    audience: composeAudience,
    attachments,
  });

  /** A Sent item as it was sent. Old items are plain text (`body`); the routes handle both. */
  const itemPayload = (item: SentNewsletter): SendPayload => ({
    subject: item.subject,
    ...(item.bodyHtml ? { bodyHtml: item.bodyHtml } : { body: item.body }),
    linkUrl: item.linkUrl || undefined,
    linkLabel: item.linkLabel || undefined,
    audience: item.audience,
    attachments: item.attachments,
  });

  /**
   * Queues the email on the server (lib/newsletterSender.ts), which sends
   * today's portion straight away — copies first, then the list — and the rest
   * on the following days. Shows e.g. "Sent 260 now · 280 scheduled for tomorrow."
   */
  const handleSend = async () => {
    if (!canSend) return;
    if (audienceEmails.length === 0) {
      toast.error(isVendorTab ? "There are no approved vendors to email yet." : isUnpaidTab ? "Tick at least one person to email." : isManual ? "Type at least one valid email address." : "There's no one to send to yet.");
      return;
    }
    setSending(true);
    const references = unpaidSelected.flatMap((r) => r.refs);
    const data = await callApi(
      "/api/admin/newsletter/campaigns",
      "POST",
      templateMode
        ? { audience: "checkouts", references, template: followUp }
        : {
            ...composePayload(),
            ...(isUnpaidTab ? { references } : { emails: audienceEmails }),
            copies: copyList.emails,
          },
    );
    if (data.ok) {
      if (!templateMode) {
        setSubject(""); setBodyHtml(""); setEditorKey((k) => k + 1); setAttachments([]); setCopyText("");
        setLinkChoice(""); setCustomUrl("");
      }
      setTestError("");
      closeCompose();
      if (isManual) setTypedText("");
      const message = data.message ?? "Queued. The Sent tab shows how it's going.";
      // Paused: queued, but the email service refused it; the message says what to do
      if (data.status === "paused") toast.error("Email queued but paused", { description: message });
      else toast.success(isVendorTab ? "Email sent to vendors" : isUnpaidTab || isManual ? "Email sent" : "Newsletter sent", { description: message });
    } else {
      toast.error("Email not sent", { description: data.error ?? "Failed to send." });
    }
    setSending(false);
    await refreshSent();
    if (isUnpaidTab && data.ok) await loadUnpaid();
  };

  /** "Use a template": the email the first ticked person would get (and, with testTo, a test copy) */
  const templateCall = async (testTo?: string) => {
    const first = unpaidSelected[0];
    if (!first) return { ok: false, error: "Tick at least one person first." } as Awaited<ReturnType<typeof callApi>>;
    return callApi("/api/admin/newsletter/checkouts/preview", "POST", { reference: first.refs[0], template: followUp, ...(testTo ? { testTo } : {}) });
  };
  const previewTemplate = async () => {
    setTplBusy(true);
    const data = await templateCall();
    setTplBusy(false);
    if (data.ok) setTplPreview({ to: String(data.to ?? ""), subject: String(data.subject ?? ""), html: String(data.html ?? "") });
    else toast.error("Preview not loaded", { description: data.error ?? "Please try again." });
  };

  const handleTestSend = async () => {
    const to = testTo.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      setTestError("Enter the email address to send the test to.");
      return;
    }
    setTesting(true);
    setTestError("");
    if (templateMode) {
      const data = await templateCall(to);
      if (data.ok) toast.success("Test email sent", { description: `Test sent to ${to}, with ${unpaidSelected[0]?.name ?? "the first person"}'s details.` });
      else toast.error("Test not sent", { description: data.error ?? "The test couldn't be sent." });
      setTesting(false);
      return;
    }
    const data = await callApi("/api/admin/newsletter", "POST", { ...composePayload(), emails: [to], test: true });
    const via = data.provider === "mailjet" ? " via Mailjet" : data.provider === "resend" ? " via Resend" : "";
    if (data.ok) toast.success("Test email sent", { description: `Test sent to ${to}${via}.` });
    else toast.error("Test not sent", { description: data.error ?? "The test couldn't be sent." });
    setTesting(false);
  };

  /** "Resend to new": a new queued campaign for the people who joined since */
  const handleResend = async () => {
    if (!resendItem) return;
    setResending(true);
    // Only send to emails NOT in the original send or its resends (same audience as the original)
    const newEmails = newRecipientsFor(resendItem);
    if (newEmails.length === 0) {
      setResendNotice("No new recipients since this newsletter was sent.");
      setResending(false);
      return;
    }
    const data = await callApi("/api/admin/newsletter/campaigns", "POST", {
      ...itemPayload(resendItem),
      emails: newEmails,
      resendOf: familyOf(resendItem).root,
    });
    if (data.ok) {
      toast.success("Resent to new recipients", { description: `${data.message ?? "Queued."} It's listed on the Sent tab as its own email.` });
      setResendItem(null);
      setResendNotice("");
    } else {
      toast.error("Resend not sent", { description: data.error ?? "Failed to send." });
    }
    setResending(false);
    await refreshSent();
  };

  /** Pause / Resume / Cancel remaining / Send more now on a queued campaign */
  const handleCampaignAction = async (item: SentNewsletter, action: CampaignAction) => {
    setCampaignBusy(item.id);
    const data = await callApi(`/api/admin/newsletter/campaigns/${item.id}`, "POST", { action });
    if (data.ok) toast.success(CAMPAIGN_DONE[action], { description: data.message ?? "Done." });
    else toast.error(data.error ?? "That didn't work.");
    setCampaignBusy(null);
    await refreshSent();
  };

  const openSentPreview = (id: string) => {
    setConfirmDeleteSent(false);
    setSentPreviewId(id);
  };
  const sentPreviewItem = sentPreviewId ? sent.find((n) => n.id === sentPreviewId) ?? null : null;
  // Kept stable so the preview isn't fetched again on every render
  const sentPreviewEmail = useMemo(() => (sentPreviewItem ? itemPayload(sentPreviewItem) : null), [sentPreviewItem]);

  /** The details beside a sent email's preview */
  const sentDetails = (item: SentNewsletter) => {
    const c = item.campaign;
    const sentAt = item.sentAt?.toDate?.();
    const newCount = newRecipientsFor(item).length;
    const total = c ? item.recipients.length || c.progress.total : item.recipientCount;
    const row = (label: string, value: React.ReactNode) => (
      <div className="flex gap-3 py-2.5">
        <dt className="w-20 shrink-0 text-[10px] uppercase tracking-widest text-gray-600 pt-0.5">{label}</dt>
        <dd className="flex-1 min-w-0 text-sm text-gray-200">{value}</dd>
      </div>
    );
    return (
      <div className="p-5 space-y-5">
        <dl className="divide-y divide-white/[0.06]">
          {row("Sent", sentAt ? sentAt.toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—")}
          {row("To", <>{item.audience === "vendors" ? "Approved vendors" : item.audience === "subscribers" ? "Newsletter list" : AUDIENCE_LABEL[item.audience]}{item.resendOf ? <span className="text-gray-500"> · people who joined later</span> : null}</>)}
          {row("Delivered", <span className="tabular-nums">{c && c.status !== "done" ? `${c.progress.sent.toLocaleString("en-NG")} of ${c.progress.total.toLocaleString("en-NG")}` : `${item.recipientCount.toLocaleString("en-NG")} people`}</span>)}
          {item.copiedTo?.length ? row("Copy to", <span className="break-all text-gray-300">{item.copiedTo.join(", ")}</span>) : null}
          {item.linkUrl ? row("Button", <><span className="text-[#FFFF00]">{item.linkLabel || "Link"}</span><span className="block text-xs text-gray-500 break-all">{item.linkUrl}</span></>) : null}
        </dl>

        {c && (
          <CampaignCounter
            info={c}
            estimate={estimates[item.id]}
            leftToday={quota?.leftToday ?? null}
            now={now}
            busy={campaignBusy === item.id}
            onAction={(action) => handleCampaignAction(item, action)}
          />
        )}

        {item.attachments.length > 0 && (
          <div className="space-y-2">
            <p className="text-[10px] uppercase tracking-widest text-gray-600">Attachments · {item.attachments.length}</p>
            <div className="flex flex-col gap-1.5">
              {item.attachments.map((a) => (
                <button
                  key={a.path}
                  type="button"
                  onClick={() => openAttachment(a)}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg bg-white/[0.04] text-xs text-gray-300 hover:text-[#FFFF00] transition-colors text-left"
                >
                  <FileText className="w-3.5 h-3.5 shrink-0 text-[#FFFF00]" />
                  <span className="flex-1 truncate">{a.filename}</span>
                  <span className="text-gray-600 shrink-0">{formatBytes(a.size)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <p className="text-[10px] uppercase tracking-widest text-gray-600">
            Recipients · {total.toLocaleString("en-NG")}{c ? " (sent or queued)" : ""}
          </p>
          {item.recipients.length > 0 ? (
            <div className="max-h-48 overflow-y-auto rounded-lg border border-white/[0.06] divide-y divide-white/[0.04]">
              {item.recipients.slice(0, 300).map((r) => (
                <p key={r} className="px-3 py-1.5 text-xs text-gray-400 truncate">{r}</p>
              ))}
              {item.recipients.length > 300 && <p className="px-3 py-1.5 text-xs text-gray-600">+{item.recipients.length - 300} more</p>}
            </div>
          ) : (
            <p className="text-xs text-gray-600">{item.recipientsLoaded ? "No list saved for this email." : "Couldn't load the list. Refresh the page to try again."}</p>
          )}
        </div>

        <div className="space-y-2 pt-1">
          {canResendTo(item.audience) && <button
            type="button"
            onClick={() => { setSentPreviewId(null); openResend(item); }}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#00FF41]/50 hover:text-white transition-all"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {newCount > 0 ? <>Send to <span className="text-[#00FF41]">{newCount.toLocaleString("en-NG")} new</span> {newCount === 1 ? "person" : "people"}</> : "Send to new people"}
          </button>}
          {confirmDeleteSent ? (
            <div className="flex items-center gap-2 rounded-lg border border-[#FF3333]/30 p-2">
              <p className="flex-1 text-xs text-gray-300 pl-1">Delete this from the history? The emails already sent aren&apos;t affected.</p>
              <button
                type="button"
                onClick={() => handleDeleteSent(item)}
                disabled={deletingSent === item.id}
                className="px-3 py-1.5 rounded-md bg-[#FF3333] text-white text-[11px] font-bold uppercase tracking-wider disabled:opacity-50"
              >
                {deletingSent === item.id ? "Deleting…" : "Delete"}
              </button>
              <button type="button" onClick={() => setConfirmDeleteSent(false)} className="px-2 py-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-400 hover:text-white">
                Keep
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDeleteSent(true)}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-gray-600 text-xs font-bold uppercase tracking-widest hover:text-[#FF3333] transition-all"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete from history
            </button>
          )}
        </div>
      </div>
    );
  };

  const openAttachment = async (a: EmailAttachment) => {
    // Open the tab during the click (popup blockers), then point it at the file
    const tab = window.open("about:blank", "_blank");
    try {
      const url = await attachmentDownloadUrl(a.path);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      }
    } catch (err) {
      tab?.close();
      console.error("[subscribers] couldn't open attachment:", err);
      toast.error(`"${a.filename}" couldn't be opened. It may have been deleted.`);
    }
  };

  const openResend = (item: SentNewsletter) => {
    const newCount = newRecipientsFor(item).length;
    setResendItem(item);
    const unknown = familyOf(item).items.some((n) => !n.recipientsLoaded);
    setResendNotice(unknown
      ? "Couldn't load who this was sent to, so it can't be resent yet. Refresh the page and try again."
      : newCount === 0 ? "No new recipients." : "");
  };

  const TABS: { key: Tab; label: string }[] = [
    { key: "all",        label: "All Emails" },
    { key: "newsletter", label: "Newsletter" },
    { key: "tickets",    label: "Ticket Buyers" },
    { key: "vendors",    label: `Approved Vendors (${vendors.length})` },
    { key: "unpaid",     label: `Didn't Finish Paying${unpaid ? ` (${unpaid.rows.length})` : ""}` },
    { key: "sent",     label: `Sent (${sent.length})` },
  ];

  return (
    <div className="w-full space-y-6">

      {/* ── Header ── */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold uppercase tracking-widest text-white">Email List</h1>
          <p className="text-gray-600 text-xs mt-1">{newsletterCount} newsletter · {ticketCount} ticket buyers · {vendors.length} approved vendors</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          {tab !== "sent" && tab !== "unpaid" && (
            <>
              <button onClick={handleCopy} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
                <Copy className="w-3.5 h-3.5" />Copy
              </button>
              <button onClick={handleExport} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
                <Download className="w-3.5 h-3.5" />Export
              </button>
            </>
          )}
          <button
            onClick={() => { setManual(true); setCompose(true); }}
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all"
          >
            <UserPlus className="w-3.5 h-3.5" />Add emails manually
          </button>
          <button
            onClick={() => { setManual(false); setCompose(true); }}
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[#FFFF00]/40 text-[#FFFF00] text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00] transition-all"
            style={{ boxShadow: "0 0 12px rgba(255,255,0,0.1)" }}
          >
            <Send className="w-3.5 h-3.5" />{tab === "vendors" ? "Email Vendors" : tab === "unpaid" ? `Email ${unpaidSelected.length} ${peopleWord(unpaidSelected.length)}` : "Send Newsletter"}
          </button>
        </div>
      </div>

      {/* ── Compose modal ── */}
      <AnimatePresence>
        {compose && (
          <motion.div className="fixed inset-0 z-[300] flex items-center justify-center px-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={sending ? undefined : () => closeCompose()} />
            <motion.div
              className="relative w-full max-w-2xl bg-[#050505] border border-[#FFFF00]/25 rounded-2xl p-6 space-y-4 max-h-[92vh] overflow-y-auto scrollbar-hide"
              style={{ boxShadow: "0 0 60px rgba(255,255,0,0.1)" }}
              initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold uppercase tracking-widest" style={{ color: "#FFFF00" }}>
                    {isVendorTab ? "Email Approved Vendors" : isUnpaidTab ? "Email People Who Didn't Pay" : isManual ? "Add Emails Manually" : "Send Newsletter"}
                  </h2>
                  <p className="text-gray-600 text-xs mt-0.5">
                    {isVendorTab
                      ? `Sending to ${audienceEmails.length} approved vendor${audienceEmails.length !== 1 ? "s" : ""}`
                      : isUnpaidTab || isManual
                        ? `Sending to ${audienceEmails.length} ${peopleWord(audienceEmails.length)}${isUnpaidTab ? " you ticked" : ""}`
                        : `Sending to ${audienceEmails.length} recipient${audienceEmails.length !== 1 ? "s" : ""} (${tab === "sent" ? "all" : tab})`}
                    {searching && tab !== "sent" && !isUnpaidTab && !isManual ? " · the search doesn't change who it goes to" : ""}
                  </p>
                </div>
                <button onClick={() => closeCompose()} disabled={sending} aria-label="Close" className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all disabled:opacity-30">
                  <X className="w-4 h-4" />
                </button>
              </div>

              {isManual && <TypedEmailsPanel text={typedText} onText={setTypedText} parsed={typed} />}

              {isUnpaidTab && (
                <div className="space-y-3">
                  <div className="inline-flex rounded-lg bg-white/5 p-1 gap-1">
                    {([["template", "Use a template", CreditCard], ["write", "Write my own", PencilLine]] as const).map(([key, label, Icon]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setComposeMode(key)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-all ${composeMode === key ? "bg-[#FFFF00] text-black" : "text-gray-400 hover:text-white"}`}
                      >
                        <Icon className="w-3.5 h-3.5" /> {label}
                      </button>
                    ))}
                  </div>
                  {templateMode && (
                    <div className="space-y-2">
                      {([
                        { key: "auto", title: "Matched to each person", note: "\"Payment didn't go through\" for people Paystack declined, the unfinished checkout reminder for everyone else.", off: !unpaid?.paystackChecked },
                        { key: "ticket_checkout_reminder", title: "Unfinished checkout reminder", note: "For everyone: \"You left your spot at Dine At Night\".", off: false },
                        { key: "ticket_payment_failed", title: "Payment didn't go through", note: "For everyone: says the payment was declined and how to pay by transfer.", off: false },
                      ] as const).map((o) => (
                        <label
                          key={o.key}
                          className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition-colors ${followUp === o.key ? "border-[#FFFF00]/50 bg-[#FFFF00]/[0.04]" : "border-white/10 hover:border-white/20"} ${o.off ? "opacity-40 pointer-events-none" : ""}`}
                        >
                          <input type="radio" name="follow-up" checked={followUp === o.key} onChange={() => setFollowUp(o.key)} className="mt-0.5 accent-[#FFFF00]" />
                          <span>
                            <span className="block text-sm text-white font-medium">{o.title}</span>
                            <span className="block text-xs text-gray-500 mt-0.5">{o.note}</span>
                          </span>
                        </label>
                      ))}
                      <p className="text-gray-600 text-xs">
                        Each person gets their own name, event and the tickets they picked, with a button to finish buying. Change the wording on{" "}
                        <a href="/admin/email-templates?email=ticket_checkout_reminder" target="_blank" className="text-[#FFFF00] underline underline-offset-2">Email Templates</a>.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {!templateMode && <>
              {/* Subject */}
              <div>
                <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">Subject *</label>
                <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={isVendorTab ? "e.g. Vendor setup times for Edition 3" : "e.g. Dine At Night — Edition 3 is here!"} className={inputCls} />
              </div>

              {/* Body */}
              <div>
                <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">Message *</label>
                <RichTextEditor
                  key={editorKey}
                  initialHtml={bodyHtml}
                  onChange={setBodyHtml}
                  uploadImage={uploadEmailImage}
                  onUploadingChange={setImageUploading}
                  placeholder={isVendorTab ? "Write your message to vendors here…" : isManual || isUnpaidTab ? "Write your message here…" : "Write your newsletter message here…"}
                />
                <p className="text-gray-700 text-xs mt-1">
                  Headings, lists, quotes, links and pictures (add, paste or drop them in) — styled with Dine At Night branding automatically. Click a picture to give it a description.
                </p>
              </div>

              {/* Attachments */}
              <div>
                <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5 flex items-center gap-1.5">
                  <Paperclip className="w-3 h-3" /> Attachments (optional)
                </label>
                <EmailAttachmentPicker value={attachments} onChange={setAttachments} onUploadingChange={setAttachUploading} disabled={sending} />
              </div>

              {/* Send a copy to (CC) */}
              <div>
                <label htmlFor="copy-to" className="text-[10px] text-gray-500 uppercase tracking-widest mb-1.5 flex items-center gap-1.5">
                  <Mail className="w-3 h-3" /> Send a copy to (optional)
                </label>
                <input
                  id="copy-to"
                  value={copyText}
                  onChange={(e) => setCopyText(e.target.value)}
                  placeholder="sponsor@brand.com, team@dineatnight.com"
                  disabled={sending}
                  className={inputCls}
                />
                {copyProblem ? (
                  <p className="text-[#FF3333] text-xs mt-1.5">{copyProblem}</p>
                ) : (
                  <p className="text-gray-600 text-xs mt-1.5">
                    {copyList.emails.length
                      ? `${copyList.emails.length} ${copyList.emails.length === 1 ? "person gets" : "people get"} one copy each. `
                      : ""}
                    Like CC, but each person gets their own copy, so nobody sees anyone else&apos;s address. Up to {MAX_COPY_RECIPIENTS}, separated by commas.
                  </p>
                )}
              </div>

              {/* Link picker */}
              <div>
                <label className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5 flex items-center gap-1.5">
                  <Link2 className="w-3 h-3" /> Page Link (optional)
                </label>
                <select
                  value={linkChoice}
                  onChange={(e) => { setLinkChoice(e.target.value); setCustomUrl(""); }}
                  className="w-full px-4 py-3 bg-[#0a0a0a] border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all cursor-pointer"
                >
                  <option value="">No link — just message</option>
                  {SITE_LINKS.map((l) => (
                    <option key={l.path} value={l.path}>{l.label}</option>
                  ))}
                </select>
                {linkChoice === "__custom__" && (
                  <input
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                    placeholder="https://..."
                    className={`${inputCls} mt-2`}
                  />
                )}
                {resolvedLink && (
                  <p className="text-[#FFFF00]/50 text-xs mt-1.5 flex items-center gap-1">
                    <Link2 className="w-3 h-3" />
                    Button: &quot;{resolvedLabel} →&quot; → {resolvedLink}
                  </p>
                )}
              </div>

              </>}

              {/* Preview + test */}
              <div className="rounded-xl border border-white/8 bg-white/2 p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => (templateMode ? previewTemplate() : setPreview({ email: composePayload(), attachments }))}
                    disabled={templateMode ? tplBusy || audienceEmails.length === 0 : !hasBody && !subject.trim()}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all disabled:opacity-30"
                  >
                    <Eye className="w-3.5 h-3.5" />Preview
                  </button>
                  <input
                    type="email"
                    value={testTo}
                    onChange={(e) => { setTestTo(e.target.value); setTestError(""); }}
                    placeholder="you@example.com"
                    aria-label="Send a test to"
                    className="flex-1 min-w-40 px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-white text-xs focus:outline-none focus:border-[#FFFF00] placeholder:text-gray-700"
                  />
                  <button
                    type="button"
                    onClick={handleTestSend}
                    disabled={testing || sending || !canSend}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all disabled:opacity-30"
                  >
                    {testing ? <span className="w-3.5 h-3.5 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    Send test
                  </button>
                </div>
                <p className="text-gray-700 text-xs">
                  {testError
                    ? <span style={{ color: "#FF3333" }}>{testError}</span>
                    : templateMode
                      ? `Preview and test use the first person you ticked${unpaidSelected[0] ? ` (${unpaidSelected[0].name !== "there" ? unpaidSelected[0].name : unpaidSelected[0].email})` : ""}. The test is marked [TEST].`
                      : "A test sends one copy, marked [TEST], with the attachments — check it in Gmail, Outlook or Apple Mail before sending to everyone."}
                </p>
              </div>

              <button
                onClick={handleSend}
                disabled={sending || !canSend || audienceEmails.length === 0}
                className="w-full py-3 rounded-full font-bold uppercase tracking-widest text-sm transition-all"
                style={{ background: sending || !canSend ? "transparent" : "#FFFF00", color: sending || !canSend ? "#FFFF00" : "#000", border: "2px solid #FFFF00", opacity: !canSend ? 0.4 : 1 }}
              >
                {sending ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
                    Sending today&apos;s emails…
                  </span>
                ) : uploadsBusy
                  ? "Waiting for uploads…"
                  : isUnpaidTab || isManual
                    ? `Send to ${audienceEmails.length} ${peopleWord(audienceEmails.length)} →`
                    : `Send to ${audienceEmails.length} ${isVendorTab ? "vendor" : "recipient"}${audienceEmails.length !== 1 ? "s" : ""} →`}
              </button>
              <p className="text-gray-600 text-xs text-center">
                {sending
                  ? "This can take a few minutes, longer with attachments. Keep this page open until it finishes."
                  : <>Up to {quota && quota.perDay > 0 ? quota.perDay.toLocaleString("en-NG") : "260"} emails go out a day (the free email plans&apos; limit). &quot;Send a copy to&quot; goes first; whoever doesn&apos;t fit today is sent automatically the next morning. Follow it on the Sent tab.</>}
              </p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Resend modal ── */}
      <AnimatePresence>
        {resendItem && (
          <motion.div className="fixed inset-0 z-[300] flex items-center justify-center px-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={resending ? undefined : () => { setResendItem(null); setResendNotice(""); }} />
            <motion.div
              className="relative w-full max-w-md bg-[#050505] border border-[#FFFF00]/25 rounded-2xl p-6 space-y-4"
              style={{ boxShadow: "0 0 60px rgba(255,255,0,0.1)" }}
              initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold uppercase tracking-widest" style={{ color: "#FFFF00" }}>Resend to New Users</h2>
                <button onClick={() => { setResendItem(null); setResendNotice(""); }} disabled={resending} aria-label="Close" className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all disabled:opacity-30">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-xl border border-white/8 bg-white/2 p-4 space-y-2">
                <p className="text-white text-sm font-medium">{resendItem.subject}</p>
                <p className="text-gray-500 text-xs leading-relaxed line-clamp-3">{resendItem.body}</p>
                {resendItem.linkUrl && (
                  <p className="text-[#FFFF00]/50 text-xs flex items-center gap-1">
                    <Link2 className="w-3 h-3" />{resendItem.linkLabel} → {resendItem.linkUrl}
                  </p>
                )}
                {resendItem.attachments.length > 0 && (
                  <p className="text-gray-500 text-xs flex items-center gap-1">
                    <Paperclip className="w-3 h-3 shrink-0" />
                    <span className="truncate">{resendItem.attachments.map((a) => a.filename).join(", ")}</span>
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => setPreview({ email: itemPayload(resendItem), attachments: resendItem.attachments })}
                  className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-400 hover:text-[#FFFF00] transition-colors"
                >
                  <Eye className="w-3 h-3" />Preview email
                </button>
              </div>

              {(() => {
                const newCount = newRecipientsFor(resendItem).length;
                return (
                  <div className="rounded-xl border border-white/8 px-4 py-3 flex items-center justify-between">
                    <span className="text-gray-400 text-sm">{resendItem.audience === "vendors" ? "New approved vendors since sent" : "New recipients since sent"}</span>
                    <span className="font-bold text-sm" style={{ color: newCount > 0 ? "#00FF41" : "#666" }}>{newCount}</span>
                  </div>
                );
              })()}

              {resendNotice && (
                <p className="text-sm text-center font-medium py-2 rounded-lg" style={{ color: "#FF3333", background: "rgba(255,51,51,0.06)" }}>
                  {resendNotice}
                </p>
              )}

              <button
                onClick={handleResend}
                disabled={resending}
                className="w-full py-3 rounded-full font-bold uppercase tracking-widest text-sm transition-all"
                style={{ background: resending ? "transparent" : "#FFFF00", color: resending ? "#FFFF00" : "#000", border: "2px solid #FFFF00" }}
              >
                {resending ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
                    Sending…
                  </span>
                ) : resendItem.audience === "vendors" ? "Resend to New Vendors →" : "Resend to New Users →"}
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Email preview (compose, resend and Sent items) ── */}
      <AnimatePresence>
        {preview && <EmailPreviewModal email={preview.email} attachments={preview.attachments} onClose={() => setPreview(null)} />}
        {sentPreviewItem && sentPreviewEmail && (
          <EmailPreviewModal
            key={sentPreviewItem.id}
            email={sentPreviewEmail}
            attachments={sentPreviewItem.attachments}
            label="Sent email"
            details={sentDetails(sentPreviewItem)}
            onClose={() => setSentPreviewId(null)}
          />
        )}
      </AnimatePresence>

      {/* ── "Use a template" preview ── */}
      <AnimatePresence>
        {tplPreview && (
          <motion.div className="fixed inset-0 z-[310] flex items-center justify-center px-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setTplPreview(null)} />
            <motion.div
              className="relative w-full max-w-2xl bg-[#050505] border border-white/10 rounded-2xl overflow-hidden flex flex-col max-h-[92vh]"
              initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
            >
              <div className="flex items-start justify-between gap-3 px-5 py-3 border-b border-white/8">
                <div className="min-w-0">
                  <p className="text-[10px] text-gray-600 uppercase tracking-widest">Preview · as {tplPreview.to} gets it</p>
                  <p className="text-white text-sm font-medium truncate mt-0.5">{tplPreview.subject}</p>
                </div>
                <button onClick={() => setTplPreview(null)} aria-label="Close" className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white shrink-0">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <iframe title="Email preview" srcDoc={tplPreview.html} sandbox="" className="w-full flex-1 min-h-[70vh] bg-white" />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Tabs ── */}
      <div className="flex items-center justify-between border-b" style={{ borderColor: "rgba(255,255,255,0.07)" }}>
        <div className="flex gap-1 overflow-x-auto scrollbar-hide">
          {TABS.map((t) => {
            const active = tab === t.key;
            return (
              <button key={t.key} onClick={() => setTab(t.key)}
                className="px-4 py-2.5 text-xs font-bold uppercase tracking-widest border-b-2 -mb-px transition-colors whitespace-nowrap"
                style={{ borderColor: active ? "#FFFF00" : "transparent", color: active ? "#FFFF00" : "rgba(255,255,255,0.35)" }}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Content ── */}
      {loading ? (
        <div className="flex justify-center py-16">
          <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
        </div>

      ) : loadError ? (
        <div className="text-center py-16 space-y-3">
          <p className="text-gray-500 text-sm">The email list couldn&apos;t be loaded.</p>
          <button onClick={fetchData} className="px-4 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
            Try again
          </button>
        </div>

      ) : (
        <>
          {tab !== "sent" && (
            <div className="space-y-1.5">
              <div className="relative">
                <Search aria-hidden className="w-4 h-4 text-gray-600 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Escape") setSearch(""); }}
                  placeholder={tab === "vendors" ? "Search by email, brand or owner" : tab === "unpaid" ? "Search by email, name or ticket" : "Search by email or name"}
                  aria-label="Search this list"
                  className="w-full pl-10 pr-10 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700 [&::-webkit-search-cancel-button]:hidden"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md flex items-center justify-center text-gray-500 hover:text-white hover:bg-white/10 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {searching && tab !== "unpaid" && (
                <p className="text-gray-600 text-xs">Search only filters this list (and what Copy and Export take); newsletters still go to everyone on the tab.</p>
              )}
            </div>
          )}

      {tab === "sent" ? (
        /* ── Sent history ── */
        sent.length === 0 ? (
          <div className="text-center py-16 text-gray-600 text-sm">No newsletters sent yet.</div>
        ) : (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            {sentByMonth(sent).map((group) => (
            <section key={group.key}>
              <p className="flex items-baseline gap-2 mb-2 px-1 text-[11px] uppercase tracking-widest font-bold text-gray-500">
                {group.label}
                <span className="font-normal text-gray-700">{group.items.length}</span>
              </p>
              <div className="rounded-2xl border border-white/[0.08] divide-y divide-white/[0.06] overflow-hidden" style={{ background: "#080808" }}>
            {group.items.map((item) => {
              const newCount = newRecipientsFor(item).length;
              const c = item.campaign;
              // A finished send needs no progress bar; one still going (or with a problem) shows it in the row
              const live = !!c && (c.status !== "done" && c.status !== "cancelled" || !!c.lastError || c.leaseUntil > now);
              const sentAt = item.sentAt?.toDate?.();

              return (
                <div key={item.id}>
                  {/* Header row */}
                  <div
                    className="group flex items-center gap-3 sm:gap-4 px-4 sm:px-5 py-3.5 cursor-pointer transition-colors hover:bg-white/[0.02]"
                    onClick={() => openSentPreview(item.id)}
                  >
                    <div className="hidden sm:flex w-9 h-9 rounded-xl items-center justify-center shrink-0" style={{ background: item.audience === "vendors" ? "rgba(255,159,28,0.08)" : item.audience === "checkouts" ? "rgba(255,51,51,0.08)" : "rgba(255,255,0,0.06)" }}>
                      {item.audience === "vendors"
                        ? <Store className="w-4 h-4" style={{ color: "#FF9F1C" }} />
                        : item.audience === "checkouts"
                          ? <CreditCard className="w-4 h-4" style={{ color: "#FF3333" }} />
                          : item.audience === "typed"
                            ? <Keyboard className="w-4 h-4" style={{ color: "#FFFF00" }} />
                            : <Mail className="w-4 h-4" style={{ color: "#FFFF00" }} />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-white text-sm font-medium truncate">{item.subject}</p>
                      <p className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap mt-0.5 text-xs text-gray-500">
                        <span className="tabular-nums">{sentAt ? sentAt.toLocaleDateString("en-NG", { day: "numeric", month: "short" }) : "—"}</span>
                        <span className="text-gray-700">·</span>
                        <span>{AUDIENCE_LABEL[item.audience]}</span>
                        <span className="text-gray-700">·</span>
                        <span className="tabular-nums">
                          {c && c.status !== "done" ? `${c.progress.sent.toLocaleString("en-NG")} of ${c.progress.total.toLocaleString("en-NG")} sent` : `${item.recipientCount.toLocaleString("en-NG")} sent`}
                        </span>
                        {c?.status === "cancelled" && <span className="text-gray-600">(cancelled)</span>}
                        {item.resendOf && <span className="text-gray-600">· to new people</span>}
                        {item.attachments.length > 0 && (
                          <span className="flex items-center gap-0.5 text-gray-600" title={item.attachments.map((a) => a.filename).join(", ")}>
                            <span className="text-gray-700 mr-1">·</span><Paperclip className="w-3 h-3" />{item.attachments.length}
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {newCount > 0 && (
                        <button
                          onClick={(e) => { e.stopPropagation(); openResend(item); }}
                          title={`Send this to the ${newCount} people who joined since`}
                          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 text-gray-400 text-[11px] font-bold uppercase tracking-wider hover:border-[#00FF41]/50 hover:text-white transition-all whitespace-nowrap"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span className="hidden sm:inline">Send to</span> <span className="text-[#00FF41]">{newCount.toLocaleString("en-NG")} new</span>
                        </button>
                      )}
                      <button
                        onClick={(e) => { e.stopPropagation(); openSentPreview(item.id); }}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 text-gray-400 text-[11px] font-bold uppercase tracking-wider hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all"
                      >
                        <Eye className="w-3.5 h-3.5" /><span className="hidden sm:inline">Preview</span>
                      </button>
                    </div>
                  </div>

                  {/* Queued campaign still sending (or with a problem): counter and actions (lib/newsletterQueue.ts) */}
                  {c && live && (
                    <div className="px-4 sm:px-5 pb-4 sm:pl-[4.25rem]">
                      <CampaignCounter
                        info={c}
                        estimate={estimates[item.id]}
                        leftToday={quota?.leftToday ?? null}
                        now={now}
                        busy={campaignBusy === item.id}
                        onAction={(action) => handleCampaignAction(item, action)}
                      />
                    </div>
                  )}

                </div>
              );
            })}
              </div>
            </section>
            ))}
          </motion.div>
        )

      ) : tab === "unpaid" ? (
        /* ── Didn't finish paying ── */
        <UnpaidCheckoutsPanel
          rows={unpaidRows}
          shown={unpaidShown}
          paystackChecked={unpaid?.paystackChecked ?? true}
          loading={unpaidLoading && !unpaid}
          error={unpaid ? "" : unpaidError}
          onRetry={loadUnpaid}
          selected={unpaidPicked}
          onToggle={(email) => setUnpaidPicked((prev) => { const next = new Set(prev); if (next.has(email)) next.delete(email); else next.add(email); return next; })}
          onSelectMany={(emails, on) => setUnpaidPicked((prev) => { const next = new Set(prev); emails.forEach((e) => (on ? next.add(e) : next.delete(e))); return next; })}
          filter={unpaidFilter}
          onFilter={setUnpaidFilter}
        />

      ) : tab === "vendors" ? (
        /* ── Approved vendors ── */
        vendors.length === 0 ? (
          <div className="text-center py-16 text-gray-600 text-sm">No approved vendors yet.</div>
        ) : vendorRows.length === 0 ? (
          <NoMatches query={search} />
        ) : (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-1">
            <p className="text-gray-600 text-xs mb-3">
              {searching ? `${vendorRows.length} of ` : ""}{vendors.length} approved vendor{vendors.length !== 1 ? "s" : ""} · manage them on the Vendors page
            </p>
            <div className="rounded-xl border border-white/8 overflow-hidden">
              <div className={`hidden md:grid ${VENDOR_COLS} gap-4 px-5 py-2.5 border-b border-white/8 text-[10px] uppercase tracking-widest text-gray-600`}>
                <span className="pl-11">Email</span><span>Brand</span><span>Owner</span><span>Phone</span>
              </div>
              {vendorRows.map((v) => (
                <div
                  key={v.id}
                  className={`flex md:grid ${VENDOR_COLS} items-center gap-4 px-5 py-2.5 border-b last:border-b-0 hover:bg-white/[0.02] transition-colors`}
                  style={{ borderColor: "rgba(255,255,255,0.05)" }}
                >
                  <div className="flex items-center gap-4 min-w-0 flex-1">
                    <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(255,159,28,0.08)" }}>
                      <Store className="w-3.5 h-3.5" style={{ color: "#FF9F1C" }} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-gray-200 text-sm truncate">{v.email}</p>
                      <p className="md:hidden text-gray-600 text-xs truncate">{v.brandName}{v.ownerName ? ` · ${v.ownerName}` : ""}</p>
                    </div>
                  </div>
                  <p className="hidden md:block text-gray-300 text-sm truncate">{v.brandName}</p>
                  <p className="hidden md:block text-gray-500 text-sm truncate">{v.ownerName || "—"}</p>
                  <p className="hidden md:block text-gray-500 text-sm truncate tabular-nums">{v.phone || "—"}</p>
                </div>
              ))}
            </div>
          </motion.div>
        )

      ) : tabRows.length === 0 ? (
        <div className="text-center py-16 text-gray-600 text-sm">No emails found.</div>
      ) : emailRows.length === 0 ? (
        <NoMatches query={search} />
      ) : (
        /* ── Email list ── */
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-1">
          <p className="text-gray-600 text-xs mb-3">
            {searching ? `${uniqueEmails.length} of ${audienceEmails.length}` : uniqueEmails.length} unique email{(searching ? audienceEmails.length : uniqueEmails.length) !== 1 ? "s" : ""}
          </p>
          <div className="rounded-xl border border-white/8 overflow-hidden">
            <div className={`hidden md:grid ${EMAIL_COLS} gap-4 px-5 py-2.5 border-b border-white/8 text-[10px] uppercase tracking-widest text-gray-600`}>
              <span className="pl-11">Email</span><span>Name · event</span><span>Joined</span><span>List</span><span />
            </div>
            {emailRows.map((row, i) => (
              <div
                key={`${row.email}-${i}`}
                className={`flex md:grid ${EMAIL_COLS} items-center gap-4 px-5 py-2.5 border-b last:border-b-0 hover:bg-white/[0.02] transition-colors group`}
                style={{ borderColor: "rgba(255,255,255,0.05)" }}
              >
                <div className="flex items-center gap-4 min-w-0 flex-1">
                  <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0" style={{ background: row.source === "newsletter" ? "rgba(255,255,0,0.08)" : "rgba(0,255,65,0.08)" }}>
                    {row.source === "newsletter" ? <Mail className="w-3.5 h-3.5" style={{ color: "#FFFF00" }} /> : <Ticket className="w-3.5 h-3.5" style={{ color: "#00FF41" }} />}
                  </div>
                  <div className="min-w-0">
                    <p className="text-gray-200 text-sm truncate">{row.email}</p>
                    {row.source === "ticket" && <p className="md:hidden text-gray-600 text-xs truncate">{row.name}{row.eventTitle ? ` · ${row.eventTitle}` : ""}</p>}
                    {row.source === "newsletter" && row.subscribedAt && <p className="md:hidden text-gray-700 text-xs">{row.subscribedAt}</p>}
                  </div>
                </div>
                <p className="hidden md:block text-gray-500 text-sm truncate">
                  {row.source === "ticket" ? <>{row.name}{row.eventTitle ? <span className="text-gray-600"> · {row.eventTitle}</span> : ""}</> : <span className="text-gray-700">—</span>}
                </p>
                <p className="hidden md:block text-gray-600 text-sm tabular-nums">{row.source === "newsletter" && row.subscribedAt ? row.subscribedAt : "—"}</p>
                <span className="text-[9px] uppercase tracking-widest font-bold shrink-0" style={{ color: row.source === "newsletter" ? "rgba(255,255,0,0.5)" : "rgba(0,255,65,0.5)" }}>
                  {row.source === "newsletter" ? "Newsletter" : "Ticket"}
                </span>
                <button
                  onClick={() =>
                    row.source === "newsletter"
                      ? handleDelete(row as SubscriberRow)
                      : handleSuppress(row.email)
                  }
                  disabled={deleting === (row.source === "newsletter" ? (row as SubscriberRow).id : row.email)}
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-gray-700 hover:text-[#FF3333] transition-all sm:opacity-0 sm:group-hover:opacity-100"
                  title={row.source === "ticket" ? "Remove from email list" : "Delete subscriber"}
                >
                  {deleting === (row.source === "newsletter" ? (row as SubscriberRow).id : row.email)
                    ? <span className="w-3 h-3 border border-[#FF3333] border-t-transparent rounded-full animate-spin" />
                    : <Trash2 className="w-3.5 h-3.5" />}
                </button>
              </div>
            ))}
          </div>
        </motion.div>
      )}
        </>
      )}
    </div>
  );
}

/** The search found no one on this tab */
function NoMatches({ query }: { query: string }) {
  return (
    <div className="text-center py-16 text-gray-600 text-sm">
      No one matches &ldquo;{query.trim().replace(/\s+/g, " ")}&rdquo;.
    </div>
  );
}
