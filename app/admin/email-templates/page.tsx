"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Lock,
  Mail,
  MessageSquare,
  Newspaper,
  RotateCcw,
  Save,
  ShoppingBag,
  Store,
  Ticket,
  type LucideIcon,
} from "lucide-react";
import { logAdminAction } from "@/lib/adminLog";
import { diffObjects } from "@/lib/logChanges";
import { toast } from "@/app/admin/_components/toastStore";
import { useConfirm } from "@/app/_components/ConfirmDialog";
import {
  SITE_EMAILS,
  SITE_EMAIL_GROUPS,
  defaultFields,
  findGaps,
  findUnknownPlaceholders,
  isSiteEmailKey,
  sameFields,
  siteEmailDef,
  type FieldDef,
  type SiteEmailFields,
  type SiteEmailKey,
} from "@/lib/siteEmailTemplates";

type Stored = {
  key: SiteEmailKey;
  fields: SiteEmailFields;
  isDefault: boolean;
  updatedAt: number | null;
  updatedBy: string | null;
};

const inputCls =
  "w-full px-3 py-2.5 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700";

const GROUP_ICONS: Record<(typeof SITE_EMAIL_GROUPS)[number], LucideIcon> = {
  Vendors: Store,
  Tickets: Ticket,
  Newsletter: Newspaper,
  Shop: ShoppingBag,
  Contact: MessageSquare,
};

const labelOf = (key: SiteEmailKey) => {
  const def = siteEmailDef(key);
  return `${def.group} — ${def.label}`;
};

/** Required fields left blank, as plain-language messages. */
const missingFields = (key: SiteEmailKey, fields: SiteEmailFields) =>
  siteEmailDef(key)
    .fields.filter((f) => f.required && !(fields[f.key] ?? "").trim())
    .map((f) => f.label);

