/**
 * Server only: queued newsletter campaigns (Email List → Send Newsletter /
 * Email Vendors). The data model is described in lib/newsletterQueue.ts.
 *
 * Order for every campaign: the "Send a copy to" addresses first, then the
 * list. Each email goes through Mailjet while it has allowance left today,
 * then Resend (lib/emailQuota.ts holds the daily caps). Whatever doesn't fit
 * today stays queued; the daily cron (/api/cron/newsletters) carries on the
 * next day, oldest campaign first, until everyone has it.
 *
 * Never sending anyone twice:
 *  - One run at a time per campaign: a run takes a lease (leaseId/leaseUntil,
 *    set in a transaction) and gives it back when it finishes. A second run
 *    that overlaps skips the campaign.
 *  - Each recipient is marked "c" (being sent) before the provider call and
 *    "m"/"r" (sent) after. A run that died mid-call leaves "c" behind; the
 *    next run turns those into "u" (may have arrived) and never resends them.
 *  - Quota is reserved before each call and given back for emails the
 *    provider refused or that weren't tried.
 *
 * Runs stop starting new sends at `deadline` (routes pass about 240 s; Vercel
 * Hobby functions stop at 300 s), leaving room for the last call to finish.
 */

import crypto from "crypto";
import { Timestamp } from "firebase-admin/firestore";
import { Resend } from "resend";
import { adminDb, downloadStorageFile } from "./firebase-admin";
import { generateUnsubscribeUrl, renderCheckoutFollowUpForSend, type CheckoutFollowUpKey } from "./resend";
import { getSiteEmailFields } from "./emailTemplates";
import type { SiteEmailFields } from "./siteEmailTemplates";
import { followUpKeyFor, markReminded, paidSince, type CheckoutPerson, type FollowUpChoice } from "./unpaidCheckouts";
import { broadcastHeaders, renderBroadcastEmail } from "./broadcastEmail";
import { resolveAttachments, type ResendAttachment } from "./broadcastAttachments";
import type { EmailAttachment } from "./emailAttachments";
import {
  nextUtcMidnight,
  providerConfigured,
  releaseNewsletterQuota,
  reserveNewsletterQuota,
  type EmailProvider,
  type QuotaReservation,
} from "./emailQuota";
import {
  MAILJET_MAX_MESSAGES_PER_CALL,
  mailjetMessagesPerCall,
  sendMailjet,
  type MailjetAttachment,
  type OutgoingEmail,
  type ProviderBatchResult,
  type SendResult,
} from "./mailjet";
import {
  CHUNK_SIZE,
  MAX_ATTEMPTS,
  attemptsOf,
  computeProgress,
  isPendingState,
  type CampaignProgress,
  type CampaignStatus,
} from "./newsletterQueue";

export const CAMPAIGNS = "newsletters";
export const RECIPIENTS = "newsletter_recipients";

/** Longer than a function can run (300 s), so a live run never loses its lease */
const LEASE_MS = 6 * 60_000;
/** Resend allows 2 requests a second */
const RESEND_GAP_MS = 600;
const MAILJET_GAP_MS = 250;
const RESEND_BATCH = 50;
/** With attachments Resend sends one at a time; claimed this many at once */
const RESEND_ATTACHMENT_GROUP = 5;
/** How long past `deadline` a provider call already started may still take */
const CALL_GRACE_MS = 40_000;

const FROM_EMAIL = process.env.RESEND_FROM_EMAIL ?? "hello@dineatnight.com";
const FROM = `Dine At Night <${FROM_EMAIL}>`;

/**
 * subscribers: the newsletter list · vendors: approved vendors ·
 * checkouts: people who didn't finish paying (each with their order, `people`) ·
 * typed: addresses typed or pasted in by an admin
 */
export type Audience = "subscribers" | "vendors" | "checkouts" | "typed";
export const isAudience = (v: unknown): v is Audience => v === "subscribers" || v === "vendors" || v === "checkouts" || v === "typed";

export interface CampaignInput {
  subject: string;
  /** Sanitized (prepareBroadcastBody) */
  bodyHtml: string;
  text: string;
  linkUrl?: string;
  linkLabel?: string;
  audience: Audience;
  attachments: EmailAttachment[];
  emails: string[];
  /** "Send a copy to" (lib/emailCopies.ts), already checked */
  copies: string[];
  createdBy: string;
  /** "Resend to new": the Sent item this goes out again for */
  resendOf?: string;
  /** checkouts: each email's order, in the same order as `emails` */
  people?: CheckoutPerson[];
  /** checkouts: send each person a follow-up template instead of the written body */
  template?: FollowUpChoice;
}

