import { describe, expect, it } from "vitest";
import {
  EMAIL_CONTENT_WIDTH,
  emailHtmlToText,
  isEmptyEmailHtml,
  plainTextToEmailHtml,
  sanitizeEmailHtml,
  styleEmailHtml,
} from "@/lib/emailHtml";
import { BROADCAST_THEME, broadcastHeaders, prepareBroadcastBody, renderBroadcastEmail } from "@/lib/broadcastEmail";
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  attachmentListProblem,
  attachmentProblem,
  isAttachmentPath,
  parseAttachments,
  safeFileName,
} from "@/lib/emailAttachments";

const MB = 1024 * 1024;

// ── Sanitizer ───────────────────────────────────────────────────────────────
describe("sanitizeEmailHtml", () => {
  it("keeps the editor's formatting", () => {
    const html =
      "<h2>Title</h2><p><strong>Bold</strong> <em>it</em> <u>u</u> <s>s</s></p><ul><li><p>a</p></li></ul><ol><li><p>b</p></li></ol><blockquote><p>q</p></blockquote><hr>";
    expect(sanitizeEmailHtml(html)).toBe(
      "<h2>Title</h2><p><strong>Bold</strong> <em>it</em> <u>u</u> <s>s</s></p><ul><li><p>a</p></li></ul><ol><li><p>b</p></li></ol><blockquote><p>q</p></blockquote><hr />",
    );
  });

  it("removes scripts, event handlers, styles, classes and iframes", () => {
    const out = sanitizeEmailHtml(
      '<p onclick="alert(1)" style="color:red" class="x">Hi<script>alert(1)</script></p><iframe src="https://evil.example"></iframe><style>p{}</style>',
    );
    expect(out).toBe("<p>Hi</p>");
  });

  it("only keeps http(s) and mailto links; others keep their text", () => {
    const out = sanitizeEmailHtml(
      '<p><a href="javascript:alert(1)">js</a> <a href="/event">rel</a> <a href="data:text/html,x">data</a> <a href="https://dineatnight.com/event" target="_blank" rel="nofollow">ok</a> <a href="mailto:hi@x.com">mail</a></p>',
    );
    expect(out).toBe('<p>js rel data <a href="https://dineatnight.com/event">ok</a> <a href="mailto:hi@x.com">mail</a></p>');
  });

  it("only keeps https images (no base64, no http), with alt and a numeric width", () => {
    const out = sanitizeEmailHtml(
      '<img src="data:image/png;base64,AAAA"><img src="http://x.com/a.png"><img src="https://firebasestorage.googleapis.com/v0/b/x/o/a.webp?alt=media&amp;token=t" alt="Stall" width="800" onerror="x()"><img src="https://x.com/b.png" width="100%">',
    );
    expect(out).toBe(
      '<img src="https://firebasestorage.googleapis.com/v0/b/x/o/a.webp?alt=media&amp;token=t" alt="Stall" width="800" /><img src="https://x.com/b.png" alt="" />',
    );
  });

  it("maps other headings and tags onto the allowed set and drops unknown wrappers", () => {
    expect(sanitizeEmailHtml("<h1>A</h1><h4>B</h4><div><b>C</b><i>D</i></div><table><tr><td>E</td></tr></table>")).toBe(
      "<h2>A</h2><h3>B</h3><strong>C</strong><em>D</em>E",
    );
  });

  it("is stable when run twice (the route and the renderer both sanitize)", () => {
    const once = sanitizeEmailHtml('<p>Tom &amp; Jerry &lt;3 <a href="https://x.com/?a=1&amp;b=2">x</a></p><img src="https://x.com/a.png" alt="a &quot;b&quot;">');
    expect(sanitizeEmailHtml(once)).toBe(once);
  });

  it("returns an empty string for empty or non-string input", () => {
    expect(sanitizeEmailHtml("")).toBe("");
    expect(sanitizeEmailHtml(undefined as unknown as string)).toBe("");
  });
});

// ── Email styling ───────────────────────────────────────────────────────────
describe("styleEmailHtml", () => {
  it("inlines styles on every block and link", () => {
    const out = styleEmailHtml(sanitizeEmailHtml('<h2>T</h2><p>a <a href="https://x.com">b</a></p>'), BROADCAST_THEME);
    expect(out).toMatch(/^<h2 style="[^"]*font-size:22px[^"]*">T<\/h2><p style="[^"]*font-size:16px/);
    expect(out).toContain('<a href="https://x.com" target="_blank" style="color:#FFFF00;text-decoration:underline;">b</a>');
  });

  it("gives images a width attribute for Outlook, capped at the content width, plus max-width and alt", () => {
    const wide = styleEmailHtml(sanitizeEmailHtml('<img src="https://x.com/a.png" alt="A" width="1200">'), BROADCAST_THEME);
    expect(wide).toContain(`width="${EMAIL_CONTENT_WIDTH}"`);
    expect(wide).toContain(`max-width:${EMAIL_CONTENT_WIDTH}px`);
    expect(wide).toContain('alt="A"');
    // On its own line it sits in a table cell (Outlook ignores image margins)
    expect(wide).toMatch(/^<table role="presentation"[^>]*><tr><td style="padding:0 0 16px 0;"><img /);

    const small = styleEmailHtml(sanitizeEmailHtml('<img src="https://x.com/a.png" width="200">'), BROADCAST_THEME);
    expect(small).toContain('width="200"');
    expect(small).toContain("max-width:200px");
    expect(small).toContain('alt=""');

    const unknown = styleEmailHtml(sanitizeEmailHtml('<img src="https://x.com/a.png">'), BROADCAST_THEME);
    expect(unknown).toContain(`width="${EMAIL_CONTENT_WIDTH}"`);
  });

  it("tightens paragraphs inside list items", () => {
    const out = styleEmailHtml(sanitizeEmailHtml("<ul><li><p>a</p></li></ul>"), BROADCAST_THEME);
    expect(out).toMatch(/<li style="[^"]*"><p style="margin:0;/);
  });
});

