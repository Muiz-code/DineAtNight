"use client";

import { useState, useEffect } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { ChevronLeft, ChevronRight, PenLine, Quote } from "lucide-react";
import LordIcon from "./LordIcon";
import {
  createTestimonial,
  subscribeToTestimonials,
  getAllEvents,
  type DanTestimonial,
  type DanEvent,
} from "@/lib/firestore";

const ACCENT_COLORS = [
  { color: "#FFFF00", glow: "rgba(255,255,0,0.5)" },
  { color: "#FF3333", glow: "rgba(255,51,51,0.5)" },
  { color: "#00FF41", glow: "rgba(0,255,65,0.5)" },
];

const BADGE = {
  admin: { label: "Team", color: "#FFFF00", border: "rgba(255,255,0,0.3)", bg: "rgba(255,255,0,0.08)" },
  vendor: { label: "Vendor", color: "#FF3333", border: "rgba(255,51,51,0.3)", bg: "rgba(255,51,51,0.08)" },
  user: { label: "Attendee", color: "#00FF41", border: "rgba(0,255,65,0.3)", bg: "rgba(0,255,65,0.08)" },
};

const inputCls =
  "w-full px-4 py-3 bg-[#0a0a0a] border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] focus:shadow-[0_0_15px_rgba(255,255,0,0.2)] transition-all placeholder:text-gray-700";
const labelCls = "block text-[10px] text-gray-500 uppercase tracking-widest mb-1.5";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

interface TestimonialSectionProps {
  title?: string;
  accentColor?: string;
  showForm?: boolean;
}

/**
 * Reviews and the "share your experience" form. md+: reviews left, form right.
 * Phones: reviews, then a "Write a review" button that opens the form.
 */