/** The fields of a campaign doc in `newsletters` this file reads */
interface CampaignDoc {
  campaign: true;
  subject: string;
  bodyHtml: string;
  linkUrl?: string;
  linkLabel?: string;
  audience: Audience;
  attachments: EmailAttachment[];
  template?: FollowUpChoice;
  createdBy?: string;
  status: CampaignStatus;
  active: boolean;
  createdAtMs: number;
  chunkCount: number;
  copies: string[];
  copyState: Record<string, string>;
  copiedTo: string[];
  leaseId: string | null;
  leaseUntil: number;
}

interface ChunkDoc {
  campaignId: string;
  index: number;
  emails: string[];
  /** Positions that were newsletter subscribers when the campaign was created */
  subscribed: number[];
  state: Record<string, string>;
  /** checkouts: each email's order, by position */
  people?: CheckoutPerson[];
}

const db = () => adminDb();
const campaignRef = (id: string) => db().collection(CAMPAIGNS).doc(id);
const chunkRef = (id: string, n: number) => db().collection(RECIPIENTS).doc(`${id}_${n}`);

type Tx = {
  get: (ref: unknown) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
  update: (ref: unknown, data: Record<string, unknown>) => void;
  set: (ref: unknown, data: Record<string, unknown>, opts?: { merge?: boolean }) => void;
};
const transaction = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  db().runTransaction((t) => fn(t as unknown as Tx));

/** Firestore-style id: 20 letters and digits */
function newId(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(crypto.randomBytes(20), (b) => chars[b % chars.length]).join("");
}

/** A doc id can't contain "/"; such an address just isn't looked up */
const docSafe = (email: string) => !email.includes("/");

// ── Create ───────────────────────────────────────────────────────────────────

/**
 * Stores a campaign and its recipients (nothing is sent here — call
 * runCampaign next). Duplicate addresses (any case) are dropped. For the
 * subscriber audience it notes who was a newsletter subscriber at this
 * moment, so someone who unsubscribes before their turn is skipped.
 */
export async function createCampaign(input: CampaignInput, now = Date.now()): Promise<{ id: string; total: number }> {
  const seen = new Set<string>();
  const emails: string[] = [];
  const people: CheckoutPerson[] = [];
  input.emails.forEach((raw, i) => {
    const email = raw.trim();
    const key = email.toLowerCase();
    if (!key.includes("@") || seen.has(key)) return;
    seen.add(key);
    emails.push(email);
    if (input.people?.[i]) people.push(input.people[i]);
  });
  const withPeople = input.people != null && people.length === emails.length;
  const copies = [...new Set(input.copies.map((c) => c.trim().toLowerCase()))].filter((c) => c.includes("@") && !seen.has(c));

  const chunks: string[][] = [];
  for (let i = 0; i < emails.length; i += CHUNK_SIZE) chunks.push(emails.slice(i, i + CHUNK_SIZE));

  const subscribed: number[][] = chunks.map(() => []);
  if (input.audience === "subscribers") {
    await Promise.all(
      chunks.map(async (chunk, n) => {
        const positions = chunk.map((e, i) => (docSafe(e) ? i : -1)).filter((i) => i >= 0);
        if (positions.length === 0) return;
        const snaps = await db().getAll(...positions.map((i) => db().collection("subscribers").doc(chunk[i].toLowerCase())));
        snaps.forEach((s, k) => s.exists && subscribed[n].push(positions[k]));
      }),
    );
  }

  const id = newId();
  // Recipients first, so a run never finds a campaign without them
  await Promise.all(
    chunks.map((chunk, n) =>
      chunkRef(id, n).set({
        campaignId: id,
        index: n,
        emails: chunk,
        subscribed: subscribed[n],
        state: {},
        ...(withPeople ? { people: people.slice(n * CHUNK_SIZE, n * CHUNK_SIZE + chunk.length) } : {}),
      } satisfies ChunkDoc),
    ),
  );
  const progress = computeProgress(
    chunks.map((c) => ({ size: c.length, state: {} })),
    { size: copies.length, state: {} },
  );
  await campaignRef(id).set({
    campaign: true,
    subject: input.subject,
    body: input.text,
    bodyHtml: input.bodyHtml,
    attachments: input.attachments,
    ...(input.linkUrl ? { linkUrl: input.linkUrl, linkLabel: input.linkLabel ?? "" } : {}),
    audience: input.audience,
    ...(input.template && withPeople ? { template: input.template } : {}),
    // The Sent tab orders by sentAt; for a campaign it's when it was created
    sentAt: Timestamp.fromMillis(now),
    createdAtMs: now,
    createdBy: input.createdBy,
    ...(input.resendOf ? { resendOf: input.resendOf } : {}),
    status: "sending",
    active: true,
    chunkCount: chunks.length,
    copies,
    copyState: {},
    copiedTo: [],
    progress,
    recipientCount: 0,
    lastError: "",
    lastRunAt: null,
    nextRunAt: now,
    leaseId: null,
    leaseUntil: 0,
  });
  return { id, total: emails.length };
}

