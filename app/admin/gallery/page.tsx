"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  Plus,
  Trash2,
  Camera,
  Film,
  X,
  Images,
  PlusCircle,
  UploadCloud,
  CheckCircle2,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { ref, uploadBytes, uploadBytesResumable, getDownloadURL } from "firebase/storage";
import { galleryFullUrl, galleryVariantUrl, makeVariants, type GalleryVariants } from "@/lib/galleryImages";
import { timestampMillis } from "@/lib/entryWindow";
import { storage } from "@/lib/firebase";
import { getCache, setCache, clearCache } from "@/lib/cache";
import { logAdminAction } from "@/lib/adminLog";
import { toast } from "@/app/admin/_components/toastStore";
import MediaUpload from "@/app/_components/MediaUpload";
import {
  getAllEvents,
  getAllGalleryItems,
  createGalleryItem,
  deleteGalleryItem,
  type DanEvent,
  type DanGalleryItem,
} from "@/lib/firestore";

const ACCENT = "#00FF41";
const CONCURRENT = 5;
const CACHE_KEY = "dan_gallery_items";

/** Folder id for items whose event no longer exists (or never had one) */
const NO_EVENT = "none";
const PAGE = 60;

/** The small copy for grids (about 20 KB instead of the 1–2 MB original). */
const thumbOf = (item: DanGalleryItem) => galleryVariantUrl(item, 480) ?? (typeof item.src === "string" ? item.src : "");

type Folder = {
  id: string;
  title: string;
  /** Up to three newest photos, for the stack */
  covers: string[];
  photos: number;
  videos: number;
  eventMs: number | null;
  latestMs: number;
};

const shortDate = (ms: number) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" });

