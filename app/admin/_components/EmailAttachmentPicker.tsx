"use client";

import { useRef, useState } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import {
  ATTACHMENT_ACCEPT,
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  attachmentListProblem,
  attachmentProblem,
  formatBytes,
  type EmailAttachment,
} from "@/lib/emailAttachments";
import { deleteEmailAttachment, uploadEmailAttachment } from "@/lib/emailUploads";
import { toast } from "./toastStore";

/**
 * Pick files to attach to an admin-written email. Each file is uploaded to
 * Firebase Storage straight away (see lib/emailUploads.ts); the parent gets
 * the uploaded list and sends only the storage paths to the API.
 */
export default function EmailAttachmentPicker({
  value,
  onChange,
  onUploadingChange,
  disabled,
}: {
  value: EmailAttachment[];
  onChange: (attachments: EmailAttachment[]) => void;
  onUploadingChange?: (uploading: boolean) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ id: string; name: string; size: number; progress: number }[]>([]);
  const [error, setError] = useState("");
  // Uploads finish one after another — append each to the latest list, not the one from when it started
  const latest = useRef(value);
  latest.current = value;

  const setPendingList = (update: (p: typeof pending) => typeof pending) =>
    setPending((prev) => {
      const next = update(prev);
      onUploadingChange?.(next.length > 0);
      return next;
    });

  const addFiles = async (files: File[]) => {
    setError("");
    const problem =
      files.map(attachmentProblem).find(Boolean) ??
      attachmentListProblem([...latest.current, ...pending], files);
    if (problem) {
      setError(problem);
      return;
    }
    await Promise.all(
      files.map(async (file) => {
        const id = `${file.name}-${Math.random().toString(36).slice(2)}`;
        setPendingList((p) => [...p, { id, name: file.name, size: file.size, progress: 0 }]);
        try {
          const uploaded = await uploadEmailAttachment(file, (progress) =>
            setPending((p) => p.map((x) => (x.id === id ? { ...x, progress } : x))),
          );
          onChange([...latest.current, uploaded]);
          latest.current = [...latest.current, uploaded];
        } catch (err) {
          console.error("[EmailAttachmentPicker] upload failed:", err);
          toast.error(`"${file.name}" couldn't be uploaded. Please try again.`);
        } finally {
          setPendingList((p) => p.filter((x) => x.id !== id));
        }
      }),
    );
  };

  const remove = (a: EmailAttachment) => {
    onChange(value.filter((x) => x.path !== a.path));
    // Not sent yet, so nothing else uses the file
    void deleteEmailAttachment(a.path);
  };

  const total = value.reduce((n, a) => n + a.size, 0);

  return (
    <div className="space-y-2">
      {(value.length > 0 || pending.length > 0) && (
        <ul className="space-y-1.5">
          {value.map((a) => (
            <li key={a.path} className="flex items-center gap-3 px-3 py-2 rounded-lg border border-white/10 bg-white/[0.03]">
              <FileText className="w-4 h-4 shrink-0 text-[#FFFF00]" />
              <span className="flex-1 min-w-0 truncate text-sm text-gray-200">{a.filename}</span>
              <span className="text-[11px] text-gray-600 shrink-0">{formatBytes(a.size)}</span>
              <button
                type="button"
                onClick={() => remove(a)}
                disabled={disabled}
                aria-label={`Remove ${a.filename}`}
                className="w-6 h-6 rounded-full flex items-center justify-center text-gray-500 hover:text-[#FF3333] disabled:opacity-30"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
          {pending.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2 rounded-lg border border-white/10 bg-white/[0.03]">
              <span className="w-4 h-4 shrink-0 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
              <span className="flex-1 min-w-0 truncate text-sm text-gray-400">{p.name}</span>
              <span className="text-[11px] text-gray-600 shrink-0">{Math.round(p.progress * 100)}%</span>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-3 flex-wrap">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled || value.length + pending.length >= MAX_ATTACHMENTS}
          className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-400 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all disabled:opacity-30 disabled:hover:border-white/10 disabled:hover:text-gray-400"
        >
          <Paperclip className="w-3.5 h-3.5" />Attach files
        </button>
        <p className="text-gray-700 text-xs">
          Up to {MAX_ATTACHMENTS} files, {formatBytes(MAX_TOTAL_ATTACHMENT_BYTES)} in total
          {value.length > 0 ? ` (${formatBytes(total)} used)` : ""} · PDF, Word, Excel, PowerPoint, text or pictures
        </p>
      </div>
      {error && <p className="text-[#FF3333] text-xs">{error}</p>}

      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ATTACHMENT_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) void addFiles(files);
        }}
      />
    </div>
  );
}
