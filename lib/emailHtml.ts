/**
 * Server only: the HTML body admins write in the rich text editor on
 * /admin/subscribers, made safe and email-ready.
 *
 *   sanitizeEmailHtml  — allowlist of tags/attributes; links only http(s)/mailto;
 *                        images only https (so no base64, no tracking over http)
 *   styleEmailHtml     — inline styles per tag (mail clients drop <style> and
 *                        classes), images sized for Outlook, Gmail and Apple Mail
 *   emailHtmlToText    — the plain-text part of the email
 *   plainTextToEmailHtml — old plain-text newsletters (Sent history) as HTML
 *
 * Every function takes the output of sanitizeEmailHtml, which is well-formed
 * and only contains the tags below — that's what lets the small tag walker
 * here stand in for a full HTML parser.
 */

import sanitizeHtml from "sanitize-html";

/** Width of the email's content column: 600px card minus 32px padding each side */
export const EMAIL_CONTENT_WIDTH = 536;

const ALLOWED_TAGS = ["p", "br", "strong", "em", "u", "s", "h2", "h3", "ul", "ol", "li", "blockquote", "a", "img", "hr"];
const VOID_TAGS = new Set(["br", "img", "hr"]);

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const SAFE_SRC = /^https:\/\//i;

export function sanitizeEmailHtml(html: string): string {
  if (typeof html !== "string" || !html.trim()) return "";
  const clean = sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { a: ["href"], img: ["src", "alt", "width"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["https"] },
    allowedSchemesAppliedToAttributes: ["href", "src"],
    allowProtocolRelative: false,
    // Unknown tags (div, span, table…) are dropped but their text is kept
    disallowedTagsMode: "discard",
    nonTextTags: ["style", "script", "textarea", "option", "noscript", "title", "head", "iframe", "object"],
    transformTags: {
      h1: "h2",
      h4: "h3",
      h5: "h3",
      h6: "h3",
      b: "strong",
      i: "em",
      del: "s",
      strike: "s",
      // These two keep their tag name: renaming to a disallowed tag makes
      // sanitize-html close the next sibling with the wrong name. A bad link or
      // image just loses its href/src, and dropEmptyLinksAndImages removes it.
      // Relative or javascript: links can't work in an email — keep the text, drop the link
      a: (tagName, attribs) => {
        const href = (attribs.href ?? "").trim();
        const kept: sanitizeHtml.Attributes = SAFE_HREF.test(href) ? { href } : {};
        return { tagName, attribs: kept };
      },
      // Images: https only, and a sane width (the editor stores the picture's real width)
      img: (tagName, attribs) => {
        const src = (attribs.src ?? "").trim();
        const width = /^\d{1,4}$/.test(attribs.width ?? "") && Number(attribs.width) > 0 ? attribs.width : "";
        const kept: sanitizeHtml.Attributes = SAFE_SRC.test(src)
          ? { src, alt: (attribs.alt ?? "").slice(0, 300), ...(width ? { width } : {}) }
          : {};
        return { tagName, attribs: kept };
      },
    },
  });
  return dropEmptyLinksAndImages(clean).trim();
}

// ── Tag walker ────────────────────────────────────────────────────────────────
type Token =
  | { kind: "open"; tag: string; attrs: Record<string, string>; raw: string }
  | { kind: "close"; tag: string; raw: string }
  | { kind: "text"; text: string; raw: string };

const TOKEN_RE = /<(\/?)([a-z][a-z0-9-]*)((?:\s+[a-z-]+="[^"]*")*)\s*\/?>|([^<]+)/gi;
const ATTR_RE = /([a-z-]+)="([^"]*)"/gi;

function tokenize(clean: string): Token[] {
  const tokens: Token[] = [];
  for (const m of clean.matchAll(TOKEN_RE)) {
    if (m[4] !== undefined) {
      tokens.push({ kind: "text", text: m[4], raw: m[0] });
    } else if (m[1]) {
      tokens.push({ kind: "close", tag: m[2].toLowerCase(), raw: m[0] });
    } else {
      const attrs: Record<string, string> = {};
      for (const a of (m[3] ?? "").matchAll(ATTR_RE)) attrs[a[1].toLowerCase()] = a[2];
      tokens.push({ kind: "open", tag: m[2].toLowerCase(), attrs, raw: m[0] });
    }
  }
  return tokens;
}