/** One event's media as a stack of photos; opens the event's folder. */
function FolderCard({ folder, onOpen }: { folder: Folder; onOpen: () => void }) {
  const [front, middle, back] = folder.covers;
  const total = folder.photos + folder.videos;
  const sheet = "absolute inset-x-[7%] top-[8%] bottom-[4%] rounded-xl overflow-hidden border border-white/10 bg-[#141414] transition-transform duration-300 ease-out";
  const img = (src: string) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" loading="lazy" decoding="async" draggable={false} className="w-full h-full object-cover" />
  );
  return (
    <button type="button" onClick={onOpen} className="group text-left focus:outline-none">
      <div className="relative aspect-[4/3]">
        {back && <div className={`${sheet} -rotate-6 opacity-50 group-hover:-rotate-[10deg] group-hover:-translate-x-3`}>{img(back)}</div>}
        {middle && <div className={`${sheet} rotate-[4deg] opacity-75 group-hover:rotate-[8deg] group-hover:translate-x-3`}>{img(middle)}</div>}
        <div className={`${sheet} shadow-[0_12px_30px_rgba(0,0,0,0.6)] group-hover:-translate-y-1.5 group-focus-visible:ring-2 group-focus-visible:ring-[#00FF41]`}>
          {front ? img(front) : (
            <div className="w-full h-full flex items-center justify-center"><Images className="w-8 h-8 text-white/15" /></div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
          <span className="absolute bottom-2.5 right-2.5 flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/70 text-[11px] font-bold text-white tabular-nums">
            <Images className="w-3 h-3" style={{ color: ACCENT }} />{total}
          </span>
        </div>
      </div>
      <div className="mt-3 px-[7%]">
        <p className="text-white text-sm font-semibold leading-snug line-clamp-2 group-hover:text-[#00FF41] transition-colors">{folder.title}</p>
        <p className="text-gray-500 text-xs mt-1">
          {folder.photos} photo{folder.photos !== 1 ? "s" : ""}
          {folder.videos > 0 && ` · ${folder.videos} video${folder.videos !== 1 ? "s" : ""}`}
          {folder.eventMs ? ` · ${shortDate(folder.eventMs)}` : ""}
        </p>
      </div>
    </button>
  );
}

/** Shows more as the admin scrolls near the end of the grid. */
function LoadMoreWhenVisible({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onVisible);
  useEffect(() => {
    cb.current = onVisible;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && cb.current(), { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} className="h-px" aria-hidden />;
}

type FileState = {
  id: string;
  name: string;
  type: "photo" | "video";
  status: "queued" | "uploading" | "done" | "error";
  progress: number;
  url: string;
  caption: string;
  /** Pre-made sizes (so the site doesn't use Vercel image optimization for it) */
  optimized?: GalleryVariants;
};

/**
 * Upload the WebP sizes of a photo next to the original. If they can't be
 * made (e.g. a HEIC photo in Chrome) the photo is still saved and the site
 * falls back to the normal optimizer for it.
 */
async function uploadGalleryVariants(file: File, base: string): Promise<GalleryVariants | undefined> {
  try {
    const variants = await makeVariants(file);
    if (!variants.length) return undefined;
    const urls = await Promise.all(
      variants.map(async ({ width, blob, ext }) => {
        const r = ref(storage, `gallery/optimized/${base}-${width}.${ext}`);
        await uploadBytes(r, blob, {
          contentType: blob.type,
          cacheControl: "public, max-age=31536000, immutable",
        });
        return [`w${width}`, await getDownloadURL(r)] as const;
      }),
    );
    return Object.fromEntries(urls) as GalleryVariants;
  } catch (err) {
    console.error("[gallery] couldn't make the smaller copies of a photo:", err);
    return undefined;
  }
}

type MediaRow = { type: "photo" | "video"; src: string; caption: string };
const EMPTY_ROW: MediaRow = { type: "photo", src: "", caption: "" };

let _uid = 0;
const uid = () => `f${++_uid}`;

/** useSearchParams needs a Suspense boundary */
export default function AdminGalleryPage() {
  return (
    <Suspense fallback={null}>
      <AdminGallery />
    </Suspense>
  );
}

function AdminGallery() {
  const router = useRouter();
  const params = useSearchParams();
  /** The open event folder (?event=…); none open shows every event as a folder */
  const folderId = params.get("event");
  const [items, setItems] = useState<DanGalleryItem[]>([]);
  const [events, setEvents] = useState<DanEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE);
  /** The photo open in the viewer */
  const [previewId, setPreviewId] = useState<string | null>(null);

  /* modal */
  const [showModal, setShowModal] = useState(false);
  const [eventId, setEventId] = useState("");

  /* bulk upload */
  const [fileStates, setFileStates] = useState<FileState[]>([]);
  const [bulkDragging, setBulkDragging] = useState(false);
  const bulkInputRef = useRef<HTMLInputElement>(null);
  const filesMapRef = useRef<Map<string, File>>(new Map()); // id → File
  const queueRef = useRef<string[]>([]); // ids waiting
  const activeRef = useRef(0); // running count

  /* manual rows */
  const [rows, setRows] = useState<MediaRow[]>([{ ...EMPTY_ROW }]);

  /* save / delete */
  const [saving, setSaving] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  /* bulk select */
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);

  /* ── Load (with cache) ────────────────────────────── */
  const load = async (force = false) => {
    setLoading(true);
    try {
      const [evRes, itemRes] = await Promise.allSettled([
        getAllEvents(),
        (async () => {
          if (!force) {
            const cached = getCache<DanGalleryItem[]>(CACHE_KEY);
            if (cached) return cached;
          }
          const fresh = await getAllGalleryItems();
          setCache(CACHE_KEY, fresh);
          return fresh;
        })(),
      ]);
      if (evRes.status === "fulfilled") setEvents(evRes.value);
      if (itemRes.status === "fulfilled") setItems(itemRes.value);
      setLoadError(itemRes.status === "rejected");
      if (itemRes.status === "rejected") {
        console.error("[gallery] failed to load gallery items:", itemRes.reason);
        toast.error("Couldn't load the gallery", { description: "Refresh the page. If it keeps happening, contact the site developer." });
      } else if (evRes.status === "rejected") {
        console.error("[gallery] failed to load events:", evRes.reason);
        toast.error("Couldn't load the events list", { description: "Refresh the page before adding media." });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const folderOf = (i: DanGalleryItem) => (i.eventId && events.some((e) => e.id === i.eventId) ? i.eventId : events.length ? NO_EVENT : i.eventId || NO_EVENT);
  const folders: Folder[] = (() => {
    const map = new Map<string, Folder>();
    for (const item of items) {
      const id = folderOf(item);
      const ev = events.find((e) => e.id === id);
      let fd = map.get(id);
      if (!fd) {
        fd = {
          id,
          title: id === NO_EVENT ? "Not linked to an event" : ev?.title ?? item.eventTitle ?? "Event",
          covers: [],
          photos: 0,
          videos: 0,
          eventMs: ev ? timestampMillis(ev.date) : null,
          latestMs: 0,
        };
        map.set(id, fd);
      }
      if (item.type === "video") fd.videos++;
      else {
        fd.photos++;
        if (fd.covers.length < 3) fd.covers.push(thumbOf(item));
      }
      fd.latestMs = Math.max(fd.latestMs, timestampMillis(item.createdAt) ?? 0);
    }
    // Newest event first; folders without a date go last
    return [...map.values()].sort((a, b) => (b.eventMs ?? 0) - (a.eventMs ?? 0) || b.latestMs - a.latestMs);
  })();
  const folder = folderId ? folders.find((fd) => fd.id === folderId) ?? null : null;
  const filtered = folderId ? items.filter((i) => folderOf(i) === folderId) : [];
  const visible = filtered.slice(0, visibleCount);
  const hasMore = visibleCount < filtered.length;
  const previewIdx = previewId ? filtered.findIndex((i) => i.id === previewId) : -1;
  const previewItem = previewIdx >= 0 ? filtered[previewIdx] : null;

  const openFolder = (id: string | null) => {
    setVisibleCount(PAGE);
    setPreviewId(null);
    setSelectMode(false);
    setSelectedIds(new Set());
    router.push(id ? `/admin/gallery?event=${encodeURIComponent(id)}` : "/admin/gallery", { scroll: true });
  };

  const stepPreview = (dir: 1 | -1) => {
    if (previewIdx < 0) return;
    const next = filtered[previewIdx + dir];
    if (!next?.id) return;
    setPreviewId(next.id);
    if (previewIdx + dir >= visibleCount - 1) setVisibleCount((n) => n + PAGE);
  };

  // Viewer keys: arrows step through, Escape closes
  useEffect(() => {
    if (!previewId) return;
    const onKey = (e: KeyboardEvent) => {
      if (deleteId) return;
      if (e.key === "Escape") setPreviewId(null);
      if (e.key === "ArrowRight") stepPreview(1);
      if (e.key === "ArrowLeft") stepPreview(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const openModal = () => {
    setEventId(folderId && folderId !== NO_EVENT ? folderId : "");
    setFileStates([]);
    filesMapRef.current.clear();
    queueRef.current = [];
    activeRef.current = 0;
    setRows([{ ...EMPTY_ROW }]);
    setShowModal(true);
  };

  /* ── Queue engine ─────────────────────────────────── */
  const patchFile = (id: string, patch: Partial<FileState>) =>
    setFileStates((prev) =>
      prev.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    );

  const startUpload = (id: string) => {
    const file = filesMapRef.current.get(id);
    if (!file) return;
    activeRef.current++;
    patchFile(id, { status: "uploading" });

    const ext = file.name.split(".").pop() ?? "jpg";
    const base = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const filename = `${base}.${ext}`;
    const storageRef = ref(storage, `gallery/${filename}`);
    const task = uploadBytesResumable(storageRef, file);

    task.on(
      "state_changed",
      (snap) => {
        const pct = Math.round((snap.bytesTransferred / snap.totalBytes) * 100);
        patchFile(id, { progress: pct });
      },
      (err) => {
        console.error("[gallery] upload failed:", err);
        patchFile(id, { status: "error" });
        toast.error("Some files couldn't be uploaded", { description: "They're marked in the list. Remove them or add them again." });
        activeRef.current--;
        drainQueue();
      },
      async () => {
        const url = await getDownloadURL(task.snapshot.ref);
        const optimized = file.type.startsWith("image/") ? await uploadGalleryVariants(file, base) : undefined;
        patchFile(id, { status: "done", url, progress: 100, ...(optimized ? { optimized } : {}) });
        activeRef.current--;
        drainQueue();
      },
    );
  };

  const drainQueue = () => {
    while (activeRef.current < CONCURRENT && queueRef.current.length > 0) {
      const next = queueRef.current.shift()!;
      startUpload(next);
    }
  };

  const handleBulkFiles = (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;

    const newStates: FileState[] = arr.map((file) => {
      const id = uid();
      filesMapRef.current.set(id, file);
      return {
        id,
        name: file.name,
        type: file.type.startsWith("video/") ? "video" : "photo",
        status: "queued",
        progress: 0,
        url: "",
        caption: "",
      };
    });

    // add all ids to queue
    queueRef.current.push(...newStates.map((f) => f.id));

    setFileStates((prev) => [...prev, ...newStates]);

    // drain after state is set
    setTimeout(drainQueue, 0);
  };

  const handleBulkDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setBulkDragging(false);
    if (e.dataTransfer.files.length) handleBulkFiles(e.dataTransfer.files);
  };

  /* ── Manual rows ──────────────────────────────────── */
  const updateRow = (i: number, patch: Partial<MediaRow>) =>
    setRows((prev) => prev.map((r, ri) => (ri === i ? { ...r, ...patch } : r)));
  const addRow = () => setRows((prev) => [...prev, { ...EMPTY_ROW }]);
  const removeRow = (i: number) =>
    setRows((prev) => prev.filter((_, ri) => ri !== i));

  /* ── Derived counts ───────────────────────────────── */
  const doneFiles = fileStates.filter((f) => f.status === "done");
  const queuedFiles = fileStates.filter((f) => f.status === "queued");
  const uploadingNow = fileStates.filter((f) => f.status === "uploading");
  const errorFiles = fileStates.filter((f) => f.status === "error");
  const anyUploading = queuedFiles.length > 0 || uploadingNow.length > 0;
  const validRows = rows.filter((r) => r.src);
  const totalReady = doneFiles.length + validRows.length;
  const canSave = eventId !== "" && totalReady > 0 && !anyUploading;
  const overallPct =
    fileStates.length === 0
      ? 0
      : Math.round(
          fileStates.reduce(
            (s, f) => s + (f.status === "done" ? 100 : f.progress),
            0,
          ) / fileStates.length,
        );

  /* ── Save ─────────────────────────────────────────── */
  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const ev = events.find((e) => e.id === eventId);
      const all = [
        ...doneFiles.map((f) => ({
          type: f.type,
          src: f.url,
          caption: f.caption,
          optimized: f.optimized,
        })),
        ...validRows.map((r) => ({
          type: r.type,
          src: r.src,
          caption: r.caption,
          optimized: undefined,
        })),
      ];
      await Promise.all(
        all.map((item) =>
          createGalleryItem({
            eventId,
            eventTitle: ev?.title ?? "",
            type: item.type,
            url: item.src,
            caption: item.caption || "",
            src: item.src,
            // Firestore rejects undefined fields: only add it when there is one
            ...(item.optimized ? { optimized: item.optimized } : {}),
          }),
        ),
      );
      await logAdminAction(
        "UPLOAD_GALLERY",
        `Uploaded ${all.length} item${all.length !== 1 ? "s" : ""} to gallery for "${ev?.title ?? eventId}"`,
        { type: "gallery", id: eventId, name: ev?.title },
      );
      clearCache(CACHE_KEY);
      setShowModal(false);
      toast.success("Saved to the gallery", { description: `${all.length} item${all.length !== 1 ? "s" : ""} added to ${ev?.title ?? "the event"}.` });
      await load(true);
    } catch (err) {
      console.error("[gallery] save failed:", err);
      toast.error("Couldn't save to the gallery. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  /* ── Delete ───────────────────────────────────────── */
  const handleDelete = async (id: string) => {
    setDeleting(true);
    try {
      const item = items.find((i) => i.id === id);
      await deleteGalleryItem(id);
      await logAdminAction(
        "DELETE_GALLERY",
        `Deleted gallery item "${item?.caption ?? id}"`,
        { type: "gallery", id, name: item?.caption },
      );
      clearCache(CACHE_KEY);
      setDeleteId(null);
      // Keep the viewer open on the next photo, if there is one
      if (previewId === id) {
        const idx = filtered.findIndex((i) => i.id === id);
        setPreviewId(filtered[idx + 1]?.id ?? filtered[idx - 1]?.id ?? null);
      }
      toast.success("Deleted from the gallery");
      await load(true);
    } catch (err) {
      console.error("[gallery] delete failed:", err);
      toast.error("Couldn't delete this item. Please try again.");
    } finally {
      setDeleting(false);
    }
  };

  /* ── Bulk delete ───────────────────────────────────── */
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    setBulkDeleting(true);
    const count = selectedIds.size;
    try {
      await Promise.all(
        Array.from(selectedIds).map((id) => deleteGalleryItem(id)),
      );
      await logAdminAction(
        "DELETE_GALLERY",
        `Bulk deleted ${selectedIds.size} gallery item${selectedIds.size !== 1 ? "s" : ""}`,
        { type: "gallery", id: "bulk", name: `${selectedIds.size} items` },
      );
      clearCache(CACHE_KEY);
      exitSelectMode();
      toast.success(`${count} item${count !== 1 ? "s" : ""} deleted`);
      await load(true);
    } catch (err) {
      console.error("[gallery] bulk delete failed:", err);
      clearCache(CACHE_KEY);
      toast.error("Couldn't delete all of them. Please try again.");
      await load(true);
    } finally {
      setBulkDeleting(false);
    }
  };

  return (
    <div className="w-full space-y-6">
      {/* ── Header ── */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          {folderId ? (
            <>
              <button
                onClick={() => openFolder(null)}
                className="flex items-center gap-1 text-xs font-bold uppercase tracking-widest text-gray-500 hover:text-white transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> All events
              </button>
              <h1 className="mt-2 text-xl sm:text-2xl font-bold text-white leading-tight">{folder?.title ?? "Event"}</h1>
              <p className="text-gray-500 text-xs mt-1">
                {folder
                  ? `${folder.photos} photo${folder.photos !== 1 ? "s" : ""}${folder.videos ? ` · ${folder.videos} video${folder.videos !== 1 ? "s" : ""}` : ""}${folder.eventMs ? ` · ${shortDate(folder.eventMs)}` : ""}`
                  : loading ? "Loading…" : "Nothing in this folder"}
              </p>
            </>
          ) : (
            <>
              <h1
                className="text-2xl font-bold uppercase tracking-widest"
                style={{ color: ACCENT, textShadow: `0 0 20px ${ACCENT}60` }}
              >
                Gallery
              </h1>
              <p className="text-gray-600 text-xs mt-0.5">
                {items.length} media items · {folders.length} event{folders.length !== 1 ? "s" : ""}. Open an event to see, add or delete its photos.
              </p>
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          {selectMode ? (
            <>
              <button
                onClick={exitSelectMode}
                className="flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest transition-all border"
                style={{ borderColor: "rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.5)" }}
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  const allIds = filtered.map((i) => i.id).filter((id): id is string => !!id);
                  const allSelected = allIds.every((id) => selectedIds.has(id));
                  setSelectedIds(allSelected ? new Set() : new Set(allIds));
                }}
                className="flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest transition-all border"
                style={{ borderColor: "rgba(255,255,255,0.15)", color: "rgba(255,255,255,0.6)" }}
              >
                {filtered.length > 0 && filtered.every((i) => !!i.id && selectedIds.has(i.id)) ? "Deselect All" : "Select All"}
              </button>
              {selectedIds.size > 0 && (
                <button
                  onClick={handleBulkDelete}
                  disabled={bulkDeleting}
                  className="flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest transition-all disabled:opacity-50"
                  style={{ background: "#FF3333", color: "#fff" }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {bulkDeleting ? "Deleting…" : `Delete ${selectedIds.size}`}
                </button>
              )}
            </>
          ) : (
            <>
              {folderId && filtered.length > 0 && (
                <button
                  onClick={() => setSelectMode(true)}
                  className="flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest transition-all border"
                  style={{ borderColor: "rgba(255,255,255,0.12)", color: "rgba(255,255,255,0.4)" }}
                >
                  Select
                </button>
              )}
              <button
                onClick={openModal}
                className="flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold uppercase tracking-widest transition-all border"
                style={{ borderColor: ACCENT, color: ACCENT, boxShadow: `0 0 14px ${ACCENT}30`, background: `${ACCENT}10` }}
              >
                <Plus className="w-3.5 h-3.5" />
                Add Media
              </button>
            </>
          )}
        </div>
      </div>

      {/* ── Folders / photos ── */}
      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-x-6 gap-y-8">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i}>
              <div className="aspect-[4/3] rounded-xl animate-pulse" style={{ background: "rgba(255,255,255,0.04)" }} />
              <div className="mt-3 h-3 w-2/3 rounded animate-pulse" style={{ background: "rgba(255,255,255,0.04)" }} />
            </div>
          ))}
        </div>
      ) : (folderId ? filtered.length === 0 : folders.length === 0) ? (
        <div
          className="flex flex-col items-center justify-center py-20 rounded-2xl border"
          style={{ borderColor: "rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" }}
        >
          <Images className="w-10 h-10 mb-3" style={{ color: "rgba(255,255,255,0.15)" }} />
          {loadError ? (
            <>
              <p className="text-gray-600 text-sm">The gallery couldn&apos;t be loaded.</p>
              <button onClick={() => load(true)} className="mt-3 px-4 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
                Try again
              </button>
            </>
          ) : folderId ? (
            <>
              <p className="text-gray-600 text-sm">No media in this event yet.</p>
              <button onClick={() => openFolder(null)} className="mt-3 text-xs font-bold uppercase tracking-widest text-gray-400 hover:text-white">
                Back to all events
              </button>
            </>
          ) : (
            <p className="text-gray-600 text-sm">No media yet — add the first one</p>
          )}
        </div>
      ) : !folderId ? (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-x-6 gap-y-8">
          {folders.map((fd) => (
            <FolderCard key={fd.id} folder={fd} onOpen={() => openFolder(fd.id)} />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 2xl:grid-cols-8 gap-1.5 sm:gap-2">
          {visible.map((item) => {
            const isSelected = !!item.id && selectedIds.has(item.id);
            return (
              <div
                key={item.id}
                className="relative group aspect-square rounded-lg overflow-hidden cursor-pointer"
                style={{ background: "#141414", boxShadow: isSelected ? "inset 0 0 0 3px #FF3333" : "none" }}
                onClick={() => item.id && (selectMode ? toggleSelect(item.id) : setPreviewId(item.id))}
                title={item.caption || undefined}
              >
                {item.type === "video" ? (
                  <>
                    <video src={item.src as string} className="w-full h-full object-cover" muted playsInline preload="metadata" />
                    <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-black/70 text-[10px] font-bold uppercase" style={{ color: ACCENT }}>
                      <Film className="w-3 h-3" /> Video
                    </span>
                  </>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={thumbOf(item)}
                    alt={item.caption}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    style={{ opacity: 0, transition: "opacity 0.25s ease, transform 0.3s ease" }}
                    onLoad={(e) => {
                      e.currentTarget.style.opacity = "1";
                    }}
                  />
                )}
                {selectMode ? (
                  <div
                    className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full border-2 flex items-center justify-center"
                    style={{ borderColor: isSelected ? "#FF3333" : "rgba(255,255,255,0.7)", background: isSelected ? "#FF3333" : "rgba(0,0,0,0.5)" }}
                  >
                    {isSelected && <span className="text-white text-[10px] font-bold leading-none">✓</span>}
                  </div>
                ) : (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (item.id) setDeleteId(item.id);
                    }}
                    aria-label="Delete"
                    className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all"
                    style={{ background: "rgba(255,51,51,0.85)" }}
                  >
                    <Trash2 className="w-3.5 h-3.5 text-white" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* More photos load as you scroll */}
      {folderId && hasMore && (
        <>
          <LoadMoreWhenVisible onVisible={() => setVisibleCount((n) => n + PAGE)} />
          <p className="text-center text-gray-600 text-xs">Loading more… {filtered.length - visibleCount} left</p>
        </>
      )}

      {/* ── Photo viewer ── */}
      <AnimatePresence>
        {previewItem && (
          <motion.div
            className="fixed inset-0 z-[60] flex flex-col bg-black/95 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setPreviewId(null)}
          >
            <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3" onClick={(e) => e.stopPropagation()}>
              <p className="text-gray-400 text-xs tabular-nums">
                {previewIdx + 1} of {filtered.length}
                {previewItem.caption ? <span className="text-gray-200"> · {previewItem.caption}</span> : null}
              </p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => previewItem.id && setDeleteId(previewItem.id)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-widest border border-[#FF3333]/40 text-[#FF3333] hover:bg-[#FF3333]/10 transition-all"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
                <button onClick={() => setPreviewId(null)} aria-label="Close" className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center text-gray-400 hover:text-white">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="relative flex-1 min-h-0 flex items-center justify-center px-2 sm:px-16 pb-6">
              {previewItem.type === "video" ? (
                <video
                  key={previewItem.id}
                  src={previewItem.src as string}
                  controls
                  autoPlay
                  playsInline
                  className="max-w-full max-h-full rounded-lg"
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <div className="relative w-full h-full">
                  {/* The small copy shows at once; the large one replaces it when loaded */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img key={`${previewItem.id}-s`} src={thumbOf(previewItem)} alt="" className="absolute inset-0 w-full h-full object-contain blur-[2px]" />
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    key={`${previewItem.id}-l`}
                    src={galleryFullUrl(previewItem)}
                    alt={previewItem.caption}
                    decoding="async"
                    className="absolute inset-0 w-full h-full object-contain"
                    style={{ opacity: 0, transition: "opacity 0.2s ease" }}
                    onLoad={(e) => {
                      e.currentTarget.style.opacity = "1";
                    }}
                  />
                </div>
              )}
              {previewIdx > 0 && (
                <button
                  onClick={(e) => { e.stopPropagation(); stepPreview(-1); }}
                  aria-label="Previous"
                  className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/60 border border-white/10 flex items-center justify-center text-white hover:border-white/30"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}
              {previewIdx < filtered.length - 1 && (
                <button
                  onClick={(e) => { e.stopPropagation(); stepPreview(1); }}
                  aria-label="Next"
                  className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/60 border border-white/10 flex items-center justify-center text-white hover:border-white/30"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Add Modal ── */}
      <AnimatePresence>
        {showModal && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center px-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => !anyUploading && setShowModal(false)}
            />
            <motion.div
              className="relative w-full max-w-2xl rounded-2xl border flex flex-col"
              style={{
                background: "#0d0d0d",
                borderColor: `${ACCENT}30`,
                maxHeight: "92vh",
              }}
              initial={{ scale: 0.94, y: 16 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.94, y: 16 }}
            >
              {/* Header */}
              <div
                className="flex items-center justify-between px-6 pt-5 pb-4 border-b shrink-0"
                style={{ borderColor: "rgba(255,255,255,0.06)" }}
              >
                <div>
                  <h2
                    className="text-sm font-bold uppercase tracking-widest"
                    style={{ color: ACCENT }}
                  >
                    Add Media
                  </h2>
                  {fileStates.length > 0 && (
                    <p className="text-[10px] text-gray-600 mt-0.5">
                      {doneFiles.length} done · {uploadingNow.length} uploading
                      · {queuedFiles.length} queued
                      {errorFiles.length > 0 &&
                        ` · ${errorFiles.length} failed`}
                    </p>
                  )}
                </div>
                <button
                  onClick={() => !anyUploading && setShowModal(false)}
                  disabled={anyUploading}
                >
                  <X className="w-4 h-4 text-gray-600 hover:text-white transition-colors" />
                </button>
              </div>

              {/* Overall progress bar */}
              {fileStates.length > 0 && (
                <div className="px-6 pt-3 shrink-0">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] text-gray-600 uppercase tracking-widest">
                      {doneFiles.length} / {fileStates.length} files
                    </span>
                    <span
                      className="text-[10px] font-bold"
                      style={{ color: ACCENT }}
                    >
                      {overallPct}%
                    </span>
                  </div>
                  <div
                    className="w-full h-1.5 rounded-full overflow-hidden"
                    style={{ background: "rgba(255,255,255,0.06)" }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{ width: `${overallPct}%`, background: ACCENT }}
                    />
                  </div>
                </div>
              )}

              {/* Scrollable body */}
              <div className="overflow-y-auto flex-1 px-6 py-5 space-y-5">
                {/* Event selector */}
                <div className="space-y-1.5">
                  <label className="text-[10px] uppercase tracking-widest text-gray-600">
                    Event *
                  </label>
                  <select
                    value={eventId}
                    onChange={(e) => setEventId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-lg text-sm text-white border outline-none"
                    style={{
                      background: "#1a1a1a",
                      borderColor: "rgba(255,255,255,0.1)",
                    }}
                  >
                    <option value="">Select an event…</option>
                    {events.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.title}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Bulk drop zone */}
                <div>
                  <label className="text-[10px] uppercase tracking-widest text-gray-600 mb-1.5 block">
                    Bulk Upload{" "}
                    <span className="text-gray-700 normal-case">
                      — select as many files as you want
                    </span>
                  </label>
                  <div
                    className="rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-2 py-8 cursor-pointer transition-all"
                    style={{
                      borderColor: bulkDragging
                        ? ACCENT
                        : "rgba(255,255,255,0.1)",
                      background: bulkDragging ? `${ACCENT}06` : "transparent",
                    }}
                    onClick={() => bulkInputRef.current?.click()}
                    onDrop={handleBulkDrop}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setBulkDragging(true);
                    }}
                    onDragLeave={() => setBulkDragging(false)}
                  >
                    <UploadCloud
                      className="w-7 h-7"
                      style={{
                        color: bulkDragging ? ACCENT : "rgba(255,255,255,0.2)",
                      }}
                    />
                    <p
                      className="text-sm font-medium"
                      style={{ color: "rgba(255,255,255,0.6)" }}
                    >
                      <span style={{ color: ACCENT }}>Click to browse</span> or
                      drag &amp; drop
                    </p>
                    <p className="text-[10px] text-gray-700">
                      Photos &amp; videos · {CONCURRENT} upload simultaneously ·
                      no file limit
                    </p>
                    <input
                      ref={bulkInputRef}
                      type="file"
                      accept="image/*,video/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) handleBulkFiles(e.target.files);
                        e.target.value = "";
                      }}
                    />
                  </div>
                </div>

                {/* File list */}
                {fileStates.length > 0 && (
                  <div>
                    {/* In-progress list */}
                    {fileStates.some((f) => f.status !== "done") && (
                      <div
                        className="rounded-xl border overflow-hidden mb-4"
                        style={{ borderColor: "rgba(255,255,255,0.07)" }}
                      >
                        {fileStates
                          .filter((f) => f.status !== "done")
                          .map((f) => (
                            <div
                              key={f.id}
                              className="flex items-center gap-3 px-4 py-2.5 border-b last:border-0"
                              style={{ borderColor: "rgba(255,255,255,0.05)" }}
                            >
                              <div className="w-5 h-5 shrink-0 flex items-center justify-center">
                                {f.status === "uploading" ? (
                                  <svg
                                    className="w-4 h-4 -rotate-90"
                                    viewBox="0 0 20 20"
                                  >
                                    <circle
                                      cx="10"
                                      cy="10"
                                      r="8"
                                      fill="none"
                                      stroke="rgba(255,255,255,0.1)"
                                      strokeWidth="2.5"
                                    />
                                    <circle
                                      cx="10"
                                      cy="10"
                                      r="8"
                                      fill="none"
                                      stroke={ACCENT}
                                      strokeWidth="2.5"
                                      strokeLinecap="round"
                                      strokeDasharray={`${f.progress * 0.503} 50.3`}
                                      style={{
                                        transition: "stroke-dasharray 0.2s",
                                      }}
                                    />
                                  </svg>
                                ) : f.status === "error" ? (
                                  <AlertCircle className="w-4 h-4 text-[#FF3333]" />
                                ) : (
                                  <div className="w-3 h-3 rounded-full border border-gray-700" />
                                )}
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-xs text-gray-400 truncate">
                                  {f.name}
                                </p>
                                <p
                                  className="text-[10px] capitalize"
                                  style={{
                                    color:
                                      f.status === "error"
                                        ? "#FF3333"
                                        : f.status === "uploading"
                                          ? ACCENT
                                          : "rgba(255,255,255,0.25)",
                                  }}
                                >
                                  {f.status === "uploading"
                                    ? `${f.progress}%`
                                    : f.status}
                                </p>
                              </div>
                              <span
                                className="text-[9px] uppercase tracking-widest px-1.5 py-0.5 rounded"
                                style={{
                                  background: "rgba(255,255,255,0.06)",
                                  color: "rgba(255,255,255,0.3)",
                                }}
                              >
                                {f.type}
                              </span>
                            </div>
                          ))}
                      </div>
                    )}

                    {/* Done — thumbnail grid + captions */}
                    {doneFiles.length > 0 && (
                      <div>
                        <p className="text-[10px] uppercase tracking-widest text-gray-600 mb-2">
                          {doneFiles.length} ready · Add captions{" "}
                          <span className="text-gray-700 normal-case">
                            (optional)
                          </span>
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          {fileStates.map((f) =>
                            f.status !== "done" ? null : (
                              <div
                                key={f.id}
                                className="rounded-lg overflow-hidden border"
                                style={{
                                  borderColor: "rgba(255,255,255,0.08)",
                                }}
                              >
                                <div className="aspect-video relative bg-white/[0.03]">
                                  {f.type === "video" ? (
                                    <video
                                      src={f.url}
                                      className="w-full h-full object-cover"
                                      muted
                                      playsInline
                                      preload="metadata"
                                    />
                                  ) : (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      src={f.url}
                                      alt=""
                                      loading="lazy"
                                      decoding="async"
                                      className="w-full h-full object-cover"
                                    />
                                  )}
                                  <div className="absolute inset-0 flex items-end justify-end p-1.5">
                                    <CheckCircle2
                                      className="w-4 h-4 drop-shadow"
                                      style={{ color: ACCENT }}
                                    />
                                  </div>
                                </div>
                                <input
                                  type="text"
                                  placeholder="Caption…"
                                  value={f.caption}
                                  onChange={(e) =>
                                    patchFile(f.id, { caption: e.target.value })
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs text-white border-t outline-none placeholder-gray-700"
                                  style={{
                                    background: "#111",
                                    borderColor: "rgba(255,255,255,0.07)",
                                  }}
                                />
                              </div>
                            ),
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Divider */}
                <div className="flex items-center gap-3">
                  <div
                    className="flex-1 h-px"
                    style={{ background: "rgba(255,255,255,0.06)" }}
                  />
                  <span className="text-[10px] text-gray-700 uppercase tracking-widest">
                    or add individually
                  </span>
                  <div
                    className="flex-1 h-px"
                    style={{ background: "rgba(255,255,255,0.06)" }}
                  />
                </div>

                {/* Manual rows */}
                <div className="space-y-4">
                  {rows.map((row, i) => (
                    <div
                      key={i}
                      className="rounded-xl border p-4 space-y-3"
                      style={{
                        borderColor: "rgba(255,255,255,0.08)",
                        background: "rgba(255,255,255,0.02)",
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className="text-[10px] uppercase tracking-widest font-bold"
                          style={{ color: ACCENT }}
                        >
                          Item {i + 1}
                        </span>
                        {rows.length > 1 && (
                          <button
                            onClick={() => removeRow(i)}
                            className="w-6 h-6 rounded-full flex items-center justify-center"
                            style={{
                              background: "rgba(255,51,51,0.15)",
                              color: "#FF3333",
                            }}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      <div className="flex gap-2">
                        {(["photo", "video"] as const).map((t) => (
                          <button
                            key={t}
                            onClick={() => updateRow(i, { type: t })}
                            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-bold uppercase tracking-widest border transition-all"
                            style={{
                              borderColor:
                                row.type === t
                                  ? ACCENT
                                  : "rgba(255,255,255,0.1)",
                              color:
                                row.type === t
                                  ? ACCENT
                                  : "rgba(255,255,255,0.35)",
                              background:
                                row.type === t ? `${ACCENT}12` : "transparent",
                            }}
                          >
                            {t === "photo" ? (
                              <Camera className="w-3 h-3" />
                            ) : (
                              <Film className="w-3 h-3" />
                            )}
                            {t}
                          </button>
                        ))}
                      </div>
                      <MediaUpload
                        value={row.src}
                        mediaType={row.type}
                        onChange={(url) => updateRow(i, { src: url })}
                        folder="gallery"
                      />
                      <input
                        type="text"
                        placeholder="Caption…"
                        value={row.caption}
                        onChange={(e) =>
                          updateRow(i, { caption: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-lg text-sm text-white border outline-none placeholder-gray-700"
                        style={{
                          background: "#1a1a1a",
                          borderColor: "rgba(255,255,255,0.1)",
                        }}
                      />
                    </div>
                  ))}
                  <button
                    onClick={addRow}
                    className="w-full py-2.5 rounded-xl border-dashed border text-xs font-bold uppercase tracking-widest flex items-center justify-center gap-2 hover:opacity-80 transition-all"
                    style={{ borderColor: `${ACCENT}40`, color: `${ACCENT}80` }}
                  >
                    <PlusCircle className="w-3.5 h-3.5" />
                    Add Another
                  </button>
                </div>
              </div>

              {/* Footer */}
              <div
                className="px-6 py-4 border-t shrink-0 space-y-2"
                style={{ borderColor: "rgba(255,255,255,0.06)" }}
              >
                {anyUploading && (
                  <p className="text-[10px] text-center text-gray-600 uppercase tracking-widest">
                    {uploadingNow.length} uploading · {queuedFiles.length}{" "}
                    queued — please wait
                  </p>
                )}
                <button
                  onClick={handleSave}
                  disabled={saving || !canSave}
                  className="w-full py-3 rounded-full text-xs font-bold uppercase tracking-widest transition-all disabled:opacity-40"
                  style={{ background: ACCENT, color: "#000" }}
                >
                  {saving
                    ? "Saving…"
                    : anyUploading
                      ? `Uploading… (${overallPct}%)`
                      : `Save ${totalReady} Item${totalReady !== 1 ? "s" : ""} to Gallery`}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Delete Confirm ── */}
      <AnimatePresence>
        {deleteId && (
          <motion.div
            className="fixed inset-0 z-[70] flex items-center justify-center px-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => setDeleteId(null)}
            />
            <motion.div
              className="relative w-full max-w-xs rounded-2xl border p-6 text-center space-y-4"
              style={{
                background: "#0d0d0d",
                borderColor: "rgba(255,51,51,0.3)",
              }}
              initial={{ scale: 0.94 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.94 }}
            >
              <p className="text-white text-sm font-semibold">
                Delete this media?
              </p>
              <p className="text-gray-600 text-xs">This cannot be undone.</p>
              <div className="flex gap-3">
                <button
                  onClick={() => setDeleteId(null)}
                  className="flex-1 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest border"
                  style={{
                    borderColor: "rgba(255,255,255,0.12)",
                    color: "rgba(255,255,255,0.5)",
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleDelete(deleteId)}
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