/**
 * Everyone an earlier send and its "Resend to new" campaigns were for (sent
 * or still queued), lower-cased. Older sends list who got them in
 * `recipients`; queued campaigns keep theirs in chunks.
 */
export async function familyRecipients(rootId: string): Promise<Set<string>> {
  const out = new Set<string>();
  const add = async (id: string, data: Record<string, unknown> | undefined) => {
    if (!data) return;
    if (data.campaign === true) {
      const n = Number(data.chunkCount ?? 0);
      if (n <= 0) return;
      const snaps = await db().getAll(...Array.from({ length: n }, (_, i) => chunkRef(id, i)));
      for (const snap of snaps) {
        const emails = (snap.data() as Partial<ChunkDoc> | undefined)?.emails;
        if (Array.isArray(emails)) emails.forEach((e) => out.add(e.toLowerCase()));
      }
    } else if (Array.isArray(data.recipients)) {
      for (const e of data.recipients) if (typeof e === "string") out.add(e.toLowerCase());
    }
  };
  const root = await campaignRef(rootId).get();
  await add(rootId, root.data() as Record<string, unknown> | undefined);
  const resends = await db().collection(CAMPAIGNS).where("resendOf", "==", rootId).get();
  for (const d of resends.docs) await add(d.id, d.data() as Record<string, unknown> | undefined);
  return out;
}

// ── Run ──────────────────────────────────────────────────────────────────────

export type StopReason =
  | "done" // everyone has it (or nothing is left to try)
  | "quota" // today's allowance is used up
  | "time" // the run is near its time limit; more can go today
  | "paused" // paused or cancelled (now, or while running)
  | "busy" // another run holds the lease
  | "missing"
  | "providers" // no provider is configured or working
  | "error";

export interface RunOutcome {
  ran: boolean;
  reason: StopReason;
  /** List recipients sent in this run */
  sentNow: number;
  copiesSentNow: number;
  status?: CampaignStatus;
  progress?: CampaignProgress;
  /** Plain-language problem from this run, if any (also saved as the campaign's lastError) */
  note?: string;
}

export interface RunOptions {
  /** Stop starting new sends after this time (ms) */
  deadline: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

type WorkItem = { chunk: number; pos: number; email: string }; // chunk -1 = a copy

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Takes the lease if the campaign is active and no other run holds it. */
async function acquireLease(id: string, now: number): Promise<{ leaseId: string; doc: CampaignDoc } | StopReason> {
  return transaction(async (tx) => {
    const snap = await tx.get(campaignRef(id));
    if (!snap.exists) return "missing";
    const doc = snap.data() as unknown as CampaignDoc;
    if (!doc.campaign) return "missing";
    if (!doc.active) return doc.status === "done" ? "done" : "paused";
    if ((doc.leaseUntil ?? 0) > now) return "busy";
    const leaseId = newId();
    tx.update(campaignRef(id), { leaseId, leaseUntil: now + LEASE_MS, status: "sending" });
    return { leaseId, doc };
  });
}

/**
 * Sends as much of a campaign as today's allowance and the time limit allow,
 * then sets what happens next (done / scheduled for tomorrow / still sending).
 * Safe to call from several places at once: only one run gets the lease.
 */
export async function runCampaign(id: string, opts: RunOptions): Promise<RunOutcome> {
  const now = opts.now ?? Date.now;
  const lease = await acquireLease(id, now());
  if (typeof lease === "string") return { ran: false, reason: lease, sentNow: 0, copiesSentNow: 0 };

  const run = new CampaignRun(id, lease.doc, lease.leaseId, opts);
  try {
    await run.send();
  } catch (err) {
    console.error(`[newsletterSender] run for campaign ${id} stopped:`, err);
    run.notes.add("Sending stopped because of an unexpected problem. It carries on with the next run.");
    run.reason = "error";
  }
  const fin = await finishRun(id, lease.leaseId, {
    reason: run.reason,
    notes: [...run.notes],
    pauseWith: run.pauseWith,
    progress: run.loaded ? run.progress() : null,
    now: now(),
  }).catch((err) => {
    console.error(`[newsletterSender] couldn't finish the run for ${id}:`, err);
    return null;
  });
  return {
    ran: true,
    reason: run.reason,
    sentNow: run.sentNow,
    copiesSentNow: run.copiesSentNow,
    ...(fin ? { status: fin.status, progress: fin.progress } : {}),
    ...(run.pauseWith || run.notes.size ? { note: run.pauseWith || [...run.notes].join(" ") } : {}),
  };
}

type ChunkMemory = { size: number; emails: string[]; subscribed: Set<number>; state: Record<string, string>; people: CheckoutPerson[] };

/** One run of one campaign, holding its lease. */
class CampaignRun {
  reason: StopReason = "done";
  notes = new Set<string>();
  /** Set when the campaign must wait for the admin (e.g. an attachment was deleted) */
  pauseWith = "";
  sentNow = 0;
  copiesSentNow = 0;
  loaded = false;