// ── Plain text ──────────────────────────────────────────────────────────────
describe("emailHtmlToText", () => {
  it("turns rich text into readable plain text", () => {
    const html = sanitizeEmailHtml(
      '<h2>What&#39;s on</h2><p>Food &amp; music<br>from 5pm</p><ul><li><p>Suya</p></li><li><p>Small chops</p><ul><li><p>spicy</p></li></ul></li></ul><ol><li><p>One</p></li><li><p>Two</p></li></ol><blockquote><p>Best night</p></blockquote><p>See <a href="https://dineatnight.com/event">events</a>, <a href="https://dineatnight.com">https://dineatnight.com</a> or <a href="mailto:hi@dan.com">hi@dan.com</a></p><img src="https://x.com/a.png" alt="Crowd"><hr><p>Bye</p>',
    );
    expect(emailHtmlToText(html)).toBe(
      [
        "What's on",
        "",
        "Food & music",
        "from 5pm",
        "",
        "- Suya",
        "- Small chops",
        "   - spicy",
        "",
        "1. One",
        "2. Two",
        "",
        "> Best night",
        "",
        "See events (https://dineatnight.com/event), https://dineatnight.com or hi@dan.com",
        "",
        "[Image: Crowd]",
        "",
        "---",
        "",
        "Bye",
      ].join("\n"),
    );
  });

  it("detects an empty editor", () => {
    expect(isEmptyEmailHtml(sanitizeEmailHtml("<p></p><p> </p>"))).toBe(true);
    expect(isEmptyEmailHtml(sanitizeEmailHtml('<img src="https://x.com/a.png">'))).toBe(false);
    expect(isEmptyEmailHtml(sanitizeEmailHtml("<p>x</p>"))).toBe(false);
  });
});

// ── Old plain-text newsletters ──────────────────────────────────────────────
describe("plain-text bodies (Sent history from before the editor)", () => {
  it("escapes and splits into paragraphs", () => {
    expect(plainTextToEmailHtml("Hi <b>all</b>,\n\nLine one\nLine two")).toBe("<p>Hi &lt;b&gt;all&lt;/b&gt;,</p><p>Line one<br />Line two</p>");
  });

  it("prepareBroadcastBody prefers the rich text and falls back to the old body", () => {
    expect(prepareBroadcastBody({ bodyHtml: "<p>Rich</p>", body: "Old" })).toEqual({ html: "<p>Rich</p>", text: "Rich" });
    expect(prepareBroadcastBody({ body: "Old & plain\n\nSecond" })).toEqual({
      html: "<p>Old &amp; plain</p><p>Second</p>",
      text: "Old & plain\n\nSecond",
    });
  });
});

