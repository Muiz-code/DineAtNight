"use client";

import { useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import {
  Bold, Italic, Heading2, Heading3, List, ListOrdered, Quote, Link2, Unlink, ImagePlus, Undo2, Redo2,
} from "lucide-react";
import { UploadProblem } from "@/lib/emailUploads";
import { toast } from "./toastStore";

/**
 * Rich text editor for admin-written emails (Tiptap). Bold, italic, two
 * heading sizes, lists, quotes, links and pictures — the same set the server
 * keeps when it sanitizes the email (lib/emailHtml.ts), so what you see here
 * is what gets sent. Pictures are uploaded by `uploadImage` and placed by URL;
 * they can also be pasted or dropped in.
 *
 * The parent owns the HTML (`onChange`); to clear the editor, change its `key`.
 */

type UploadImage = (file: File) => Promise<{ src: string; width?: number }>;

const btn =
  "w-8 h-8 rounded-md flex items-center justify-center text-gray-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-30 disabled:hover:bg-transparent";

/** "dineatnight.com" → "https://dineatnight.com", "hi@x.com" → "mailto:hi@x.com" */
function normaliseHref(input: string): string {
  const v = input.trim();
  if (!v) return "";
  if (/^(https?:\/\/|mailto:)/i.test(v)) return v;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(v)) return `mailto:${v}`;
  return `https://${v.replace(/^\/+/, "")}`;
}

function altFromFileName(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").replace(/^(img|image|dsc|pxl|photo)\s*\d*$/i, "").trim().slice(0, 120);
}