  // In-memory copy of every recipient's state. Only the lease holder changes
  // states, so this stays in step with Firestore.
  private chunks: ChunkMemory[] = [];
  private copyState: Record<string, string>;
  private copies: string[];
  private copiedTo: Set<string>;

  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private resendFiles: ResendAttachment[] = [];
  private mailjetFiles: MailjetAttachment[] | null = null;
  private mailjetPerCall = MAILJET_MAX_MESSAGES_PER_CALL;
  private lastCall: Partial<Record<EmailProvider, number>> = {};
  private resend: Resend | null = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
  /** Saved wording of the follow-up templates (template sends), loaded once a run */
  private templateFields = new Map<CheckoutFollowUpKey, SiteEmailFields>();

  constructor(
    private id: string,
    private doc: CampaignDoc,
    private leaseId: string,
    private opts: RunOptions,
  ) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? realSleep;
    this.copyState = { ...(doc.copyState ?? {}) };
    this.copies = doc.copies ?? [];
    this.copiedTo = new Set(doc.copiedTo ?? []);
  }

  progress(): CampaignProgress {
    return computeProgress(
      this.chunks.map((c) => ({ size: c.size, state: c.state })),
      { size: this.copies.length, state: this.copyState },
    );
  }

  private stateOf(it: WorkItem) {
    return it.chunk < 0 ? this.copyState : this.chunks[it.chunk].state;
  }