/** Second sanitizer pass: unwrap <a> without an href, remove <img> without a src. */
function dropEmptyLinksAndImages(clean: string): string {
  const links: boolean[] = []; // per open <a>: was it kept?
  let out = "";
  for (const tok of tokenize(clean)) {
    if (tok.kind === "open" && tok.tag === "img" && !tok.attrs.src) continue;
    if (tok.kind === "open" && tok.tag === "a") {
      links.push(Boolean(tok.attrs.href));
      if (!tok.attrs.href) continue;
    }
    if (tok.kind === "close" && tok.tag === "a" && links.pop() === false) continue;
    out += tok.raw;
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

// ── Email styling ─────────────────────────────────────────────────────────────
export interface EmailTheme {
  font: string;
  heading: string;
  text: string;
  textDim: string;
  accent: string;
  border: string;
}

function tagStyles(t: EmailTheme): Record<string, string> {
  const base = `font-family:${t.font};font-size:16px;line-height:1.6;`;
  return {
    p: `margin:0 0 16px 0;${base}color:${t.text};`,
    h2: `margin:8px 0 12px 0;font-family:${t.font};font-size:22px;line-height:1.3;font-weight:800;color:${t.heading};`,
    h3: `margin:8px 0 10px 0;font-family:${t.font};font-size:18px;line-height:1.35;font-weight:700;color:${t.heading};`,
    ul: `margin:0 0 16px 0;padding:0 0 0 24px;${base}color:${t.text};`,
    ol: `margin:0 0 16px 0;padding:0 0 0 24px;${base}color:${t.text};`,
    li: `margin:0 0 6px 0;${base}color:${t.text};`,
    blockquote: `margin:0 0 16px 0;padding:4px 0 4px 16px;border-left:3px solid ${t.accent};${base}color:${t.textDim};font-style:italic;`,
    a: `color:${t.accent};text-decoration:underline;`,
    strong: `font-weight:700;color:${t.heading};`,
    hr: `border:0;border-top:1px solid ${t.border};height:1px;margin:24px 0;font-size:1px;line-height:1px;`,
  };
}

function imageTag(attrs: Record<string, string>): string {
  const natural = Number(attrs.width);
  const width = Number.isFinite(natural) && natural > 0 ? Math.min(natural, EMAIL_CONTENT_WIDTH) : EMAIL_CONTENT_WIDTH;
  // width="" for Outlook (it ignores CSS sizes); width:100% + max-width for everyone else, so it shrinks on phones
  return `<img src="${attrs.src}" alt="${attrs.alt ?? ""}" width="${width}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;outline:none;text-decoration:none;border-radius:12px;" />`;
}

/** Adds inline styles to sanitized HTML. Images on their own line sit in a table cell (Outlook ignores image margins). */
export function styleEmailHtml(clean: string, theme: EmailTheme): string {
  const styles = tagStyles(theme);
  const stack: string[] = [];
  let out = "";
  for (const tok of tokenize(clean)) {
    if (tok.kind === "text") {
      out += tok.text;
    } else if (tok.kind === "close") {
      if (VOID_TAGS.has(tok.tag)) continue;
      const i = stack.lastIndexOf(tok.tag);
      if (i !== -1) stack.length = i;
      out += `</${tok.tag}>`;
    } else if (tok.tag === "img") {
      if (!tok.attrs.src) continue;
      out += stack.length === 0
        ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:0 0 16px 0;">${imageTag(tok.attrs)}</td></tr></table>`
        : imageTag(tok.attrs);
    } else {
      const parent = stack[stack.length - 1];
      let style = styles[tok.tag] ?? "";
      // Paragraphs inside list items and quotes take their spacing from the list/quote
      if (tok.tag === "p" && parent === "li") style = `margin:0;font-family:${theme.font};font-size:16px;line-height:1.6;color:${theme.text};`;
      if (tok.tag === "p" && parent === "blockquote") style = `margin:0 0 6px 0;font-family:${theme.font};font-size:16px;line-height:1.6;color:${theme.textDim};font-style:italic;`;
      const href = tok.tag === "a" ? ` href="${tok.attrs.href}" target="_blank"` : "";
      out += `<${tok.tag}${href}${style ? ` style="${style}"` : ""}${VOID_TAGS.has(tok.tag) ? " /" : ""}>`;
      if (!VOID_TAGS.has(tok.tag)) stack.push(tok.tag);
    }
  }
  return out;
}

// ── Plain text ────────────────────────────────────────────────────────────────
const BLOCK_TAGS = new Set(["p", "h2", "h3", "ul", "ol", "blockquote", "hr"]);

/** The plain-text version of sanitized HTML: paragraphs, "- " / "1. " lists, "> " quotes, "text (url)" links. */
export function emailHtmlToText(clean: string): string {
  const stack: { tag: string; n: number; href?: string; textStart?: number }[] = [];
  let out = "";
  let atLineStart = true;

  const prefix = () => "> ".repeat(stack.filter((s) => s.tag === "blockquote").length);
  const newline = (count = 1) => {
    // Don't stack blank lines beyond one empty line
    const trailing = /\n*$/.exec(out)?.[0].length ?? 0;
    const need = Math.max(0, Math.min(count, 2) - trailing);
    if (out.length > 0) out += "\n".repeat(need);
    atLineStart = true;
  };
  const write = (s: string) => {
    if (!s) return;
    if (atLineStart) {
      s = s.replace(/^ +/, "");
      if (!s) return;
      out += prefix();
      atLineStart = false;
    }
    out += s;
  };

  for (const tok of tokenize(clean)) {
    if (tok.kind === "text") {
      write(decodeEntities(tok.text).replace(/\s+/g, " "));
      continue;
    }
    if (tok.kind === "open") {
      if (tok.tag === "br") {
        out += "\n";
        atLineStart = true;
      } else if (tok.tag === "img") {
        if (tok.attrs.alt) write(`[Image: ${decodeEntities(tok.attrs.alt)}]`);
      } else if (tok.tag === "hr") {
        newline(2);
        write("---");
        newline(2);
      } else if (tok.tag === "li") {
        const list = [...stack].reverse().find((s) => s.tag === "ul" || s.tag === "ol");
        const depth = stack.filter((s) => s.tag === "ul" || s.tag === "ol").length;
        newline(1);
        if (list) list.n += 1;
        // Written directly: write() trims the indent at the start of a line
        out += `${prefix()}${"   ".repeat(Math.max(0, depth - 1))}${list?.tag === "ol" ? `${list.n}.` : "-"} `;
        atLineStart = false;
        stack.push({ tag: "li", n: 0 });
      } else {
        // A paragraph inside a list item continues the item's line; a list inside one starts on the next line
        const inLi = stack[stack.length - 1]?.tag === "li";
        if (inLi && (tok.tag === "ul" || tok.tag === "ol")) newline(1);
        else if (BLOCK_TAGS.has(tok.tag) && !(tok.tag === "p" && inLi)) newline(2);
        stack.push({ tag: tok.tag, n: 0, href: tok.attrs.href, textStart: out.length });
      }
      continue;
    }
    // close
    if (VOID_TAGS.has(tok.tag)) continue;
    const i = stack.map((s) => s.tag).lastIndexOf(tok.tag);
    if (i === -1) continue;
    const frame = stack[i];
    stack.length = i;
    if (tok.tag === "a" && frame.href) {
      const href = decodeEntities(frame.href);
      const linkText = out.slice(frame.textStart ?? out.length).trim();
      const shown = href.replace(/^mailto:/i, "");
      if (linkText !== shown && linkText !== href) write(linkText ? ` (${shown})` : shown);
    } else if (BLOCK_TAGS.has(tok.tag) && stack[stack.length - 1]?.tag !== "li") {
      newline(2);
    }
  }
  return out
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** True when sanitized HTML has no words and no pictures (e.g. "<p></p>"). */
export function isEmptyEmailHtml(clean: string): boolean {
  return !/<img\b/i.test(clean) && emailHtmlToText(clean).trim() === "";
}

/** Old newsletters were plain text: blank line = new paragraph, single line break kept. Escaped. */
export function plainTextToEmailHtml(text: string): string {
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${p.split("\n").map((l) => escape(l.trim())).join("<br />")}</p>`)
    .join("");
}