export default function RichTextEditor({
  initialHtml,
  onChange,
  uploadImage,
  onUploadingChange,
  placeholder = "Write your message here…",
}: {
  initialHtml: string;
  onChange: (html: string) => void;
  uploadImage: UploadImage;
  onUploadingChange?: (uploading: boolean) => void;
  placeholder?: string;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState(0);
  const [error, setError] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  // Paste/drop handlers are created once with the editor — they read the latest uploader from here
  const insertImagesRef = useRef<(files: File[]) => void>(() => {});

  const editor = useEditor({
    immediatelyRender: false, // Next renders on the server first
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        code: false,
        codeBlock: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: "https",
          protocols: ["mailto"],
          // Same rule as the server: only web and email links
          isAllowedUri: (url) => /^(https?:\/\/|mailto:)/i.test(url),
        },
      }),
      Image.configure({ allowBase64: false }),
    ],
    content: initialHtml,
    editorProps: {
      attributes: { class: "email-editor-content", "aria-label": "Message" },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
        if (!files.length) return false;
        insertImagesRef.current(files);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = Array.from((event as DragEvent).dataTransfer?.files ?? []).filter((f) => f.type.startsWith("image/"));
        if (!files.length) return false;
        event.preventDefault();
        insertImagesRef.current(files);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => onChange(e.isEmpty ? "" : e.getHTML()),
  });

  const state = useEditorState({
    editor,
    selector: ({ editor: e }: { editor: Editor | null }) => ({
      bold: e?.isActive("bold") ?? false,
      italic: e?.isActive("italic") ?? false,
      h2: e?.isActive("heading", { level: 2 }) ?? false,
      h3: e?.isActive("heading", { level: 3 }) ?? false,
      bullet: e?.isActive("bulletList") ?? false,
      ordered: e?.isActive("orderedList") ?? false,
      quote: e?.isActive("blockquote") ?? false,
      link: e?.isActive("link") ?? false,
      image: e?.isActive("image") ?? false,
      imageAlt: e?.isActive("image") ? String(e.getAttributes("image").alt ?? "") : "",
      empty: e?.isEmpty ?? true,
      canUndo: e?.can().undo() ?? false,
      canRedo: e?.can().redo() ?? false,
    }),
  });

  const changeUploads = (delta: number) =>
    setUploads((n) => {
      const next = n + delta;
      onUploadingChange?.(next > 0);
      return next;
    });

  insertImagesRef.current = async (files: File[]) => {
    if (!editor) return;
    setError("");
    for (const file of files) {
      changeUploads(1);
      try {
        const { src, width } = await uploadImage(file);
        editor.chain().focus().setImage({ src, alt: altFromFileName(file.name), ...(width ? { width } : {}) }).run();
      } catch (err) {
        if (err instanceof UploadProblem) setError(err.message);
        else {
          console.error("[RichTextEditor] image upload failed:", err);
          toast.error("The picture couldn't be uploaded. Please try again.");
        }
      } finally {
        changeUploads(-1);
      }
    }
  };

  const openLink = () => {
    if (!editor) return;
    setLinkValue(String(editor.getAttributes("link").href ?? ""));
    setLinkOpen(true);
  };

  const applyLink = () => {
    if (!editor) return;
    const href = normaliseHref(linkValue);
    if (!href) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
    } else if (editor.state.selection.empty && !editor.isActive("link")) {
      // Nothing selected: add the address itself as the link text
      editor
        .chain()
        .focus()
        .insertContent({ type: "text", text: href.replace(/^mailto:/i, ""), marks: [{ type: "link", attrs: { href } }] })
        .run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    }
    setLinkOpen(false);
    setLinkValue("");
  };

  const tools: { label: string; icon: typeof Bold; active?: boolean; disabled?: boolean; run: () => void }[] = editor
    ? [
        { label: "Bold", icon: Bold, active: state?.bold, run: () => editor.chain().focus().toggleBold().run() },
        { label: "Italic", icon: Italic, active: state?.italic, run: () => editor.chain().focus().toggleItalic().run() },
        { label: "Heading", icon: Heading2, active: state?.h2, run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
        { label: "Small heading", icon: Heading3, active: state?.h3, run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
        { label: "Bulleted list", icon: List, active: state?.bullet, run: () => editor.chain().focus().toggleBulletList().run() },
        { label: "Numbered list", icon: ListOrdered, active: state?.ordered, run: () => editor.chain().focus().toggleOrderedList().run() },
        { label: "Quote", icon: Quote, active: state?.quote, run: () => editor.chain().focus().toggleBlockquote().run() },
        { label: state?.link ? "Edit link" : "Add link", icon: Link2, active: state?.link || linkOpen, run: openLink },
        ...(state?.link ? [{ label: "Remove link", icon: Unlink, run: () => editor.chain().focus().extendMarkRange("link").unsetLink().run() }] : []),
        { label: "Add picture", icon: ImagePlus, disabled: uploads > 0, run: () => fileRef.current?.click() },
        { label: "Undo", icon: Undo2, disabled: !state?.canUndo, run: () => editor.chain().focus().undo().run() },
        { label: "Redo", icon: Redo2, disabled: !state?.canRedo, run: () => editor.chain().focus().redo().run() },
      ]
    : [];

  return (
    <div className="rounded-lg border border-white/10 bg-white/5 focus-within:border-[#FFFF00] transition-all">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-0.5 px-1.5 py-1 border-b border-white/10" role="toolbar" aria-label="Formatting">
        {tools.map(({ label, icon: Icon, active, disabled, run }) => (
          <button
            key={label}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={active ?? undefined}
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()} // keep the text selection
            onClick={run}
            className={btn}
            style={active ? { color: "#FFFF00", background: "rgba(255,255,0,0.08)" } : undefined}
          >
            <Icon className="w-4 h-4" />
          </button>
        ))}
        {uploads > 0 && (
          <span className="ml-2 flex items-center gap-1.5 text-[11px] text-gray-500">
            <span className="w-3 h-3 border border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
            Uploading picture…
          </span>
        )}
      </div>

      {/* Link editor */}
      {linkOpen && (
        <div className="flex items-center gap-2 px-2 py-2 border-b border-white/10">
          <input
            autoFocus
            value={linkValue}
            onChange={(e) => setLinkValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); applyLink(); }
              if (e.key === "Escape") setLinkOpen(false);
            }}
            placeholder="https://… or an email address"
            className="flex-1 min-w-0 px-3 py-1.5 bg-black/40 border border-white/10 rounded-md text-white text-xs focus:outline-none focus:border-[#FFFF00] placeholder:text-gray-700"
          />
          <button type="button" onClick={applyLink} className="px-3 py-1.5 rounded-md text-[10px] font-bold uppercase tracking-widest bg-[#FFFF00] text-black">
            {linkValue.trim() ? "Apply" : "Remove"}
          </button>
          <button type="button" onClick={() => setLinkOpen(false)} className="px-2 py-1.5 text-[10px] uppercase tracking-widest text-gray-500 hover:text-white">
            Cancel
          </button>
        </div>
      )}

      {/* Picture description (alt text), shown when a picture is selected */}
      {state?.image && editor && (
        <div className="flex items-center gap-2 px-2 py-2 border-b border-white/10">
          <label className="text-[10px] text-gray-500 uppercase tracking-widest shrink-0" htmlFor="email-image-alt">
            Picture description
          </label>
          <input
            id="email-image-alt"
            value={state.imageAlt}
            onChange={(e) => editor.chain().updateAttributes("image", { alt: e.target.value.slice(0, 300) }).run()}
            placeholder="e.g. Crowd at the food stalls (shown if the picture doesn't load)"
            className="flex-1 min-w-0 px-3 py-1.5 bg-black/40 border border-white/10 rounded-md text-white text-xs focus:outline-none focus:border-[#FFFF00] placeholder:text-gray-700"
          />
        </div>
      )}

      {/* Text */}
      <div className="relative">
        {state?.empty && (
          <p className="absolute left-4 top-3 text-sm text-gray-700 pointer-events-none select-none">{placeholder}</p>
        )}
        <EditorContent editor={editor} className="email-editor" />
      </div>

      {error && <p className="px-3 pb-2 text-[#FF3333] text-xs">{error}</p>}

      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) insertImagesRef.current(files);
        }}
      />
    </div>
  );
}