  async send(): Promise<void> {
    const { doc } = this;
    await this.load();

    // Copies first (retries included), then the list, then anyone refused on an earlier run
    const queue: WorkItem[] = [];
    const retries: WorkItem[] = [];
    this.copies.forEach((email, pos) => {
      if (isPendingState(this.copyState[String(pos)])) queue.push({ chunk: -1, pos, email });
    });
    this.chunks.forEach((c, n) =>
      c.emails.forEach((email, pos) => {
        const s = c.state[String(pos)];
        if (isPendingState(s)) (s ? retries : queue).push({ chunk: n, pos, email });
      }),
    );
    queue.push(...retries);
    if (queue.length === 0) return;

    const available = (["mailjet", "resend"] as const).filter((p) => providerConfigured(p));
    if (available.length === 0) {
      console.error("[newsletterSender] no email provider is configured (RESEND_API_KEY, or MAILJET_API_KEY + MAILJET_SECRET_KEY)");
      this.notes.add("Emails can't be sent right now. Please contact the site developer.");
      this.reason = "providers";
      return;
    }

    // Attachments: Resend fetches them by URL; Mailjet needs the bytes (loaded on first use)
    if (doc.attachments?.length) {
      const resolved = await resolveAttachments(doc.attachments);
      if (!resolved.ok) {
        if (resolved.status === 400) {
          this.pauseWith = `${resolved.error} The email is paused until then.`;
          this.reason = "paused";
        } else {
          this.notes.add("The attachments couldn't be checked, so nothing was sent. It's tried again on the next run.");
          this.reason = "error";
        }
        return;
      }
      this.resendFiles = resolved.attachments;
    }

    const exhausted = new Set<EmailProvider>();
    const down = new Set<EmailProvider>();

    while (queue.length > 0) {
      if (this.now() > this.opts.deadline) {
        this.reason = "time";
        return;
      }
      const p = available.find((x) => !exhausted.has(x) && !down.has(x));
      if (!p) {
        this.reason = available.every((x) => down.has(x)) ? "providers" : "quota";
        return;
      }
      if (p === "mailjet" && doc.attachments?.length && !(await this.loadMailjetFiles())) {
        this.reason = "paused";
        return;
      }
      const size =
        p === "mailjet"
          ? this.mailjetPerCall
          : this.resendFiles.length ? RESEND_ATTACHMENT_GROUP : RESEND_BATCH;

      // The next group: from one chunk (or the copies), in queue order
      const chunk = queue[0].chunk;
      let take = 0;
      while (take < queue.length && take < size && queue[take].chunk === chunk) take++;
      const picked = queue.splice(0, take);

      const { keep, skipped } = await this.dropUnsubscribed(picked);
      if (skipped.length) {
        for (const it of skipped) this.stateOf(it)[String(it.pos)] = "x";
        await this.save(chunk);
      }
      if (keep.length === 0) continue;

      const reservation: QuotaReservation = await reserveNewsletterQuota(p, keep.length, this.now());
      if (reservation.granted === 0) {
        exhausted.add(p);
        queue.unshift(...keep);
        continue;
      }
      const group = keep.slice(0, reservation.granted);
      if (group.length < keep.length) {
        queue.unshift(...keep.slice(group.length));
        exhausted.add(p); // that was the last of today's allowance
      }

      const before = group.map((it) => this.stateOf(it)[String(it.pos)]);
      if (!(await this.claim(chunk, group))) {
        await releaseNewsletterQuota(reservation, group.length);
        this.reason = "paused"; // paused or cancelled while running
        return;
      }

      const results = await this.sendGroup(p, group, await this.render(group));
      if (results.providerDown) {
        down.add(p);
        this.notes.add(
          p === "mailjet"
            ? "Mailjet wasn't accepting emails, so the rest went through Resend where there was room."
            : "Resend wasn't accepting emails. The rest are tried on the next run.",
        );
      }

      let giveBack = 0;
      let refused = 0;
      const back: WorkItem[] = [];
      group.forEach((it, i) => {
        const r = results.results[i] ?? { status: "unsent" };
        const state = this.stateOf(it);
        const key = String(it.pos);
        if (r.status === "sent") {
          state[key] = p === "mailjet" ? "m" : "r";
          if (it.chunk < 0) {
            this.copiesSentNow++;
            this.copiedTo.add(it.email);
          } else this.sentNow++;
        } else if (r.status === "failed") {
          giveBack++;
          refused++;
          const tries = attemptsOf(before[i]) + 1;
          state[key] = tries >= MAX_ATTEMPTS ? "F" : `f${tries}`;
        } else if (r.status === "uncertain") {
          state[key] = "u"; // may have arrived: never again, and its allowance stays used
        } else {
          giveBack++;
          if (before[i]) state[key] = before[i];
          else delete state[key];
          back.push(it); // not tried: back in the queue for the next provider or run
        }
      });
      queue.unshift(...back);
      // Not tried with time left and no reason given: don't keep offering them to the same provider
      if (back.length && !results.providerDown && this.now() <= this.opts.deadline) down.add(p);
      if (refused) {
        this.notes.add(
          `The email service refused ${refused === 1 ? "1 email" : `${refused} emails`}. Refused emails are tried again on later runs, up to ${MAX_ATTEMPTS} times.`,
        );
      }
      if (giveBack) await releaseNewsletterQuota(reservation, giveBack);
      await this.save(chunk);
      if (doc.audience === "checkouts") {
        const refs = group.filter((it) => /^[mr]$/.test(this.stateOf(it)[String(it.pos)] ?? "")).flatMap((it) => this.personOf(it)?.refs ?? []);
        if (refs.length) await markReminded(refs, doc.createdBy || "email list", this.now()).catch((err) => console.error("[newsletterSender] couldn't note who was reminded:", err));
      }
    }
  }

  /** Loads the recipient lists; a run that died mid-call left "c" behind, which become "u" */
  private async load() {
    const { id, doc } = this;
    const n = doc.chunkCount ?? 0;
    const snaps = n > 0 ? await db().getAll(...Array.from({ length: n }, (_, i) => chunkRef(id, i))) : [];
    this.chunks = snaps.map((s) => {
      const c = (s.data() ?? {}) as Partial<ChunkDoc>;
      const emails = Array.isArray(c.emails) ? c.emails : [];
      return { size: emails.length, emails, subscribed: new Set(c.subscribed ?? []), state: { ...(c.state ?? {}) }, people: Array.isArray(c.people) ? c.people : [] };
    });
    this.loaded = true;

    const settle = (state: Record<string, string>) => {
      let changed = false;
      for (const k of Object.keys(state)) {
        if (state[k] === "c") {
          state[k] = "u";
          changed = true;
        }
      }
      return changed;
    };
    await Promise.all(this.chunks.map((c, i) => (settle(c.state) ? chunkRef(id, i).update({ state: c.state }) : null)));
    if (settle(this.copyState)) await campaignRef(id).update({ copyState: this.copyState });
  }

  private async loadMailjetFiles(): Promise<boolean> {
    if (this.mailjetFiles) return true;
    const files: MailjetAttachment[] = [];
    for (const a of this.doc.attachments ?? []) {
      const bytes = await downloadStorageFile(a.path);
      if (!bytes) {
        this.pauseWith = `"${a.filename}" is no longer available. Remove it and attach it again. The email is paused until then.`;
        return false;
      }
      files.push({ ContentType: a.contentType || "application/octet-stream", Filename: a.filename, Base64Content: bytes.toString("base64") });
    }
    const [sample] = await this.render([{ chunk: 0, pos: 0, email: "sample@dineatnight.com" }]);
    this.mailjetPerCall = mailjetMessagesPerCall(
      files.reduce((n, f) => n + f.Base64Content.length, 0),
      Buffer.byteLength(sample.html) + Buffer.byteLength(sample.text),
    );
    this.mailjetFiles = files;
    return true;
  }