export default function TestimonialSection({
  title = "What People Say",
  accentColor = "#FFFF00",
  showForm = true,
}: TestimonialSectionProps) {
  const [testimonials, setTestimonials] = useState<DanTestimonial[]>([]);
  const [loadingT, setLoadingT] = useState(true);
  const [events, setEvents] = useState<DanEvent[]>([]);
  const [formOpen, setFormOpen] = useState(false);

  const [form, setForm] = useState({
    name: "",
    type: "user" as "vendor" | "user",
    brandName: "",
    quote: "",
    eventTitle: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [formError, setFormError] = useState("");

  // Derive glow from accentColor
  const glowColor =
    accentColor === "#FF3333"
      ? "rgba(255,51,51,0.4)"
      : accentColor === "#00FF41"
        ? "rgba(0,255,65,0.4)"
        : "rgba(255,255,0,0.4)";

  // Real-time listener — only show approved testimonials publicly
  useEffect(() => {
    const unsub = subscribeToTestimonials((data) => {
      // approved: undefined means an older doc with no field — treat as approved (backward compat)
      setTestimonials(data.filter((t) => t.approved !== false));
      setLoadingT(false);
    });
    return () => unsub();
  }, []);

  // Fetch all events for the dropdown
  useEffect(() => {
    getAllEvents()
      .then(setEvents)
      .catch(() => {});
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const displayName =
      form.type === "vendor" ? form.brandName.trim() : form.name.trim();
    if (!displayName) {
      setFormError("Please enter your name.");
      return;
    }
    if (form.quote.trim().length < 10) {
      setFormError("Please write at least 10 characters.");
      return;
    }
    setSubmitting(true);
    setFormError("");
    try {
      await createTestimonial({
        name: displayName,
        type: form.type,
        role: form.type === "vendor" ? "Vendor" : "Event Attendee",
        quote: form.quote.trim(),
        eventTitle: form.eventTitle.trim() || undefined,
        createdBy: "user",
      });
      setSubmitted(true);

      // Notify admin (fire-and-forget)
      fetch("/api/emails/testimonial-notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name:       displayName,
          type:       form.type,
          quote:      form.quote.trim(),
          eventTitle: form.eventTitle.trim() || undefined,
        }),
      }).catch(() => {});
      setForm({
        name: "",
        type: "user",
        brandName: "",
        quote: "",
        eventTitle: "",
      });
      setTimeout(() => setSubmitted(false), 6000);
    } catch {
      setFormError("Couldn't submit. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-10 md:space-y-14">
      {/* Section heading */}
      <motion.h2
        className="text-4xl md:text-6xl uppercase tracking-wider text-center"
        style={{
          color: "transparent",
          WebkitTextStroke: `2px ${accentColor}`,
          textShadow: `0 0 20px ${glowColor}, 0 0 50px ${glowColor}50`,
        }}
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true }}
        transition={{ duration: 0.7 }}
      >
        {title}
      </motion.h2>

      <div className={`flex flex-col md:flex-row gap-6 md:gap-8 ${showForm ? "" : "max-w-2xl mx-auto"}`}>
        {/* Reviews */}
        <div className="md:flex-1 min-w-0 flex flex-col">
          {loadingT ? (
            <div className="flex-1 min-h-[260px] rounded-2xl border border-white/5 animate-pulse bg-white/[0.02]" />
          ) : testimonials.length === 0 ? (
            <div className="flex-1 min-h-[200px] rounded-2xl border border-dashed border-white/10 flex items-center justify-center p-6">
              <p className="text-gray-600 text-center text-sm tracking-widest uppercase">Be the first to share your experience</p>
            </div>
          ) : (
            <ReviewSlider testimonials={testimonials} accentColor={accentColor} />
          )}

          {/* Phones: the form opens from here */}
          {showForm && !formOpen && !submitted && (
            <button
              type="button"
              onClick={() => setFormOpen(true)}
              className="md:hidden mt-5 w-full flex items-center justify-center gap-2 rounded-full border-2 py-3 text-sm font-bold uppercase tracking-widest"
              style={{ borderColor: accentColor, color: accentColor, boxShadow: `0 0 18px ${glowColor}` }}
            >
              <PenLine className="w-4 h-4" />
              Write a review
            </button>
          )}
        </div>

        {/* Submission form */}
        {showForm && (
          <div className={`md:w-[44%] md:shrink-0 ${formOpen || submitted ? "" : "max-md:hidden"}`}>
            <AnimatePresence mode="wait">
              {submitted ? (
                <motion.div
                  key="success"
                  className="h-full text-center py-10 px-6 rounded-2xl border border-white/8 bg-white/[0.02] flex flex-col items-center justify-center"
                  initial={{ opacity: 0, scale: 0.92 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ type: "spring", damping: 20 }}
                >
                  <div className="flex justify-center mb-4">
                    <LordIcon size={100} colors="primary:#00FF41,secondary:#00FF41" trigger="in" />
                  </div>
                  <p
                    className="text-xl font-bold uppercase tracking-widest"
                    style={{ color: "#00FF41", textShadow: "0 0 15px rgba(0,255,65,0.6)" }}
                  >
                    Thank you!
                  </p>
                  <p className="text-gray-500 text-sm mt-2">
                    Your review has been submitted and will appear once approved.
                  </p>
                </motion.div>
              ) : (
                <motion.form
                  key="form"
                  onSubmit={handleSubmit}
                  className="h-full space-y-4 rounded-2xl border border-white/8 bg-white/[0.02] p-5 sm:p-6"
                  initial={{ opacity: 0, y: 15 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                >
                  <p className="text-[10px] uppercase tracking-[0.3em]" style={{ color: accentColor }}>
                    Share your experience
                  </p>

                  {/* I am a: two-way toggle */}
                  <div>
                    <p className={labelCls} id="review-role">
                      I am a <span style={{ color: accentColor }}>*</span>
                    </p>
                    <div role="radiogroup" aria-labelledby="review-role" className="grid grid-cols-2 gap-1 rounded-lg border border-white/10 bg-[#0a0a0a] p-1">
                      {(["user", "vendor"] as const).map((type) => {
                        const on = form.type === type;
                        return (
                          <button
                            key={type}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            onClick={() => setForm((p) => ({ ...p, type }))}
                            className={`rounded-md py-2 text-xs font-bold uppercase tracking-widest transition-colors ${on ? "text-black" : "text-gray-400 hover:text-white"}`}
                            style={on ? { background: accentColor } : undefined}
                          >
                            {type === "user" ? "Attendee" : "Vendor"}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Name / Brand */}
                    <div>
                      <label htmlFor="review-name" className={labelCls}>
                        {form.type === "vendor" ? "Brand Name" : "Your Name"} <span style={{ color: accentColor }}>*</span>
                      </label>
                      <input
                        id="review-name"
                        value={form.type === "vendor" ? form.brandName : form.name}
                        onChange={(e) => {
                          if (form.type === "vendor") setForm((p) => ({ ...p, brandName: e.target.value }));
                          else setForm((p) => ({ ...p, name: e.target.value }));
                        }}
                        required
                        placeholder={form.type === "vendor" ? "e.g. Suya Spot Lagos" : "Your name"}
                        className={inputCls}
                      />
                    </div>

                    {/* Event (optional) */}
                    <div>
                      <label htmlFor="review-event" className={labelCls}>
                        Which event? <span className="text-gray-700 normal-case">(optional)</span>
                      </label>
                      <select
                        id="review-event"
                        value={form.eventTitle}
                        onChange={(e) => setForm((p) => ({ ...p, eventTitle: e.target.value }))}
                        className={`${inputCls} cursor-pointer`}
                      >
                        <option value="" className="bg-[#0a0a0a]">Select an event</option>
                        {events.map((ev) => (
                          <option key={ev.id} value={ev.title} className="bg-[#0a0a0a]">
                            {ev.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Quote */}
                  <div>
                    <label htmlFor="review-quote" className={labelCls}>
                      Your Review <span style={{ color: accentColor }}>*</span>
                    </label>
                    <textarea
                      id="review-quote"
                      value={form.quote}
                      onChange={(e) => setForm((p) => ({ ...p, quote: e.target.value }))}
                      required
                      rows={3}
                      maxLength={400}
                      placeholder="Tell us about your experience..."
                      className={`${inputCls} resize-none`}
                    />
                    <p className="text-gray-700 text-xs mt-1 text-right">{form.quote.length}/400</p>
                  </div>

                  {formError && <p className="text-[#FF3333] text-xs text-center">{formError}</p>}

                  <motion.button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3.5 rounded-full font-bold uppercase tracking-widest text-sm"
                    style={{
                      background: submitting ? "transparent" : accentColor,
                      color: submitting ? accentColor : "#000",
                      border: `2px solid ${accentColor}`,
                      boxShadow: submitting ? `0 0 15px ${glowColor}` : `0 0 25px ${glowColor}`,
                    }}
                    whileHover={!submitting ? { scale: 1.02 } : {}}
                    whileTap={!submitting ? { scale: 0.97 } : {}}
                  >
                    {submitting ? (
                      <span className="flex items-center justify-center gap-2">
                        <span
                          className="w-4 h-4 border-2 border-t-transparent rounded-full animate-spin"
                          style={{ borderColor: `${accentColor} transparent transparent transparent` }}
                        />
                        Submitting…
                      </span>
                    ) : (
                      "Submit Review →"
                    )}
                  </motion.button>
                </motion.form>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </div>
  );
}

/** One review at a time: swipe, arrows or dots; moves on by itself every 6s unless hovered. */
function ReviewSlider({ testimonials, accentColor }: { testimonials: DanTestimonial[]; accentColor: string }) {
  const [index, setIndex] = useState(0);
  const [dir, setDir] = useState(1);
  const [paused, setPaused] = useState(false);
  const reduced = useReducedMotion();
  const n = testimonials.length;
  const i = ((index % n) + n) % n;
  const t = testimonials[i];
  const palette = ACCENT_COLORS[i % ACCENT_COLORS.length];
  const badge = BADGE[t.type === "admin" ? "admin" : t.type === "vendor" ? "vendor" : "user"];

  const go = (step: number) => {
    setDir(step);
    setIndex((x) => x + step);
  };

  useEffect(() => {
    if (n < 2 || paused || reduced) return;
    const id = setInterval(() => {
      setDir(1);
      setIndex((x) => x + 1);
    }, 6000);
    return () => clearInterval(id);
  }, [n, paused, reduced]);

  return (
    <div
      className="flex-1 flex flex-col"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <div className="relative flex-1 min-h-[240px] md:min-h-[300px]">
        <AnimatePresence mode="wait" initial={false} custom={dir}>
          <motion.figure
            key={i}
            custom={dir}
            className="absolute inset-0 rounded-2xl border p-6 md:p-8 flex flex-col overflow-hidden"
            style={{
              borderColor: `${palette.color}30`,
              background: "linear-gradient(135deg, #0b0b0b, #040404)",
              boxShadow: `0 0 30px ${palette.glow.replace("0.5", "0.08")}`,
              touchAction: "pan-y",
            }}
            initial={{ opacity: 0, x: dir * 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: dir * -40 }}
            transition={{ duration: 0.3 }}
            drag={n > 1 ? "x" : false}
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={0.4}
            onDragEnd={(_, info) => {
              if (Math.abs(info.offset.x) > 50) go(info.offset.x < 0 ? 1 : -1);
            }}
          >
            <Quote className="w-9 h-9 md:w-11 md:h-11 shrink-0" style={{ color: palette.color, opacity: 0.8 }} aria-hidden />
            <blockquote className="mt-4 text-lg md:text-2xl text-gray-100 leading-snug md:leading-snug line-clamp-6">
              {t.quote}
            </blockquote>
            <figcaption className="mt-auto pt-6 flex items-center gap-3">
              <span
                className="w-11 h-11 shrink-0 rounded-full flex items-center justify-center text-sm font-bold"
                style={{ color: palette.color, background: `${palette.color}18`, border: `1px solid ${palette.color}50` }}
                aria-hidden
              >
                {initials(t.name) || "?"}
              </span>
              <span className="min-w-0">
                <span
                  className="block font-bold text-sm uppercase tracking-widest truncate"
                  style={{ color: palette.color, textShadow: `0 0 10px ${palette.glow}` }}
                >
                  {t.name}
                </span>
                {t.eventTitle && <span className="block text-gray-500 text-xs truncate">{t.eventTitle}</span>}
              </span>
              <span
                className="ml-auto shrink-0 text-[9px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full border"
                style={{ color: badge.color, borderColor: badge.border, background: badge.bg }}
              >
                {badge.label}
              </span>
            </figcaption>
          </motion.figure>
        </AnimatePresence>
      </div>

      {n > 1 && (
        <div className="mt-4 flex items-center gap-3">
          <button
            type="button"
            aria-label="Previous review"
            onClick={() => go(-1)}
            className="w-9 h-9 shrink-0 rounded-full border flex items-center justify-center transition-colors hover:bg-white/5"
            style={{ borderColor: `${accentColor}50`, color: accentColor }}
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          {/* Progress: a bar per review (up to 8), or a count when there are more */}
          {n <= 8 ? (
            <div className="flex-1 flex gap-1.5" aria-hidden>
              {testimonials.map((r, k) => (
                <span
                  key={r.id ?? k}
                  className="h-1 flex-1 rounded-full transition-colors duration-300"
                  style={{ background: k === i ? accentColor : "rgba(255,255,255,0.12)" }}
                />
              ))}
            </div>
          ) : (
            <span className="flex-1 text-center text-xs tracking-[0.3em] text-gray-500 tabular-nums">
              {String(i + 1).padStart(2, "0")} / {String(n).padStart(2, "0")}
            </span>
          )}
          <button
            type="button"
            aria-label="Next review"
            onClick={() => go(1)}
            className="w-9 h-9 shrink-0 rounded-full border flex items-center justify-center transition-colors hover:bg-white/5"
            style={{ borderColor: `${accentColor}50`, color: accentColor }}
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <span className="sr-only" aria-live="polite">
            Review {i + 1} of {n}
          </span>
        </div>
      )}
    </div>
  );
}
