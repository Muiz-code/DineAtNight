#!/usr/bin/env node
/**
 * One-time: make small WebP copies of every gallery photo, so the site shows
 * those instead of using Vercel Image Optimization (free plan: 5,000
 * transformations a month). See lib/galleryImages.ts.
 *
 * For each gallery photo without copies yet it:
 *   1. downloads the original (Firebase Storage, or any pasted link)
 *   2. makes WebP copies 480, 960 and 1920px wide with sharp
 *   3. uploads them to gallery/optimized/<doc id>-<width>.webp
 *   4. saves their links on the gallery doc as `optimized`
 *
 * It only ADDS files and a field: originals are never changed or deleted.
 * Undo: delete the gallery/optimized/ folder and the `optimized` field.
 * Safe to run again: photos that already have copies are skipped.
 * New uploads get their copies in the admin, so this only needs running once.
 *
 * Usage (from the project root; reads FIREBASE_SERVICE_ACCOUNT and
 * NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET from .env.local):
 *   node scripts/optimize-gallery-images.mjs              # dry run: counts + a sample
 *   node scripts/optimize-gallery-images.mjs --write      # do it
 *   node scripts/optimize-gallery-images.mjs --write --limit=5   # try a few first
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

const WIDTHS = [480, 960, 1920];
const QUALITY = { 480: 78, 960: 78, 1920: 82 };
const CONCURRENCY = 4;

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const WRITE = !!args.write;
const LIMIT = args.limit ? parseInt(args.limit, 10) : Infinity;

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

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

async function encode(buf) {
  return Promise.all(
    WIDTHS.map(async (width) => ({
      width,
      buf: await sharp(buf, { failOn: "none" })
        .rotate() // respect EXIF orientation
        .resize({ width, withoutEnlargement: true, kernel: sharp.kernel.lanczos3 })
        .webp({ quality: QUALITY[width], smartSubsample: true, effort: 5 })
        .toBuffer(),
    })),
  );
}

/** Upload one copy with a download token; returns its public download link. */
async function upload(objectPath, buf) {
  const token = crypto.randomUUID();
  await bucket.file(objectPath).save(buf, {
    resumable: false,
    metadata: {
      contentType: "image/webp",
      cacheControl: "public, max-age=31536000, immutable",
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });
  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`;
}

async function pool(items, worker) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (i < items.length) await worker(items[i++]);
    }),
  );
}

const snap = await db.collection("gallery").get();
const photos = snap.docs.filter((d) => d.data().type === "photo");
const remaining = photos.filter((d) => {
  const o = d.data().optimized ?? {};
  return !WIDTHS.every((w) => o[`w${w}`]);
});
const todo = remaining.slice(0, LIMIT);

console.log(`\n${WRITE ? "WRITE MODE" : "DRY RUN (add --write to apply)"}`);
console.log(
  `${photos.length} gallery photos, ${photos.length - remaining.length} already done, ${remaining.length} to do` +
    (todo.length < remaining.length ? ` (this run: ${todo.length})` : "") + "\n",
);

const sample = WRITE ? todo : todo.slice(0, 5);
if (!WRITE && sample.length) console.log("Sample of what each photo becomes:");
let done = 0, failed = 0, before = 0, after = 0;

await pool(sample, async (d) => {
  const data = d.data();
  const src = typeof data.src === "string" && data.src ? data.src : data.url;
  try {
    const original = await download(src);
    const copies = await encode(original);
    before += original.length;
    after += copies.find((c) => c.width === 960).buf.length;
    const sizes = copies.map((c) => `${c.width}px ${fmt(c.buf.length)}`).join(", ");
    if (WRITE) {
      const optimized = {};
      for (const c of copies) optimized[`w${c.width}`] = await upload(`gallery/optimized/${d.id}-${c.width}.webp`, c.buf);
      await d.ref.update({ optimized });
    }
    done++;
    console.log(`${WRITE ? "done " : "  "} ${d.id}  original ${fmt(original.length)} → ${sizes}${WRITE ? `  (${done}/${sample.length})` : ""}`);
  } catch (err) {
    failed++;
    console.log(`error ${d.id}: ${err.message} (skipped; it keeps using the normal optimizer)`);
  }
});

console.log(
  `\n${WRITE ? "Made copies for" : "Sampled"} ${done} photo${done !== 1 ? "s" : ""}${failed ? `, ${failed} failed` : ""}.` +
    (done ? ` Grid size (960px): ${fmt(before)} of originals → ${fmt(after)}.` : ""),
);
if (!WRITE) console.log("Nothing was written. Run again with --write to apply.");
process.exit(0);