  private async fieldsFor(key: CheckoutFollowUpKey): Promise<SiteEmailFields> {
    const cached = this.templateFields.get(key);
    if (cached) return cached;
    const fields = await getSiteEmailFields(key);
    this.templateFields.set(key, fields);
    return fields;
  }

  private personOf(it: WorkItem): CheckoutPerson | undefined {
    return it.chunk >= 0 ? this.chunks[it.chunk]?.people[it.pos] : undefined;
  }

  private render(items: WorkItem[]): Promise<OutgoingEmail[]> {
    const { doc, id } = this;
    return Promise.all(
      items.map(async (it) => {
        // Everyone gets their own unsubscribe link: the list, vendors and copies
        const unsub = await generateUnsubscribeUrl(it.email);
        const person = doc.template ? this.personOf(it) : undefined;
        if (doc.template && person) {
          // "Use a template": their own name and order, in the saved wording
          const key = followUpKeyFor(doc.template, person);
          const r = renderCheckoutFollowUpForSend(key, person, await this.fieldsFor(key), unsub);
          return { to: it.email, subject: r.subject, html: r.html, text: r.text, headers: r.headers, customId: `${id}-${it.chunk}-${it.pos}` };
        }
        const { html, text } = renderBroadcastEmail({
          subject: doc.subject,
          bodyHtml: doc.bodyHtml,
          linkUrl: doc.linkUrl || undefined,
          linkLabel: doc.linkLabel || undefined,
          unsubscribeUrl: unsub,
          audience: doc.audience,
        });
        return { to: it.email, subject: doc.subject, html, text, headers: broadcastHeaders(unsub), customId: `${id}-${it.chunk}-${it.pos}` };
      }),
    );
  }

  /** Spaces calls to each provider (Resend allows 2 requests a second) */
  private async pace(p: EmailProvider) {
    const gap = p === "resend" ? RESEND_GAP_MS : MAILJET_GAP_MS;
    const wait = (this.lastCall[p] ?? 0) + gap - this.now();
    if (wait > 0) await this.sleep(wait);
    this.lastCall[p] = this.now();
  }

  /** One group through one provider. Never throws. */
  private async sendGroup(p: EmailProvider, items: WorkItem[], emails: OutgoingEmail[]): Promise<ProviderBatchResult> {
    const { id } = this;
    if (p === "mailjet") {
      await this.pace("mailjet");
      const timeoutMs = Math.max(5_000, Math.min(60_000, this.opts.deadline + CALL_GRACE_MS - this.now()));
      return sendMailjet(emails, this.mailjetFiles ?? [], { timeoutMs });
    }
    const resend = this.resend;
    if (!resend) return { results: emails.map(() => ({ status: "unsent" as const })), providerDown: true };

    if (this.resendFiles.length === 0) {
      await this.pace("resend");
      const first = items[0];
      const { data, error } = await resend.batch.send(
        emails.map((e) => ({ from: FROM, to: e.to, subject: e.subject, html: e.html, text: e.text, ...(e.headers ? { headers: e.headers } : {}) })),
        // Same key → Resend won't send the same batch twice within 24 hours
        { batchValidation: "permissive", idempotencyKey: `${id}-${first.chunk}-${first.pos}-${items.length}` },
      );
      if (error) {
        console.error(`[newsletterSender] Resend batch for ${id} failed:`, error);
        // No status code = no answer: it may have gone through. Otherwise Resend
        // refused the whole call (key, domain, rate limit, outage): back in the queue.
        const r: SendResult = error.statusCode == null ? { status: "uncertain", error: error.message } : { status: "unsent" };
        return { results: emails.map(() => r), providerDown: true };
      }
      const refused = new Map((data?.errors ?? []).map((e) => [e.index, e.message]));
      if (refused.size) console.error(`[newsletterSender] Resend refused ${refused.size} in a batch for ${id}:`, data?.errors);
      return {
        results: emails.map((_, i): SendResult => (refused.has(i) ? { status: "failed", error: refused.get(i) ?? "" } : { status: "sent" })),
      };
    }

    // Attachments can't go in a Resend batch: one at a time
    const results: SendResult[] = [];
    for (const [i, e] of emails.entries()) {
      if (i > 0 && this.now() > this.opts.deadline) {
        results.push({ status: "unsent" });
        continue;
      }
      await this.pace("resend");
      const it = items[i];
      const { error } = await resend.emails.send(
        { from: FROM, to: e.to, subject: e.subject, html: e.html, text: e.text, attachments: this.resendFiles, ...(e.headers ? { headers: e.headers } : {}) },
        { idempotencyKey: `${id}-${it.chunk}-${it.pos}` },
      );
      if (!error) {
        results.push({ status: "sent" });
        continue;
      }
      console.error(`[newsletterSender] Resend send for ${id} (${it.chunk}-${it.pos}) failed:`, error);
      const code = error.statusCode;
      if (code == null) results.push({ status: "uncertain", error: error.message }); // no answer: may have gone
      else if (code === 401 || code === 403 || code === 429 || code >= 500) results.push({ status: "unsent" });
      else results.push({ status: "failed", error: error.message }); // this email was refused (e.g. 422)
      // No answer, wrong key, unverified domain, rate limit or outage: stop using Resend this run
      if (code == null || code === 401 || code === 403 || code === 429 || code >= 500) {
        while (results.length < emails.length) results.push({ status: "unsent" });
        return { results, providerDown: true };
      }
    }
    return { results };
  }

