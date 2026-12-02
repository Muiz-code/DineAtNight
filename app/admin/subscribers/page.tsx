"use client";

import { useEffect, useState } from "react";
import {
  collection, getDocs, orderBy, query, where,
  doc, deleteDoc, writeBatch, setDoc, serverTimestamp, Timestamp,
  type DocumentData,
} from "firebase/firestore";
import { db, getAuthClient } from "@/lib/firebase";
import { motion, AnimatePresence } from "framer-motion";
import {
  Copy, Download, Mail, Ticket, Trash2, Send,
  X, Link2, ChevronDown, ChevronUp, RotateCcw, Clock, Store, Paperclip, Eye, FileText,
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

// ── Types ─────────────────────────────────────────────────────────────────────
interface SubscriberRow { id: string; email: string; subscribedAt?: string; source: "newsletter" }
interface TicketEmailRow { email: string; name: string; eventTitle: string; source: "ticket" }
interface VendorRow { id: string; email: string; brandName: string; ownerName: string; phone: string; source: "vendor" }
type EmailRow = SubscriberRow | TicketEmailRow;
type Tab = "all" | "newsletter" | "tickets" | "vendors" | "sent";
/** Who a send went to. Vendors are kept separate from the newsletter audience. */
type Audience = "subscribers" | "vendors";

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
    audience: data.audience === "vendors" ? "vendors" : "subscribers",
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

const inputCls = "w-full px-4 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://dineatnight.com").replace(/\/$/, "");