export default function AdminEmailTemplatesPage() {
  const [stored, setStored] = useState<Record<SiteEmailKey, Stored> | null>(null);
  const [loadError, setLoadError] = useState("");
  const [key, setKey] = useState<SiteEmailKey>("vendor_standard");
  const [draft, setDraft] = useState<SiteEmailFields | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [previewError, setPreviewError] = useState("");
  const { confirm, dialog } = useConfirm();
  // The field placeholders are inserted into (the last one typed in)
  const lastField = useRef<{ key: string; el: HTMLInputElement | HTMLTextAreaElement } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/email-templates", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.emails)) throw new Error(data.error ?? `HTTP ${res.status}`);
      const byKey = Object.fromEntries(data.emails.map((t: Stored) => [t.key, t])) as Record<SiteEmailKey, Stored>;
      setStored(byKey);
      return byKey;
    } catch (err) {
      console.error("[email-templates] load failed:", err);
      setLoadError("Could not load the emails.");
      toast.error("Could not load the emails.", { description: "Refresh the page. If it keeps happening, contact the site developer." });
      return null;
    }
  }, []);

  useEffect(() => {
    // ?email=<key> opens that email (e.g. from the vendor approval window)
    const wanted = new URLSearchParams(window.location.search).get("email");
    const first: SiteEmailKey = isSiteEmailKey(wanted) ? wanted : "vendor_standard";
    load().then((byKey) => {
      if (!byKey) return;
      setKey(first);
      setDraft(byKey[first].fields);
    });
  }, [load]);

  const def = siteEmailDef(key);
  const current = stored?.[key];
  const dirty = !!(current && draft && !sameFields(key, current.fields, draft));
  const unknown = draft ? findUnknownPlaceholders(key, draft) : [];
  const missing = draft ? missingFields(key, draft) : [];
  const gaps = draft && def.gapsBlockSending ? findGaps(key, draft) : [];
  const canSave = dirty && unknown.length === 0 && missing.length === 0;

  const switchTo = async (next: SiteEmailKey) => {
    if (next === key || !stored) return;
    if (dirty) {
      const ok = await confirm({
        title: "Discard changes?",
        message: `Your unsaved edits to the ${labelOf(key)} email will be lost.`,
        confirmLabel: "Discard",
        danger: true,
      });
      if (!ok) return;
    }
    lastField.current = null;
    setKey(next);
    setDraft(stored[next].fields);
    setPreview(null);
  };

  // Live preview, debounced while typing
  const reqId = useRef(0);
  useEffect(() => {
    if (!draft) return;
    const id = ++reqId.current;
    const t = setTimeout(async () => {
      try {
        const res = await fetch("/api/admin/email-templates/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key, fields: draft }),
        });
        const data = await res.json();
        if (id !== reqId.current) return;
        if (!res.ok) {
          console.error("[email-templates] preview failed:", data.error ?? res.status);
          setPreviewError("The preview couldn't be shown. Your text is fine; try again in a moment.");
          return;
        }
        setPreviewError("");
        setPreview(data);
      } catch (err) {
        console.error("[email-templates] preview failed:", err);
        if (id === reqId.current) setPreviewError("The preview couldn't be shown. Check your connection.");
      }
    }, 400);
    return () => clearTimeout(t);
  }, [draft, key]);

  const setField = (field: string, value: string) => setDraft((d) => (d ? { ...d, [field]: value } : d));

  /** Puts {placeholder} where the cursor was in the last field typed in (or the end of the main text). */
  const insertPlaceholder = (placeholder: string) => {
    if (!draft) return;
    const token = `{${placeholder}}`;
    const target = lastField.current;
    const fallback = def.fields.find((f) => f.kind === "text")?.key ?? "subject";
    const field = target?.key ?? fallback;
    const value = draft[field] ?? "";
    const el = target?.el;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    setField(field, value.slice(0, start) + token + value.slice(end));
    if (el) {
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      });
    }
  };

  const save = async () => {
    if (!draft || !canSave) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/email-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, fields: draft }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        console.error("[email-templates] save failed:", res.status, data);
        toast.error("Email not saved", { description: data?.error ?? "Could not save. Please try again." });
        return;
      }
      await logAdminAction(
        "UPDATE_EMAIL_TEMPLATE",
        `Updated the ${labelOf(key)} email`,
        { type: "email_template", id: key, name: labelOf(key) },
        diffObjects(current?.fields ?? null, draft, { labels: Object.fromEntries(def.fields.map((f) => [f.key, f.label])) }),
      );
      const byKey = await load();
      if (byKey) setDraft(byKey[key].fields);
      toast.success("Email saved", { description: "New emails will use this wording." });
    } catch (err) {
      console.error("[email-templates] save failed:", err);
      toast.error("Network error. Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    const ok = await confirm({
      title: "Reset to the original wording?",
      message: `The ${labelOf(key)} email goes back to the built-in text. Your saved changes are removed.`,
      confirmLabel: "Reset",
      danger: true,
    });
    if (!ok) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/email-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, reset: true }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        console.error("[email-templates] reset failed:", res.status, data);
        toast.error("Couldn't reset the email", { description: data?.error ?? "Please try again." });
        return;
      }
      await logAdminAction("RESET_EMAIL_TEMPLATE", `Reset the ${labelOf(key)} email to the original wording`, {
        type: "email_template",
        id: key,
        name: labelOf(key),
      });
      const byKey = await load();
      setDraft(byKey?.[key].fields ?? defaultFields(key));
      toast.success("Reset to the original wording");
    } catch (err) {
      console.error("[email-templates] reset failed:", err);
      toast.error("Network error. Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  if (loadError) return <p className="text-[#FF3333] text-sm">{loadError}</p>;
  if (!stored || !draft) {
    return (
      <div className="flex items-center justify-center h-48">
        <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const fieldInput = (f: FieldDef) => {
    const common = {
      value: draft[f.key] ?? "",
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        lastField.current = { key: f.key, el: e.target };
        setField(f.key, e.target.value);
      },
      onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        lastField.current = { key: f.key, el: e.target };
      },
      id: `field-${f.key}`,
    };
    const blankRequired = f.required && !(draft[f.key] ?? "").trim();
    return (
      <div key={f.key}>
        <label htmlFor={common.id} className="block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5">
          {f.label}
          {!f.required && <span className="normal-case text-gray-700"> (optional)</span>}
        </label>
        {f.kind === "line" ? (
          <input {...common} className={inputCls} />
        ) : (
          <textarea
            {...common}
            rows={f.rows ?? 6}
            className={`${inputCls} font-mono text-xs leading-relaxed resize-y`}
          />
        )}
        {f.hint && <p className="text-gray-600 text-[11px] mt-1">{f.hint}</p>}
        {blankRequired && <p className="text-[#FF3333] text-[11px] mt-1">Add the {f.label.toLowerCase()}.</p>}
      </div>
    );
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {dialog}
      <div>
        <h1 className="text-xl sm:text-2xl font-bold uppercase tracking-widest" style={{ color: "#FFFF00" }}>
          Email Templates
        </h1>
        <p className="text-gray-600 text-sm mt-1">
          The wording of every email the site sends to vendors and customers. Tickets, buttons and the unsubscribe
          line are added by the site and can&apos;t be changed here. Check an email with a{" "}
          <Link href="/admin/test-emails" className="text-gray-400 underline">test send</Link>.
        </p>
      </div>

      {/* Emails, grouped into cards (CSS columns keep the uneven groups tidy) */}
      <div className="columns-1 md:columns-2 xl:columns-3 gap-3 *:mb-3">
        {SITE_EMAIL_GROUPS.map((group) => {
          const items = SITE_EMAILS.filter((d) => d.group === group);
          const edited = items.filter((d) => !stored[d.key].isDefault).length;
          const Icon = GROUP_ICONS[group];
          return (
            <section key={group} className="break-inside-avoid rounded-xl border border-white/8 bg-white/2 overflow-hidden">
              <header className="flex items-center gap-2 px-4 py-2.5 border-b border-white/6">
                <Icon className="w-3.5 h-3.5 text-gray-500" />
                <h2 className="text-[11px] font-bold uppercase tracking-widest text-gray-400">{group}</h2>
                <span className="ml-auto text-[10px] text-gray-600">
                  {items.length} email{items.length !== 1 ? "s" : ""}
                  {edited > 0 && <span className="text-[#00FF41]"> · {edited} edited</span>}
                </span>
              </header>
              <ul className="p-1.5 space-y-0.5">
                {items.map((d) => {
                  const on = d.key === key;
                  const fields = on ? draft : stored[d.key].fields;
                  const hasGaps = d.gapsBlockSending && findGaps(d.key, fields).length > 0;
                  const isEdited = !stored[d.key].isDefault;
                  return (
                    <li key={d.key}>
                      <button
                        onClick={() => switchTo(d.key)}
                        aria-current={on ? "true" : undefined}
                        className={`w-full text-left flex items-start gap-3 px-3 py-2.5 rounded-lg border transition-all ${
                          on
                            ? "bg-[#FFFF00]/[0.07] border-[#FFFF00]/35"
                            : "border-transparent hover:bg-white/4 hover:border-white/8"
                        }`}
                      >
                        <span
                          className={`mt-1.5 w-1 h-4 rounded-full shrink-0 ${on ? "bg-[#FFFF00]" : "bg-white/10"}`}
                          aria-hidden
                        />
                        <span className="flex-1 min-w-0">
                          <span className={`block text-sm font-bold ${on ? "text-[#FFFF00]" : "text-gray-200"}`}>
                            {d.label}
                            {on && dirty && <span className="ml-1.5 text-[10px] font-normal text-[#FF9F1C]">unsaved</span>}
                          </span>
                          <span className="block text-[11px] text-gray-600 truncate" title={d.sentWhen}>
                            {d.sentWhen}
                          </span>
                        </span>
                        {hasGaps ? (
                          <span className="mt-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border border-[#FFFF00]/30 text-[#FFFF00]">
                            <AlertTriangle className="w-3 h-3" /> To fill in
                          </span>
                        ) : (
                          <span
                            className={`mt-0.5 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                              isEdited ? "border-[#00FF41]/30 text-[#00FF41]" : "border-white/8 text-gray-600"
                            }`}
                          >
                            {isEdited ? "Edited" : "Original"}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Editor */}
        <div className="space-y-4">
          <div>
            <p className="text-white text-sm font-bold">{labelOf(key)}</p>
            <p className="text-gray-600 text-xs mt-0.5">{def.sentWhen}</p>
          </div>

          {/* Placeholders this email fills in */}
          <div className="rounded-lg border border-white/8 p-3 space-y-2">
            <p className="text-[10px] uppercase tracking-widest text-gray-600">
              Filled in for each email <span className="normal-case text-gray-700">— click to add where your cursor is</span>
            </p>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 text-xs text-gray-500">
              {def.placeholders.map((p) => (
                <li key={p.key}>
                  <button
                    type="button"
                    onClick={() => insertPlaceholder(p.key)}
                    className="font-mono text-gray-300 hover:text-[#FFFF00]"
                  >{`{${p.key}}`}</button>{" "}
                  — {p.description}
                </li>
              ))}
            </ul>
          </div>

          {def.fields.map(fieldInput)}

          {unknown.length > 0 && (
            <div className="rounded-lg border border-[#FF3333]/40 bg-[#FF3333]/5 px-4 py-3 text-xs text-[#FF6666] space-y-1">
              <p className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> This email can&apos;t fill in {unknown.join(", ")}
              </p>
              <p className="text-[#FF6666]/80">
                Check the spelling, or use one of the placeholders listed above. You can save once they&apos;re fixed.
              </p>
            </div>
          )}

          {gaps.length > 0 && (
            <div className="rounded-lg border border-[#FFFF00]/30 bg-[#FFFF00]/5 px-4 py-3 text-xs text-[#FFFF00] space-y-1">
              <p className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> Still to fill in — this email can&apos;t be sent to vendors yet:
              </p>
              <p className="text-[#FFFF00]/80">{gaps.join(" · ")}</p>
            </div>
          )}

          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={save}
              disabled={saving || !canSave}
              className="flex items-center gap-2 px-5 py-2.5 rounded-full font-bold text-xs uppercase tracking-widest text-black disabled:opacity-40"
              style={{ background: "#FFFF00" }}
            >
              <Save className="w-4 h-4" /> {saving ? "Saving…" : "Save"}
            </button>
            {dirty && (
              <button
                onClick={() => setDraft(current!.fields)}
                className="px-4 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest border border-white/12 text-gray-400 hover:text-white"
              >
                Undo changes
              </button>
            )}
            {!current!.isDefault && (
              <button
                onClick={reset}
                disabled={saving}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-full text-xs font-bold uppercase tracking-widest border border-white/12 text-gray-500 hover:text-[#FF3333]"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset to original
              </button>
            )}
            <Link
              href={def.testEmail ? `/admin/test-emails?email=${def.testEmail}` : "/admin/test-emails"}
              className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-gray-500 hover:text-white"
            >
              <Mail className="w-3.5 h-3.5" /> Send a test
            </Link>
          </div>
          <p className="text-gray-700 text-xs">
            {current!.isDefault
              ? "Using the original wording."
              : `Last saved${current!.updatedBy ? ` by ${current!.updatedBy}` : ""}${current!.updatedAt ? ` · ${new Date(current!.updatedAt).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : ""}.`}
            {dirty && " Save to send the new wording; tests use the saved version."}
          </p>

          {/* What stays fixed */}
          <div className="rounded-lg border border-white/8 p-4 space-y-2 text-xs text-gray-500">
            <p className="text-[10px] uppercase tracking-widest text-gray-600 flex items-center gap-1.5">
              <Lock className="w-3 h-3" /> Added by the site (not editable)
            </p>
            <ul className="list-disc pl-4 space-y-0.5 leading-relaxed">
              {def.fixed.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>

          {/* Format help */}
          <div className="rounded-lg border border-white/8 p-4 space-y-3 text-xs text-gray-500">
            <p className="text-[10px] uppercase tracking-widest text-gray-600">How to format</p>
            <ul className="space-y-1 leading-relaxed">
              <li>Leave a <span className="text-gray-300">blank line</span> to start a new paragraph.</li>
              <li>Start a line with <span className="font-mono text-gray-300">## </span> for a section heading.</li>
              <li>Wrap text in <span className="font-mono text-gray-300">**double stars**</span> to make it bold.</li>
              <li>Leave an optional box empty to leave that part out of the email.</li>
              {def.gapsBlockSending && (
                <li>
                  Text in <span className="font-mono text-gray-300">[square brackets]</span> marks a gap to fill in — the
                  email won&apos;t send until they&apos;re gone.
                </li>
              )}
            </ul>
          </div>
        </div>

        {/* Preview */}
        <div className="lg:sticky lg:top-16 rounded-xl border border-white/8 bg-[#0a0a0a] overflow-hidden">
          <div className="px-4 py-3 border-b border-white/8">
            <p className="text-[10px] text-gray-600 uppercase tracking-widest">Preview · sample details</p>
            <p className="text-white text-sm mt-1 truncate">{preview?.subject ?? "…"}</p>
          </div>
          {previewError ? (
            <p className="p-4 text-[#FF3333] text-xs">{previewError}</p>
          ) : preview ? (
            <iframe title="Email preview" srcDoc={preview.html} sandbox="" className="w-full h-[70vh] bg-black" />
          ) : (
            <div className="h-[70vh] flex items-center justify-center">
              <div className="w-6 h-6 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