  /** Skips list recipients who unsubscribed or were removed since the campaign was created */
  private async dropUnsubscribed(items: WorkItem[]): Promise<{ keep: WorkItem[]; skipped: WorkItem[] }> {
    const list = items.filter((it) => it.chunk >= 0 && docSafe(it.email));
    if (list.length === 0) return { keep: items, skipped: [] };
    const gone = new Set<WorkItem>();
    // "Remove from email list" on the page
    const suppressed = await db().getAll(...list.map((it) => db().collection("suppressed_emails").doc(it.email.toLowerCase())));
    suppressed.forEach((s, i) => {
      if (s.exists) gone.add(list[i]);
    });
    if (this.doc.audience === "checkouts") {
      // Paid since the send was queued: nothing to remind them about
      const withOrder = list.filter((it) => !gone.has(it) && this.personOf(it));
      if (withOrder.length) {
        const paid = await paidSince(withOrder.map((it) => ({ email: it.email, eventId: this.personOf(it)!.eventId, refs: this.personOf(it)!.refs })));
        withOrder.forEach((it) => paid.has(it.email.trim().toLowerCase()) && gone.add(it));
      }
    }
    if (this.doc.audience === "subscribers") {
      // The unsubscribe link deletes the subscriber doc (/api/unsubscribe)
      const was = list.filter((it) => !gone.has(it) && this.chunks[it.chunk].subscribed.has(it.pos));
      if (was.length) {
        const subs = await db().getAll(...was.map((it) => db().collection("subscribers").doc(it.email.toLowerCase())));
        subs.forEach((s, i) => {
          if (!s.exists) gone.add(was[i]);
        });
      }
    }
    return { keep: items.filter((it) => !gone.has(it)), skipped: items.filter((it) => gone.has(it)) };
  }

  /** Marks a group "being sent", only while this run still holds the lease and the campaign is active */
  private claim(chunk: number, items: WorkItem[]): Promise<boolean> {
    const { id, leaseId } = this;
    return transaction(async (tx) => {
      const snap = await tx.get(campaignRef(id));
      const d = snap.data() as unknown as CampaignDoc | undefined;
      if (!d || d.leaseId !== leaseId || !d.active) return false;
      const state = chunk < 0 ? this.copyState : this.chunks[chunk].state;
      const next = { ...state };
      for (const it of items) next[String(it.pos)] = "c";
      if (chunk >= 0) tx.update(chunkRef(id, chunk), { state: next });
      else tx.update(campaignRef(id), { copyState: next });
      Object.assign(state, next);
      return true;
    });
  }

  /** Writes one chunk's states (or the copies') and the campaign's progress, together */
  private async save(chunk: number) {
    const { id } = this;
    const progress = this.progress();
    await transaction(async (tx) => {
      if (chunk >= 0) tx.update(chunkRef(id, chunk), { state: this.chunks[chunk].state });
      tx.update(campaignRef(id), {
        ...(chunk < 0 ? { copyState: this.copyState, copiedTo: [...this.copiedTo] } : {}),
        progress,
        recipientCount: progress.sent,
        lastRunAt: this.now(),
      });
    });
  }
}