// ── Main page ─────────────────────────────────────────────────────────────────
export default function SubscribersPage() {
  const [rows, setRows]               = useState<EmailRow[]>([]);
  const [vendors, setVendors]         = useState<VendorRow[]>([]);
  const [sent, setSent]            = useState<SentNewsletter[]>([]);
  const [suppressed, setSuppressed]   = useState<Set<string>>(new Set());
  const [loading, setLoading]         = useState(true);
  const [tab, setTab]                 = useState<Tab>("all");
  const [copied, setCopied]           = useState(false);

  // delete
  const [deleting, setDeleting]         = useState<string | null>(null);
  const [deletingSent, setDeletingSent] = useState<string | null>(null);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [clearing, setClearing]         = useState(false);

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
  const [sendResult, setSendResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [copyText, setCopyText]     = useState(""); // "Send a copy to" (lib/emailCopies.ts)

  // test send (one "[TEST]" copy) and preview
  const [testTo, setTestTo]         = useState("");
  const [testing, setTesting]       = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [preview, setPreview]       = useState<{ email: BroadcastPreviewInput; attachments: EmailAttachment[] } | null>(null);

  // resend
  const [resendItem, setResendItem] = useState<SentNewsletter | null>(null);
  const [resending, setResending]   = useState(false);
  const [resendResult, setResendResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // sent history expand
  const [expanded, setExpanded] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState("");

  // queued campaigns (lib/newsletterQueue.ts): today's allowance and Sent tab actions
  const [quota, setQuota]                 = useState<{ leftToday: number; perDay: number } | null>(null);
  const [now, setNow]                     = useState(0); // when the Sent list was loaded (ms)
  const [campaignBusy, setCampaignBusy]   = useState<string | null>(null);
  const [campaignMsg, setCampaignMsg]     = useState<{ id: string; ok: boolean; msg: string } | null>(null);

  useEffect(() => { fetchData(); }, []);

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
    } finally {
      setLoading(false);
    }
    loadQuota();
  };

  // ── Derived ───────────────────────────────────────────────────────────────
  const emailRows = rows.filter((r) => {
    if (tab === "newsletter") return r.source === "newsletter";
    if (tab === "tickets")    return r.source === "ticket";
    return true; // "all"
  });
  const isVendorTab     = tab === "vendors";
  const vendorEmails    = vendors.map((v) => v.email);
  const uniqueEmails    = isVendorTab ? vendorEmails : Array.from(new Set(emailRows.map((r) => r.email)));
  const newsletterRows  = rows.filter((r): r is SubscriberRow => r.source === "newsletter");
  const newsletterCount = newsletterRows.length;
  const ticketCount     = new Set(rows.filter((r) => r.source === "ticket").map((r) => r.email)).size;
  const composeAudience: Audience = isVendorTab ? "vendors" : "subscribers";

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
  const handleCopy = () => {
    navigator.clipboard.writeText(uniqueEmails.join(", "));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleExport = () => {
    if (isVendorTab) {
      const data = vendors.map((v) => ({ Email: v.email, Brand: v.brandName, Owner: v.ownerName, Phone: v.phone }));
      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Vendors");
      XLSX.writeFile(wb, `dan-emails-vendors-${new Date().toISOString().slice(0, 10)}.xlsx`);
      return;
    }
    const data = emailRows.map((r) => ({ Email: r.email, Source: r.source === "newsletter" ? "Newsletter" : "Ticket Buyer", Name: r.source === "ticket" ? r.name : "", Event: r.source === "ticket" ? r.eventTitle : "", "Subscribed At": r.source === "newsletter" ? r.subscribedAt : "" }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Emails");
    XLSX.writeFile(wb, `dan-emails-${tab}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleDelete = async (row: SubscriberRow) => {
    setDeleting(row.id);
    try {
      await deleteDoc(doc(db, "subscribers", row.id));
      setRows((prev) => prev.filter((r) => !(r.source === "newsletter" && (r as SubscriberRow).id === row.id)));
    } finally { setDeleting(null); }
  };

  const handleSuppress = async (email: string) => {
    setDeleting(email);
    try {
      await setDoc(doc(db, "suppressed_emails", email.toLowerCase()), { suppressedAt: serverTimestamp() });
      setSuppressed((prev) => new Set([...prev, email.toLowerCase()]));
      setRows((prev) => prev.filter((r) => r.email.toLowerCase() !== email.toLowerCase()));
    } finally { setDeleting(null); }
  };

  const handleClearAll = async () => {
    setClearing(true);
    try {
      const batch = writeBatch(db);
      newsletterRows.forEach((r) => batch.delete(doc(db, "subscribers", r.id)));
      await batch.commit();
      setRows((prev) => prev.filter((r) => r.source !== "newsletter"));
      setClearConfirm(false);
    } finally { setClearing(false); }
  };

  const handleDeleteSent = async (item: SentNewsletter) => {
    setDeletingSent(item.id);
    try {
      if (item.campaign) {
        // Queued campaigns (and their recipient lists) are deleted by the server
        const data = await callApi(`/api/admin/newsletter/campaigns/${item.id}`, "DELETE");
        if (!data.ok) {
          setCampaignMsg({ id: item.id, ok: false, msg: data.error ?? "This email couldn't be deleted." });
          return;
        }
      } else {
        await deleteDoc(doc(db, "newsletters", item.id));
      }
      setSent((prev) => prev.filter((n) => n.id !== item.id));
      if (expanded === item.id) setExpanded(null);
    } catch (err) {
      console.error("[subscribers] couldn't delete sent newsletter:", err);
      setCampaignMsg({ id: item.id, ok: false, msg: "This email couldn't be deleted. Please try again." });
    } finally { setDeletingSent(null); }
  };

  const hasBody     = bodyHtml !== "";
  const uploadsBusy = imageUploading || attachUploading;
  const copyList    = parseCopyList(copyText, uniqueEmails);
  const copyProblem = copyListProblem(copyList);
  const canSend     = !!subject.trim() && hasBody && !uploadsBusy && !copyProblem;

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
    if (uniqueEmails.length === 0) {
      setSendResult({ ok: false, msg: isVendorTab ? "There are no approved vendors to email yet." : "There's no one to send to yet." });
      return;
    }
    setSending(true);
    setSendResult(null);
    const data = await callApi("/api/admin/newsletter/campaigns", "POST", {
      ...composePayload(),
      emails: uniqueEmails,
      copies: copyList.emails,
    });
    if (data.ok) {
      setSubject(""); setBodyHtml(""); setEditorKey((k) => k + 1); setAttachments([]); setCopyText("");
      setLinkChoice(""); setCustomUrl(""); setTestResult(null);
    }
    setSendResult(data.ok
      ? { ok: data.status !== "paused", msg: data.message ?? "Queued. The Sent tab shows how it's going." }
      : { ok: false, msg: data.error ?? "Failed to send." });
    setSending(false);
    await refreshSent();
  };

  const handleTestSend = async () => {
    const to = testTo.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      setTestResult({ ok: false, msg: "Enter the email address to send the test to." });
      return;
    }
    setTesting(true);
    setTestResult(null);
    const data = await callApi("/api/admin/newsletter", "POST", { ...composePayload(), emails: [to], test: true });
    setTestResult(data.ok ? { ok: true, msg: `Test sent to ${to}.` } : { ok: false, msg: data.error ?? "The test couldn't be sent." });
    setTesting(false);
  };

  /** "Resend to new": a new queued campaign for the people who joined since */
  const handleResend = async () => {
    if (!resendItem) return;
    setResending(true);
    setResendResult(null);
    // Only send to emails NOT in the original send or its resends (same audience as the original)
    const newEmails = newRecipientsFor(resendItem);
    if (newEmails.length === 0) {
      setResendResult({ ok: false, msg: "No new recipients since this newsletter was sent." });
      setResending(false);
      return;
    }
    const data = await callApi("/api/admin/newsletter/campaigns", "POST", {
      ...itemPayload(resendItem),
      emails: newEmails,
      resendOf: familyOf(resendItem).root,
    });
    setResendResult(data.ok
      ? { ok: true, msg: `${data.message ?? "Queued."} It's listed on the Sent tab as its own email.` }
      : { ok: false, msg: data.error ?? "Failed to send." });
    setResending(false);
    await refreshSent();
  };

  /** Pause / Resume / Cancel remaining / Send more now on a queued campaign */
  const handleCampaignAction = async (item: SentNewsletter, action: CampaignAction) => {
    setCampaignBusy(item.id);
    setCampaignMsg(null);
    const data = await callApi(`/api/admin/newsletter/campaigns/${item.id}`, "POST", { action });
    setCampaignMsg({ id: item.id, ok: data.ok, msg: data.ok ? data.message ?? "Done." : data.error ?? "That didn't work." });
    setCampaignBusy(null);
    await refreshSent();
  };

  const openAttachment = async (a: EmailAttachment) => {
    setAttachmentError("");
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
      setAttachmentError(`"${a.filename}" couldn't be opened. It may have been deleted.`);
    }
  };

  const openResend = (item: SentNewsletter) => {
    const newCount = newRecipientsFor(item).length;
    setResendItem(item);
    const unknown = familyOf(item).items.some((n) => !n.recipientsLoaded);
    setResendResult(unknown
      ? { ok: false, msg: "Couldn't load who this was sent to, so it can't be resent yet. Refresh the page and try again." }
      : newCount === 0 ? { ok: false, msg: "No new recipients." } : null);
  };

  const TABS: { key: Tab; label: string }[] = [
    { key: "all",        label: "All Emails" },
    { key: "newsletter", label: "Newsletter" },
    { key: "tickets",    label: "Ticket Buyers" },
    { key: "vendors",    label: `Approved Vendors (${vendors.length})` },
    { key: "sent",     label: `Sent (${sent.length})` },
  ];

  return (
    <div className="max-w-3xl mx-auto space-y-6">

      {/* ── Header ── */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold uppercase tracking-widest text-white">Email List</h1>
          <p className="text-gray-600 text-xs mt-1">{newsletterCount} newsletter · {ticketCount} ticket buyers · {vendors.length} approved vendors</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          {tab !== "sent" && (
            <>
              <button onClick={handleCopy} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
                <Copy className="w-3.5 h-3.5" />{copied ? "Copied!" : "Copy"}
              </button>
              <button onClick={handleExport} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
                <Download className="w-3.5 h-3.5" />Export
              </button>
            </>
          )}
          <button
            onClick={() => { setCompose(true); setSendResult(null); }}
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[#FFFF00]/40 text-[#FFFF00] text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00] transition-all"
            style={{ boxShadow: "0 0 12px rgba(255,255,0,0.1)" }}
          >
            <Send className="w-3.5 h-3.5" />{isVendorTab ? "Email Vendors" : "Send Newsletter"}
          </button>
        </div>
      </div>

      {/* ── Compose modal ── */}
      <AnimatePresence>
        {compose && (
          <motion.div className="fixed inset-0 z-[300] flex items-center justify-center px-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={sending ? undefined : () => setCompose(false)} />
            <motion.div
              className="relative w-full max-w-2xl bg-[#050505] border border-[#FFFF00]/25 rounded-2xl p-6 space-y-4 max-h-[92vh] overflow-y-auto scrollbar-hide"
              style={{ boxShadow: "0 0 60px rgba(255,255,0,0.1)" }}
              initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold uppercase tracking-widest" style={{ color: "#FFFF00" }}>{isVendorTab ? "Email Approved Vendors" : "Send Newsletter"}</h2>
                  <p className="text-gray-600 text-xs mt-0.5">
                    {isVendorTab
                      ? `Sending to ${uniqueEmails.length} approved vendor${uniqueEmails.length !== 1 ? "s" : ""}`
                      : `Sending to ${uniqueEmails.length} recipient${uniqueEmails.length !== 1 ? "s" : ""} (${tab === "sent" ? "all" : tab})`}
                  </p>
                </div>
                <button onClick={() => setCompose(false)} disabled={sending} aria-label="Close" className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all disabled:opacity-30">
                  <X className="w-4 h-4" />
                </button>
              </div>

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
                  placeholder={isVendorTab ? "Write your message to vendors here…" : "Write your newsletter message here…"}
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

              {/* Preview + test */}
              <div className="rounded-xl border border-white/8 bg-white/2 p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPreview({ email: composePayload(), attachments })}
                    disabled={!hasBody && !subject.trim()}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all disabled:opacity-30"
                  >
                    <Eye className="w-3.5 h-3.5" />Preview
                  </button>
                  <input
                    type="email"
                    value={testTo}
                    onChange={(e) => setTestTo(e.target.value)}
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
                  {testResult
                    ? <span style={{ color: testResult.ok ? "#00FF41" : "#FF3333" }}>{testResult.msg}</span>
                    : "A test sends one copy, marked [TEST], with the attachments — check it in Gmail, Outlook or Apple Mail before sending to everyone."}
                </p>
              </div>

              {sendResult && (
                <p className="text-sm text-center font-medium py-2 px-3 rounded-lg" style={{ color: sendResult.ok ? "#00FF41" : "#FF3333", background: sendResult.ok ? "rgba(0,255,65,0.06)" : "rgba(255,51,51,0.06)" }}>
                  {sendResult.msg}
                </p>
              )}

              <button
                onClick={handleSend}
                disabled={sending || !canSend || uniqueEmails.length === 0}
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
                  : `Send to ${uniqueEmails.length} ${isVendorTab ? "vendor" : "recipient"}${uniqueEmails.length !== 1 ? "s" : ""} →`}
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
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={resending ? undefined : () => { setResendItem(null); setResendResult(null); }} />
            <motion.div
              className="relative w-full max-w-md bg-[#050505] border border-[#FFFF00]/25 rounded-2xl p-6 space-y-4"
              style={{ boxShadow: "0 0 60px rgba(255,255,0,0.1)" }}
              initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
            >
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold uppercase tracking-widest" style={{ color: "#FFFF00" }}>Resend to New Users</h2>
                <button onClick={() => { setResendItem(null); setResendResult(null); }} disabled={resending} aria-label="Close" className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white transition-all disabled:opacity-30">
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

              {resendResult && (
                <p className="text-sm text-center font-medium py-2 rounded-lg" style={{ color: resendResult.ok ? "#00FF41" : "#FF3333", background: resendResult.ok ? "rgba(0,255,65,0.06)" : "rgba(255,51,51,0.06)" }}>
                  {resendResult.msg}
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
        {(tab === "newsletter" || tab === "all") && newsletterCount > 0 && (
          <button onClick={() => setClearConfirm(true)} className="flex items-center gap-1.5 text-[10px] uppercase tracking-widest text-gray-700 hover:text-[#FF3333] transition-colors pb-2 whitespace-nowrap shrink-0">
            <Trash2 className="w-3 h-3" />Clear All
          </button>
        )}
      </div>

      {/* Clear all modal */}
      <AnimatePresence>
        {clearConfirm && (
          <motion.div className="fixed inset-0 z-[300] flex items-center justify-center px-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setClearConfirm(false)} />
            <motion.div
              className="relative w-full max-w-sm bg-[#050505] border border-[#FF3333]/30 rounded-2xl p-6 space-y-5 text-center"
              style={{ boxShadow: "0 0 60px rgba(255,51,51,0.1)" }}
              initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
            >
              <div className="w-12 h-12 rounded-full border border-[#FF3333]/30 flex items-center justify-center mx-auto" style={{ background: "rgba(255,51,51,0.08)" }}>
                <Trash2 className="w-5 h-5" style={{ color: "#FF3333" }} />
              </div>
              <div>
                <h3 className="text-lg font-bold uppercase tracking-widest text-white">Clear All?</h3>
                <p className="text-gray-500 text-sm mt-2 leading-relaxed">
                  This will permanently delete all <span className="text-white font-semibold">{newsletterCount}</span> newsletter subscriber{newsletterCount !== 1 ? "s" : ""}. This cannot be undone.
                </p>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => setClearConfirm(false)}
                  className="flex-1 py-3 rounded-full border border-white/10 text-gray-400 text-sm font-bold uppercase tracking-widest hover:border-white/30 hover:text-white transition-all"
                >
                  Cancel
                </button>
                <button
                  onClick={handleClearAll}
                  disabled={clearing}
                  className="flex-1 py-3 rounded-full font-bold uppercase tracking-widest text-sm transition-all"
                  style={{ background: clearing ? "transparent" : "#FF3333", color: clearing ? "#FF3333" : "#000", border: "2px solid #FF3333" }}
                >
                  {clearing ? (
                    <span className="flex items-center justify-center gap-2">
                      <span className="w-4 h-4 border-2 border-[#FF3333] border-t-transparent rounded-full animate-spin" />
                      Clearing…
                    </span>
                  ) : "Yes, Delete All"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Content ── */}
      {loading ? (
        <div className="flex justify-center py-16">
          <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
        </div>

      ) : tab === "sent" ? (
        /* ── Sent history ── */
        sent.length === 0 ? (
          <div className="text-center py-16 text-gray-600 text-sm">No newsletters sent yet.</div>
        ) : (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-2">
            {sent.map((item) => {
              const isExpanded = expanded === item.id;
              const newCount = newRecipientsFor(item).length;

              return (
                <div key={item.id} className="rounded-xl border border-white/8 overflow-hidden" style={{ background: "#080808" }}>
                  {/* Header row */}
                  <div
                    className="flex items-center gap-4 px-5 py-4 cursor-pointer hover:bg-white/[0.02] transition-colors"
                    onClick={() => setExpanded(isExpanded ? null : item.id)}
                  >
                    <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(255,255,0,0.08)" }}>
                      <Mail className="w-4 h-4" style={{ color: "#FFFF00" }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-white text-sm font-medium truncate">{item.subject}</p>
                      <div className="flex items-center gap-3 mt-0.5">
                        <span className="text-gray-600 text-xs flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {item.sentAt?.toDate?.()?.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) ?? "—"}
                        </span>
                        <span className="text-gray-600 text-xs">
                          {item.campaign ? `${item.recipientCount}/${item.campaign.progress.total} sent` : `${item.recipientCount} sent`}
                        </span>
                        {item.resendOf && <span className="text-gray-600 text-xs">· resend to new</span>}
                        {item.audience === "vendors" && (
                          <span className="text-[9px] uppercase tracking-widest font-bold px-2 py-0.5 rounded-full" style={{ color: "#FF9F1C", background: "rgba(255,159,28,0.1)" }}>
                            Vendors
                          </span>
                        )}
                        {item.attachments.length > 0 && (
                          <span className="text-gray-600 text-xs flex items-center gap-1" title={item.attachments.map((a) => a.filename).join(", ")}>
                            <Paperclip className="w-3 h-3" />{item.attachments.length}
                          </span>
                        )}
                        {newCount > 0 && (
                          <span className="text-[9px] uppercase tracking-widest font-bold px-2 py-0.5 rounded-full" style={{ color: "#00FF41", background: "rgba(0,255,65,0.1)" }}>
                            +{newCount} new
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={(e) => { e.stopPropagation(); openResend(item); }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all"
                      >
                        <RotateCcw className="w-3 h-3" />Resend
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleDeleteSent(item); }}
                        disabled={deletingSent === item.id}
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-gray-700 hover:text-[#FF3333] transition-all"
                        title="Delete"
                      >
                        {deletingSent === item.id
                          ? <span className="w-3 h-3 border border-[#FF3333] border-t-transparent rounded-full animate-spin" />
                          : <Trash2 className="w-3.5 h-3.5" />}
                      </button>
                      {isExpanded ? <ChevronUp className="w-4 h-4 text-gray-600" /> : <ChevronDown className="w-4 h-4 text-gray-600" />}
                    </div>
                  </div>

                  {/* Queued campaign: counter and actions (lib/newsletterQueue.ts) */}
                  {item.campaign && (
                    <div className="px-5 pb-4">
                      <CampaignCounter
                        info={item.campaign}
                        estimate={estimates[item.id]}
                        leftToday={quota?.leftToday ?? null}
                        now={now}
                        busy={campaignBusy === item.id}
                        message={campaignMsg?.id === item.id ? campaignMsg : null}
                        onAction={(action) => handleCampaignAction(item, action)}
                      />
                    </div>
                  )}
                  {!item.campaign && campaignMsg?.id === item.id && (
                    <p className="px-5 pb-4 text-xs" style={{ color: campaignMsg.ok ? "#00FF41" : "#FF3333" }}>{campaignMsg.msg}</p>
                  )}

                  {/* Expanded body */}
                  <AnimatePresence>
                    {isExpanded && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2 }}
                        className="overflow-hidden"
                      >
                        <div className="px-5 pb-5 pt-0 space-y-3 border-t border-white/5">
                          <p className="text-gray-400 text-sm leading-relaxed whitespace-pre-line pt-4">{item.body}</p>
                          {item.copiedTo && item.copiedTo.length > 0 && (
                            <div className="flex items-start gap-2 text-xs">
                              <Mail className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: "#FFFF00" }} />
                              <span className="text-gray-500 shrink-0">Copy sent to:</span>
                              <span className="text-gray-400 break-all">{item.copiedTo.join(", ")}</span>
                            </div>
                          )}
                          {item.linkUrl && (
                            <div className="flex items-center gap-2 text-xs">
                              <Link2 className="w-3.5 h-3.5 shrink-0" style={{ color: "#FFFF00" }} />
                              <span className="text-gray-500">Link:</span>
                              <span style={{ color: "#FFFF00" }}>{item.linkLabel}</span>
                              <span className="text-gray-700">→ {item.linkUrl}</span>
                            </div>
                          )}
                          {item.attachments.length > 0 && (
                            <div className="space-y-1.5">
                              <p className="text-[10px] uppercase tracking-widest text-gray-600">Attachments ({item.attachments.length})</p>
                              <div className="flex flex-wrap gap-2">
                                {item.attachments.map((a) => (
                                  <button
                                    key={a.path}
                                    type="button"
                                    onClick={() => openAttachment(a)}
                                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/5 text-[11px] text-gray-300 hover:text-[#FFFF00] transition-colors"
                                  >
                                    <FileText className="w-3 h-3 text-[#FFFF00]" />{a.filename}
                                    <span className="text-gray-600">{formatBytes(a.size)}</span>
                                  </button>
                                ))}
                              </div>
                              {attachmentError && <p className="text-[#FF3333] text-xs">{attachmentError}</p>}
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => setPreview({ email: itemPayload(item), attachments: item.attachments })}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all"
                          >
                            <Eye className="w-3 h-3" />Preview email
                          </button>
                          <div className="pt-1">
                            <p className="text-[10px] uppercase tracking-widest text-gray-600 mb-2">{item.campaign ? `Recipients (${item.recipients.length || item.campaign.progress.total}, sent or queued)` : `Recipients (${item.recipientCount})`}</p>
                            <p className="text-gray-700 text-xs leading-relaxed break-all">
                              {item.recipients.slice(0, 20).join(", ")}{item.recipients.length > 20 ? ` … +${item.recipients.length - 20} more` : ""}
                            </p>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}
          </motion.div>
        )

      ) : isVendorTab ? (
        /* ── Approved vendors ── */
        vendors.length === 0 ? (
          <div className="text-center py-16 text-gray-600 text-sm">No approved vendors yet.</div>
        ) : (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-1">
            <p className="text-gray-600 text-xs mb-3">
              {vendors.length} approved vendor{vendors.length !== 1 ? "s" : ""} · manage them on the Vendors page
            </p>
            <div className="rounded-xl border border-white/8 overflow-hidden">
              {vendors.map((v) => (
                <div
                  key={v.id}
                  className="flex items-center gap-4 px-5 py-3 border-b last:border-b-0 hover:bg-white/[0.02] transition-colors"
                  style={{ borderColor: "rgba(255,255,255,0.05)" }}
                >
                  <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(255,159,28,0.08)" }}>
                    <Store className="w-3.5 h-3.5" style={{ color: "#FF9F1C" }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-gray-200 text-sm truncate">{v.email}</p>
                    <p className="text-gray-600 text-xs truncate">{v.brandName}{v.ownerName ? ` · ${v.ownerName}` : ""}</p>
                  </div>
                  <span className="text-[9px] uppercase tracking-widest font-bold shrink-0" style={{ color: "rgba(255,159,28,0.6)" }}>
                    Vendor
                  </span>
                </div>
              ))}
            </div>
          </motion.div>
        )

      ) : emailRows.length === 0 ? (
        <div className="text-center py-16 text-gray-600 text-sm">No emails found.</div>
      ) : (
        /* ── Email list ── */
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-1">
          <p className="text-gray-600 text-xs mb-3">{uniqueEmails.length} unique email{uniqueEmails.length !== 1 ? "s" : ""}</p>
          <div className="rounded-xl border border-white/8 overflow-hidden">
            {emailRows.map((row, i) => (
              <div
                key={`${row.email}-${i}`}
                className="flex items-center gap-4 px-5 py-3 border-b last:border-b-0 hover:bg-white/[0.02] transition-colors group"
                style={{ borderColor: "rgba(255,255,255,0.05)" }}
              >
                <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0" style={{ background: row.source === "newsletter" ? "rgba(255,255,0,0.08)" : "rgba(0,255,65,0.08)" }}>
                  {row.source === "newsletter" ? <Mail className="w-3.5 h-3.5" style={{ color: "#FFFF00" }} /> : <Ticket className="w-3.5 h-3.5" style={{ color: "#00FF41" }} />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-gray-200 text-sm truncate">{row.email}</p>
                  {row.source === "ticket" && <p className="text-gray-600 text-xs truncate">{row.name}{row.eventTitle ? ` · ${row.eventTitle}` : ""}</p>}
                  {row.source === "newsletter" && row.subscribedAt && <p className="text-gray-700 text-xs">{row.subscribedAt}</p>}
                </div>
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
    </div>
  );
}