// ── Whole email ─────────────────────────────────────────────────────────────
describe("renderBroadcastEmail", () => {
  it("escapes the subject and sanitizes the body", () => {
    const { html, text } = renderBroadcastEmail({
      subject: 'Edition 3 <script>x</script> & "more"',
      bodyHtml: '<p onclick="x()">Hello</p><script>alert(1)</script>',
      unsubscribeUrl: "https://dineatnight.com/api/unsubscribe?email=a%40b.com&token=t",
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("onclick");
    expect(html).toContain("Edition 3 &lt;script&gt;x&lt;/script&gt; &amp; &quot;more&quot;");
    expect(html).toContain('href="https://dineatnight.com/api/unsubscribe?email=a%40b.com&amp;token=t"');
    expect(text).toContain("Hello");
    expect(text).toContain("Unsubscribe: https://dineatnight.com/api/unsubscribe?email=a%40b.com&token=t");
  });

  it("vendor sends explain why they got it and carry the unsubscribe link next to Terms", () => {
    const url = "https://dineatnight.com/api/unsubscribe?email=v%40x.com&token=t";
    const { html, text } = renderBroadcastEmail({ subject: "Setup", body: "Arrive by 4pm", unsubscribeUrl: url, audience: "vendors" });
    expect(html).toContain("approved Dine At Night vendor");
    expect(text).toContain("approved Dine At Night vendor");
    expect(html).toContain("Arrive by 4pm");
    expect(html).toMatch(/href="https:\/\/dineatnight\.com\/api\/unsubscribe\?email=v%40x\.com&amp;token=t"[^>]*>Unsubscribe<\/a> &nbsp;&middot;&nbsp; <a href="[^"]*\/terms"/);
    expect(text).toContain(`Unsubscribe: ${url}`);
  });

  it("newsletters don't carry the vendor note", () => {
    const { html } = renderBroadcastEmail({ subject: "s", body: "b", unsubscribeUrl: "https://x.com/u" });
    expect(html).not.toContain("approved Dine At Night vendor");
    expect(html).toContain(">Unsubscribe</a>");
  });

  it("broadcastHeaders gives the one-click unsubscribe headers", () => {
    expect(broadcastHeaders("https://x.com/u")).toEqual({
      "List-Unsubscribe": "<https://x.com/u>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(broadcastHeaders(null)).toBeUndefined();
  });

  it("only turns http(s) links into the button", () => {
    const good = renderBroadcastEmail({ subject: "s", body: "b", linkUrl: "https://dineatnight.com/event", linkLabel: "Events", unsubscribeUrl: null });
    expect(good.html).toContain('href="https://dineatnight.com/event"');
    expect(good.html).toContain("Events &rarr;");
    expect(good.text).toContain("Events: https://dineatnight.com/event");
    const bad = renderBroadcastEmail({ subject: "s", body: "b", linkUrl: "javascript:alert(1)", linkLabel: "x", unsubscribeUrl: null });
    expect(bad.html).not.toContain("javascript:");
  });
});

// ── Attachment rules ────────────────────────────────────────────────────────
describe("attachments", () => {
  const ok = { path: "newsletters/attachments/1-abc/Menu.pdf", filename: "Menu.pdf", size: 2 * MB, contentType: "application/pdf" };

  it("accepts documents and pictures within the size limit", () => {
    expect(attachmentProblem({ name: "Vendor pack.PDF", size: MB })).toBeNull();
    expect(attachmentProblem({ name: "prices.xlsx", size: MB })).toBeNull();
    expect(attachmentProblem({ name: "flyer.jpg", size: MB })).toBeNull();
  });

  it("refuses programs, archives, empty and oversized files in plain language", () => {
    expect(attachmentProblem({ name: "setup.exe", size: MB })).toMatch(/can't be attached/);
    expect(attachmentProblem({ name: "files.zip", size: MB })).toMatch(/can't be attached/);
    expect(attachmentProblem({ name: "noext", size: MB })).toMatch(/can't be attached/);
    expect(attachmentProblem({ name: "a.pdf", size: 0 })).toMatch(/empty/);
    expect(attachmentProblem({ name: "big.pdf", size: MAX_ATTACHMENT_BYTES + 1 })).toMatch(/up to 10 MB/);
  });

  it("limits the number of files and the total size", () => {
    expect(attachmentListProblem([], Array(MAX_ATTACHMENTS).fill({ size: 1 }))).toBeNull();
    expect(attachmentListProblem([{ size: 1 }], Array(MAX_ATTACHMENTS).fill({ size: 1 }))).toMatch(/up to 5 files/);
    expect(attachmentListProblem([{ size: 6 * MB }], [{ size: 5 * MB }])).toMatch(/10 MB in total/);
  });

  it("only accepts paths inside the attachments folder", () => {
    expect(isAttachmentPath("newsletters/attachments/1-abc/Menu.pdf")).toBe(true);
    expect(isAttachmentPath("newsletters/attachments/../../vendors/x.png")).toBe(false);
    expect(isAttachmentPath("newsletters/images/x.png")).toBe(false);
    expect(isAttachmentPath("newsletters/attachments/")).toBe(false);
    expect(isAttachmentPath("newsletters/attachments//x.pdf")).toBe(false);
  });

  it("cleans file names", () => {
    expect(safeFileName("C:\\Users\\me\\Vendor: pack?.pdf")).toBe("Vendor pack.pdf");
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName(".pdf")).toBe("attachment.pdf");
    expect(safeFileName(`${"a".repeat(300)}.docx`)).toHaveLength(120);
  });

  it("parseAttachments validates what the browser sent", () => {
    expect(parseAttachments(undefined)).toEqual({ ok: true, attachments: [] });
    expect(parseAttachments([ok])).toEqual({ ok: true, attachments: [ok] });
    expect(parseAttachments("x")).toMatchObject({ ok: false });
    expect(parseAttachments([{ ...ok, path: "vendors/x.pdf" }])).toMatchObject({ ok: false });
    expect(parseAttachments([{ ...ok, size: "1" }])).toMatchObject({ ok: false });
    expect(parseAttachments([{ ...ok, filename: "x.exe" }])).toMatchObject({ ok: false, error: expect.stringMatching(/can't be attached/) });
    expect(parseAttachments(Array(6).fill(ok))).toMatchObject({ ok: false, error: expect.stringMatching(/up to 5 files/) });
    expect(parseAttachments([{ ...ok, size: 6 * MB }, { ...ok, size: 6 * MB }])).toMatchObject({ ok: false, error: expect.stringMatching(/in total/) });
  });
});