/** Gives the lease back and sets what happens next. */
async function finishRun(
  id: string,
  leaseId: string,
  r: { reason: StopReason; notes: string[]; pauseWith: string; progress: CampaignProgress | null; now: number },
): Promise<{ status: CampaignStatus; progress: CampaignProgress } | null> {
  return transaction(async (tx) => {
    const snap = await tx.get(campaignRef(id));
    if (!snap.exists) return null;
    const d = snap.data() as unknown as CampaignDoc & { progress: CampaignProgress };
    if (d.leaseId !== leaseId) return null;
    const progress = r.progress ?? d.progress;
    const remaining = progress.pending + progress.copiesPending;

    let status: CampaignStatus = d.status;
    let active = d.active;
    let nextRunAt: number | null = null;
    if (!d.active) {
      // Paused or cancelled by an admin while this ran: leave it that way
    } else if (r.pauseWith) {
      status = "paused";
      active = false;
    } else if (remaining === 0) {
      status = "done";
      active = false;
    } else if (r.reason === "time") {
      status = "sending"; // today's allowance isn't used up: the next request or cron run carries on
      nextRunAt = r.now;
    } else {
      status = "scheduled";
      nextRunAt = nextUtcMidnight(r.now);
    }
    tx.update(campaignRef(id), {
      status,
      active,
      nextRunAt,
      progress,
      recipientCount: progress.sent,
      lastError: r.pauseWith || r.notes.join(" "),
      lastRunAt: r.now,
      leaseId: null,
      leaseUntil: 0,
    });
    return { status, progress };
  });
}

// ── Queue (cron) ─────────────────────────────────────────────────────────────

export interface QueueOutcome {
  campaigns: number;
  sent: number;
  copies: number;
  /** Stopped for time with work left that today's allowance could still cover */
  more: boolean;
}

/** Every active campaign, oldest first, within today's allowance and the time limit. */
export async function processQueue(opts: RunOptions): Promise<QueueOutcome> {
  const now = opts.now ?? Date.now;
  const snap = await db().collection(CAMPAIGNS).where("active", "==", true).get();
  const ids = snap.docs
    .map((d) => ({ id: d.id, createdAtMs: Number((d.data() as Record<string, unknown> | undefined)?.createdAtMs ?? 0) }))
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .map((c) => c.id);

  const out: QueueOutcome = { campaigns: 0, sent: 0, copies: 0, more: false };
  for (const id of ids) {
    if (now() > opts.deadline) {
      out.more = true;
      break;
    }
    const r = await runCampaign(id, opts);
    if (r.ran) out.campaigns++;
    out.sent += r.sentNow;
    out.copies += r.copiesSentNow;
    if (r.reason === "time") {
      out.more = true;
      break;
    }
    // "quota": the rest still get a run, which just marks them scheduled for tomorrow
  }
  return out;
}

// ── Admin actions ────────────────────────────────────────────────────────────

export type CampaignAction = "pause" | "resume" | "cancel";

/** Pause / resume / cancel the rest. Plain-language errors. */
export async function changeCampaign(
  id: string,
  action: CampaignAction,
  now = Date.now(),
): Promise<{ ok: true; status: CampaignStatus } | { ok: false; error: string; status: number }> {
  return transaction(async (tx) => {
    const snap = await tx.get(campaignRef(id));
    const d = snap.data() as unknown as CampaignDoc | undefined;
    if (!snap.exists || !d?.campaign) return { ok: false, status: 404, error: "This email couldn't be found. Refresh the page." };
    if (action === "pause") {
      if (d.status !== "sending" && d.status !== "scheduled") return { ok: false, status: 409, error: "This email isn't waiting to send, so there's nothing to pause." };
      tx.update(campaignRef(id), { status: "paused", active: false, nextRunAt: null });
      return { ok: true, status: "paused" };
    }
    if (action === "resume") {
      if (d.status !== "paused") return { ok: false, status: 409, error: "Only a paused email can be resumed." };
      tx.update(campaignRef(id), { status: "scheduled", active: true, nextRunAt: now, lastError: "" });
      return { ok: true, status: "scheduled" };
    }
    if (d.status === "done" || d.status === "cancelled") return { ok: false, status: 409, error: "This email has nothing left to send." };
    tx.update(campaignRef(id), { status: "cancelled", active: false, nextRunAt: null });
    return { ok: true, status: "cancelled" };
  });
}

/** Deletes a campaign and its recipient lists. Refused while a run is sending it. */
export async function deleteCampaign(id: string, now = Date.now()): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const snap = await campaignRef(id).get();
  if (!snap.exists) return { ok: true };
  const d = snap.data() as unknown as CampaignDoc;
  if (!d.campaign) return { ok: false, status: 400, error: "This email couldn't be deleted. Refresh the page and try again." };
  if ((d.leaseUntil ?? 0) > now) return { ok: false, status: 409, error: "This email is sending right now. Pause it, wait a minute, then delete it." };
  await Promise.all(Array.from({ length: d.chunkCount ?? 0 }, (_, n) => chunkRef(id, n).delete()));
  await campaignRef(id).delete();
  return { ok: true };
}

