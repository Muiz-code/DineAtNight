#!/usr/bin/env node
/**
 * One-time: shrink the existing vendor and event images the public site shows.
 * (New uploads are shrunk in the browser — lib/shrinkImage.ts. Gallery photos
 * have their own script: optimize-gallery-images.mjs.)
 *
 * Covers: vendors that are approved AND published (logo, main photo, slideshow,
 * product and menu pictures) and every event's image/logo.
 *
 * For each Firebase Storage image that is over 300KB or larger than the size
 * cap it:
 *   1. downloads it and makes a WebP copy (longest side 1600px; menus 2048px,
 *      so text stays readable; event images 1920px, they're shown as banners)
 *   2. uploads the copy next to the original as <name>-shrunk.webp
 *   3. points the vendor / event at the copy
 * Copies that wouldn't be at least 20% smaller are skipped.
 *
 * Originals are never changed or deleted. Every swap (doc, field, old link,
 * new link) is saved to scripts/backups/ so it can be undone.
 *
 * Usage (from the project root; reads FIREBASE_SERVICE_ACCOUNT and
 * NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET from .env.local):
 *   node scripts/shrink-site-images.mjs           # dry run: shows what would change
 *   node scripts/shrink-site-images.mjs --write   # do it
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

const WRITE = process.argv.includes("--write");
const MIN_BYTES = 300 * 1024;
const QUALITY = 82;

function env(name) {
  if (process.env[name]) return process.env[name];
  const file = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(file)) return "";
  const line = fs.readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith(name + "="));
  let v = line ? line.slice(name.length + 1).trim() : "";
  if (/^['"]/.test(v)) v = v.slice(1, -1);
  return v;
}
const serviceAccount = env("FIREBASE_SERVICE_ACCOUNT");
const bucketName = env("NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET");
if (!serviceAccount || !bucketName) {
  console.error("Missing FIREBASE_SERVICE_ACCOUNT or NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET (.env.local).");
  process.exit(1);
}
const app = initializeApp({ credential: cert(JSON.parse(serviceAccount)), storageBucket: bucketName });
const db = getFirestore(app);
const bucket = getStorage(app).bucket();

const fmt = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(2)}MB` : `${Math.round(b / 1024)}KB`);
/** Storage object path from a Firebase download link, or null for other sites. */
const objectPath = (url) => {
  const m = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)/.exec(url ?? "");
  return m ? decodeURIComponent(m[1]) : null;
};

// Which fields to look at, and the size cap for each
const VENDOR_FIELDS = [
  ["logoUrl", 1600], ["imageUrl", 1600], ["imageUrls", 1600], ["productImages", 1600], ["menuImages", 2048],
];
const EVENT_FIELDS = [["imageUrl", 1920], ["logoUrl", 1600]];

const jobs = []; // { ref, label, field, index|null, url, maxSide }
const vendorSnap = await db.collection("vendors").get();
for (const d of vendorSnap.docs) {
  const v = d.data();
  if (!(v.status === "approved" && v.published)) continue;
  for (const [field, maxSide] of VENDOR_FIELDS) {
    const val = v[field];
    if (Array.isArray(val)) val.forEach((url, index) => jobs.push({ ref: d.ref, label: `vendor "${v.brandName}"`, field, index, url, maxSide }));
    else if (typeof val === "string" && val) jobs.push({ ref: d.ref, label: `vendor "${v.brandName}"`, field, index: null, url: val, maxSide });
  }
}
const eventSnap = await db.collection("events").get();
for (const d of eventSnap.docs) {
  const e = d.data();
  for (const [field, maxSide] of EVENT_FIELDS) {
    if (typeof e[field] === "string" && e[field]) jobs.push({ ref: d.ref, label: `event "${e.title}"`, field, index: null, url: e[field], maxSide });
  }
}

// The same file is often used twice (imageUrl and imageUrls[0]): make one copy per file
const copies = new Map(); // object path → { url, before, after } | { skip }
console.log(`\n${WRITE ? "WRITE MODE" : "DRY RUN (add --write to apply)"}\n`);

for (const job of jobs) {
  const p = objectPath(job.url);
  if (!p) continue; // not in our Storage
  if (copies.has(p)) continue;
  try {
    const file = bucket.file(p);
    const [meta] = await file.getMetadata();
    const size = Number(meta.size);
    const [buf] = await file.download();
    const info = await sharp(buf, { failOn: "none" }).metadata();
    const longest = Math.max(info.width ?? 0, info.height ?? 0);
    if (size <= MIN_BYTES && longest <= job.maxSide) {
      copies.set(p, { skip: `already small (${fmt(size)}, ${longest}px)` });
      continue;
    }
    const out = await sharp(buf, { failOn: "none" })
      .rotate()
      .resize({ width: job.maxSide, height: job.maxSide, fit: "inside", withoutEnlargement: true, kernel: sharp.kernel.lanczos3 })
      .webp({ quality: QUALITY, alphaQuality: 100, smartSubsample: true, effort: 5 })
      .toBuffer();
    if (out.length > size * 0.8) {
      copies.set(p, { skip: `copy wouldn't be much smaller (${fmt(size)} → ${fmt(out.length)})` });
      continue;
    }
    let url = null;
    const target = p.replace(/\.[^./]+$/, "") + "-shrunk.webp";
    if (WRITE) {
      const token = crypto.randomUUID();
      await bucket.file(target).save(out, {
        resumable: false,
        metadata: {
          contentType: "image/webp",
          cacheControl: "public, max-age=31536000, immutable",
          metadata: { firebaseStorageDownloadTokens: token },
        },
      });
      url = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(target)}?alt=media&token=${token}`;
    }
    copies.set(p, { url, before: size, after: out.length, longest });
  } catch (err) {
    copies.set(p, { skip: `error: ${err.message}` });
  }
}

// Report + swap links on the docs
const swaps = [];
const byDoc = new Map();
for (const job of jobs) {
  const p = objectPath(job.url);
  const c = p && copies.get(p);
  if (!c) continue;
  const where = `${job.label} ${job.field}${job.index !== null ? `[${job.index}]` : ""}`;
  if (c.skip) {
    console.log(`skip   ${where}: ${c.skip}`);
    continue;
  }
  console.log(`shrink ${where}: ${fmt(c.before)} (${c.longest}px) → ${fmt(c.after)}`);
  swaps.push({ doc: job.ref.path, field: job.field, index: job.index, from: job.url, to: c.url });
  const list = byDoc.get(job.ref.path) ?? { ref: job.ref, jobs: [] };
  list.jobs.push({ ...job, to: c.url });
  byDoc.set(job.ref.path, list);
}

const files = [...copies.values()].filter((c) => !c.skip);
const before = files.reduce((n, c) => n + c.before, 0);
const after = files.reduce((n, c) => n + c.after, 0);

if (WRITE && swaps.length) {
  fs.mkdirSync(path.join(process.cwd(), "scripts", "backups"), { recursive: true });
  const backup = path.join(process.cwd(), "scripts", "backups", `shrink-site-images-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(backup, JSON.stringify(swaps, null, 2));
  for (const { ref, jobs: docJobs } of byDoc.values()) {
    const fresh = (await ref.get()).data();
    const update = {};
    for (const j of docJobs) {
      if (j.index === null) {
        if (fresh[j.field] === j.url) update[j.field] = j.to;
      } else {
        const arr = [...(update[j.field] ?? fresh[j.field] ?? [])];
        if (arr[j.index] === j.url) arr[j.index] = j.to;
        update[j.field] = arr;
      }
    }
    if (Object.keys(update).length) await ref.update(update);
  }
  console.log(`\nBackup of every swap: ${path.relative(process.cwd(), backup)}`);
}

console.log(`\n${files.length} image file${files.length !== 1 ? "s" : ""} ${WRITE ? "shrunk" : "to shrink"}: ${fmt(before)} → ${fmt(after)} (${swaps.length} link${swaps.length !== 1 ? "s" : ""} ${WRITE ? "updated" : "to update"}).`);
if (!WRITE) console.log("Nothing was written. Run again with --write to apply.");
process.exit(0);
