import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";
import { EMAIL_CASES, hrefs, visibleText, type EmailCase } from "./emailCases";

// ── Mocks: nothing here reaches Resend or Firestore ─────────────────────────
const resendApi = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("resend", () => ({ Resend: vi.fn(() => ({ emails: { send: resendApi.send } })) }));
let fake = createFakeFirestore();
const fbAdmin = vi.hoisted(() => ({ adminDb: vi.fn() }));
vi.mock("@/lib/firebase-admin", () => fbAdmin);
vi.stubEnv("SESSION_SECRET", "test-secret-for-unsubscribe-links");

const mail = await import("@/lib/resend");
const store = await import("@/lib/emailTemplates");
const tpl = await import("@/lib/siteEmailTemplates");

type Sent = { to: string; subject: string; html: string; text: string; headers?: Record<string, string> };
const lastSent = (): Sent => resendApi.send.mock.calls.at(-1)![0];

const sendCase = async (name: EmailCase) => {
  const c = EMAIL_CASES[name];
  const fn = (mail as unknown as Record<string, (...a: unknown[]) => Promise<boolean>>)[c.fn];
  expect(await fn(...(c.args as unknown as unknown[]))).toBe(true);
  return lastSent();
};

beforeEach(() => {
  resendApi.send.mockReset();
  resendApi.send.mockResolvedValue({ data: { id: "e1" }, error: null });
  fake = createFakeFirestore();
  fbAdmin.adminDb.mockImplementation(() => fake.db);
  store.clearSiteEmailCache();
});

// What each email looked like before its wording became editable
const TODAY = JSON.parse(readFileSync(new URL("./fixtures/emailsToday.json", import.meta.url), "utf8")) as Record<
  EmailCase,
  { subject: string; text: string; visible: string; hrefs: string[]; headers: Record<string, string> }
>;

describe("with nothing saved, every email goes out as before", () => {
  for (const name of Object.keys(EMAIL_CASES) as EmailCase[]) {
    it(name, async () => {
      const sent = await sendCase(name);
      const before = TODAY[name];
      // The one intended change: "Order Order Dispatched — …" lost its doubled word
      expect(sent.subject).toBe(name.startsWith("order") ? before.subject.replace("Order Order", "Order") : before.subject);
      expect(sent.text).toBe(before.text);
      expect(visibleText(sent.html)).toBe(before.visible);
      expect(hrefs(sent.html)).toEqual(before.hrefs);
      expect(sent.headers).toEqual(before.headers);
    });
  }
});

describe("saved wording is used when sending", () => {
  it("a saved ticket email fills its placeholders and keeps the fixed ticket block", async () => {
    fake.store.set("email_templates/ticket_confirmation", {
      ...tpl.defaultFields("ticket_confirmation"),
      subject: "Tickets for {eventTitle} ({quantity})",
      preview: "Ref {reference}, entry {entryTime}",
      heading: "See you, {name}!",
      intro: "Your **{ticketType}** ticket for {venue} on {eventDate}.",
      outro: "## Getting there\nGates open at 5pm.",
    });
    await mail.sendTicketConfirmationEmail({
      name: "Ada <b>",
      email: "ada@x.com",
      eventTitle: "DAN 3",
      quantity: 2,
      amount: 3400000,
      reference: "R1",
      entryTime: "8:00 PM – 12:00 AM",
      ticketType: "VIP",
      venue: "Federal Palace",
      eventDateLabel: "17th December",
    });
    const sent = lastSent();
    expect(sent.subject).toBe("Tickets for DAN 3 (2)");
    expect(sent.html).toContain(">Ref R1, entry 8:00 PM – 12:00 AM</div>");
    expect(sent.html).toContain("See you, Ada &lt;b&gt;!</h1>");
    expect(sent.html).toContain('Your <strong style="color:#ccc;">VIP</strong> ticket for Federal Palace on 17th December.');
    expect(sent.html).toContain(">Getting there</p>");
    expect(sent.html).not.toContain("See you under the neon lights");
    // Fixed parts stay
    expect(sent.html).toContain("View My Ticket →");
    expect(sent.html).toContain(">Reference</td>");
    expect(hrefs(sent.html)).toContain("https://www.dineatnight.com/tickets/R1");
    expect(sent.html).toContain(mail.UNSUBSCRIBE_PROMPT.replace("'", "&#39;"));
    expect(sent.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/.+\/api\/unsubscribe\?/);
    // Edited wording: the plain text follows it
    expect(sent.text).toContain("See you, Ada <b>!");
    expect(sent.text).toContain("GETTING THERE");
    expect(sent.text).toContain("View ticket: https://www.dineatnight.com/tickets/R1");
    expect(sent.text).toContain("Unsubscribe: https://");
  });

  it("a guest copy uses the guest template", async () => {
    fake.store.set("email_templates/ticket_guest", { ...tpl.defaultFields("ticket_guest"), subject: "From {sentBy}: {eventTitle}" });
    await mail.sendTicketConfirmationEmail({ name: "Cy", email: "cy@x.com", eventTitle: "DAN 3", quantity: 1, amount: 0, reference: "R1-2", sentBy: "Bo" });
    expect(lastSent().subject).toBe("From Bo: DAN 3");
  });

  it("a field missing from an older saved doc falls back to its built-in wording", async () => {
    fake.store.set("email_templates/vendor_applied", { subject: "Thanks, {brandName}", heading: "Got it" });
    await mail.sendVendorAppliedEmail({ ownerName: "Ada", brandName: "Suya", email: "ada@x.com" });
    const sent = lastSent();
    expect(sent.subject).toBe("Thanks, Suya");
    expect(sent.html).toContain("Under Review");
    expect(sent.html).toContain('href="https://instagram.com/dineatnight"');
  });

  it("order, contact, welcome and vendor status emails all read their saved wording", async () => {
    fake.store.set("email_templates/order_returned", { ...tpl.defaultFields("order_returned"), subject: "{status}: {orderRef}", intro: "Note: {note}" });
    await mail.sendOrderStatusEmail({ name: "Ada", email: "ada@x.com", reference: "M1", deliveryStatus: "returned", note: "<x>" });
    expect(lastSent().subject).toBe("Returned: M1");
    expect(lastSent().html).toContain("Note: &lt;x&gt;");

    fake.store.set("email_templates/contact_confirmation", { ...tpl.defaultFields("contact_confirmation"), note: "" });
    await mail.sendContactConfirmationEmail({ name: "Ada", email: "ada@x.com", topic: "Hi" });
    expect(lastSent().html).not.toContain("For urgent matters");
    expect(lastSent().html).not.toContain("border:1px solid #FFFF0018;border-radius:8px"); // the empty box is dropped

    fake.store.set("email_templates/newsletter_welcome", { ...tpl.defaultFields("newsletter_welcome"), perks: "No icon here\n🔥 Hot drops" });
    await mail.sendNewsletterWelcomeEmail("ada@x.com");
    expect(lastSent().html).toContain('<span style="color:#888;font-size:13px;">No icon here</span>');
    expect(lastSent().html).toContain(">🔥</span>");

    fake.store.set("email_templates/vendor_revoked", { ...tpl.defaultFields("vendor_revoked"), intro: "Because: {reason}" });
    await mail.sendVendorStatusEmail({ ownerName: "Ada", brandName: "S", email: "ada@x.com", status: "revoked", reason: "a & b" });
    expect(lastSent().html).toContain("Because: a &amp; b");
  });

  it("a save clears this server's cached wording", async () => {
    await mail.sendContactConfirmationEmail({ name: "Ada", email: "ada@x.com", topic: "Hi" });
    expect(lastSent().subject).toBe("We got your message — Dine At Night");
    await store.saveSiteEmail("contact_confirmation", { ...tpl.defaultFields("contact_confirmation"), subject: "Thanks {name}" }, "Admin");
    await mail.sendContactConfirmationEmail({ name: "Ada", email: "ada@x.com", topic: "Hi" });
    expect(lastSent().subject).toBe("Thanks Ada");
    await store.resetSiteEmail("contact_confirmation");
    expect(fake.store.has("email_templates/contact_confirmation")).toBe(false);
    await mail.sendContactConfirmationEmail({ name: "Ada", email: "ada@x.com", topic: "Hi" });
    expect(lastSent().subject).toBe("We got your message — Dine At Night");
  });
});

describe("a saved template that can't be loaded never blocks an email", () => {
  it("falls back to the built-in wording and logs the error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = fake.db;
    fbAdmin.adminDb.mockImplementation(() => ({
      ...db,
      collection: (name: string) => {
        if (name === "email_templates") throw new Error("firestore down");
        return db.collection(name);
      },
    }));
    try {
      const sent = await sendCase("ticketBuyer");
      expect(sent.subject).toBe(TODAY.ticketBuyer.subject);
      expect(sent.text).toBe(TODAY.ticketBuyer.text);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('couldn\'t load the saved "ticket_confirmation" email'), expect.any(Error));

      const approval = await store.getVendorTemplate("standard");
      expect(approval.subject).toBe(tpl.defaultFields("vendor_standard").subject);
      // The admin page, though, is told the read failed rather than shown the defaults
      await expect(store.listSiteEmails()).rejects.toThrow("firestore down");
    } finally {
      log.mockRestore();
    }
  });
});

describe("rendering", () => {
  const vars = { name: "Ada <b>", topic: "x" };

  it("escapes the wording and the values, and values can't add markup or placeholders", () => {
    const html = tpl.renderTextHtml("<script>1</script> **{name}** {topic}", { name: "**{topic}** <i>", topic: "T" }, { paragraph: "p", accent: "#fff" });
    expect(html).toBe('<p style="p">&lt;script&gt;1&lt;/script&gt; <strong style="color:#ccc;">**{topic}** &lt;i&gt;</strong> T</p>');
  });

  it("only fills the email's own placeholders", () => {
    const picked = tpl.pickVars("contact_confirmation", { ...vars, secret: "s" } as Record<string, string>);
    expect(picked).toEqual({ name: "Ada <b>", topic: "x" });
    expect(tpl.renderLine("{name} {secret}", picked)).toBe("Ada <b> {secret}");
  });

  it("paragraphs, line breaks, headings and the Instagram link", () => {
    const html = tpl.renderTextHtml("One\ntwo\n\n## Next\nThree {instagram}", {}, { paragraph: "p", nextParagraph: "n", accent: "#FF0" });
    expect(html).toContain('<p style="p">One<br/>two</p>');
    expect(html).toContain("text-transform:uppercase;\">Next</p>");
    expect(html).toContain('<p style="n">Three <a href="https://instagram.com/dineatnight" style="color:#FF0;text-decoration:none;">@dineatnight</a></p>');
    expect(tpl.renderTextPlain("## Next\n**Bold** {instagram}", {})).toBe("NEXT\nBold @dineatnight");
  });

  it("splits perks and steps", () => {
    expect(tpl.splitIcon("🎟️ Early bird")).toEqual({ icon: "🎟️", text: "Early bird" });
    expect(tpl.splitIcon("2 for 1")).toEqual({ icon: "", text: "2 for 1" });
    expect(tpl.splitStep("Under Review: we'll be in touch — soon: really")).toEqual({ title: "Under Review", text: "we'll be in touch — soon: really" });
    expect(tpl.splitStep("Just a title")).toEqual({ title: "Just a title", text: "" });
  });

  it("every email previews with its built-in wording, with no placeholder left unfilled", () => {
    for (const def of tpl.SITE_EMAILS) {
      const { subject, html } = mail.renderSiteEmailPreview(def.key, tpl.defaultFields(def.key));
      expect(subject, def.key).not.toMatch(/\{\w+\}/);
      expect(visibleText(html), def.key).not.toMatch(/\{\w+\}/);
    }
  });
});

describe("checks before saving", () => {
  it("flags unknown placeholders in any field", () => {
    const fields = { ...tpl.defaultFields("ticket_confirmation"), subject: "{eventTitle} {evntTitle}", outro: "{orderRef} {name}" };
    expect(tpl.findUnknownPlaceholders("ticket_confirmation", fields)).toEqual(["{evntTitle}", "{orderRef}"]);
    expect(tpl.parseSiteEmailFields("ticket_confirmation", fields)).toMatch(/can't fill in \{evntTitle\}, \{orderRef\}/);
  });

  it("every built-in email uses only its own placeholders", () => {
    for (const def of tpl.SITE_EMAILS) {
      expect(tpl.findUnknownPlaceholders(def.key, def.defaults), def.key).toEqual([]);
      expect(tpl.parseSiteEmailFields(def.key, def.defaults), def.key).toEqual(def.defaults);
    }
  });

  it("requires a subject and heading, trims, flattens one-line fields and caps lengths", () => {
    const d = tpl.defaultFields("order_delivered");
    expect(tpl.parseSiteEmailFields("order_delivered", { ...d, subject: "  " })).toBe("Add the subject.");
    expect(tpl.parseSiteEmailFields("order_delivered", { ...d, heading: "" })).toBe("Add the heading.");
    expect(tpl.parseSiteEmailFields("order_delivered", { ...d, subject: "a".repeat(201) })).toBe("Subject is too long.");
    expect(tpl.parseSiteEmailFields("order_delivered", { ...d, heading: " Two\nlines ", intro: " x\r\n\r\ny " })).toMatchObject({
      heading: "Two lines",
      intro: "x\n\ny",
    });
    // Fields the email doesn't have are dropped
    expect(tpl.parseSiteEmailFields("order_delivered", { ...d, html: "<b>" })).not.toHaveProperty("html");
  });

  it("[gaps] are found for the vendor approval emails", () => {
    expect(tpl.findGaps("vendor_mini_market", tpl.defaultFields("vendor_mini_market")).length).toBeGreaterThan(0);
    expect(tpl.findGaps("vendor_standard", tpl.defaultFields("vendor_standard"))).toEqual([]);
  });
});

describe("vendor staff pass emails", () => {
  it("each staff member's pass says Vendor staff · brand, who paid, and uses its own wording", async () => {
    await mail.sendTicketConfirmationEmail({
      name: "Chidi <Obi>",
      email: "chidi@x.com",
      eventTitle: "DAN 5",
      quantity: 1,
      amount: 1_000_000,
      reference: "PAY1-2",
      staffPass: { brandName: "Suya & Co", paidByVendor: true },
    });
    const sent = lastSent();
    expect(sent.to).toBe("chidi@x.com");
    expect(sent.subject).toBe("Your staff pass — DAN 5 | Dine At Night");
    const visible = visibleText(sent.html);
    expect(visible).toContain("Vendor staff · Suya & Co");
    expect(visible).toContain("Paid By Suya & Co");
    expect(visible).not.toContain("Amount Paid");
    expect(visible).toContain("Hi Chidi <Obi>, here's your staff pass for Suya & Co at DAN 5.");
    expect(sent.html).not.toContain("<Obi>");
    expect(hrefs(sent.html)).toContain("https://www.dineatnight.com/tickets/PAY1-2");
    expect(sent.text).toContain("here's your staff pass for Suya & Co at DAN 5");

    // Staff member paid: the amount shows instead
    await mail.sendTicketConfirmationEmail({
      name: "Chidi",
      email: "chidi@x.com",
      eventTitle: "DAN 5",
      quantity: 1,
      amount: 1_000_000,
      reference: "PAY2",
      staffPass: { brandName: "Suya Spot", paidByVendor: false },
    });
    expect(visibleText(lastSent().html)).toMatch(/Amount Paid ₦\s?10,000/);
  });

  it("the vendor's link email has the private link as a button and fills price, passes and who pays", async () => {
    await mail.sendStaffPassLinkEmail({
      ownerName: "Ada",
      brandName: "Suya Spot",
      email: "ada@suya.com",
      eventTitle: "DAN 5",
      eventDateLabel: "17th December",
      venue: "Lagos",
      priceNaira: 10_000,
      passes: 5,
      payer: "staff",
      link: "https://www.dineatnight.com/staff-pass/abc",
    });
    const sent = lastSent();
    expect(sent.to).toBe("ada@suya.com");
    expect(sent.subject).toBe("Staff passes for Suya Spot — DAN 5 | Dine At Night");
    const visible = visibleText(sent.html);
    expect(visible).toMatch(/Price ₦s?10,000 per pass/);
    expect(visible).toContain("Passes Up to 5");
    expect(visible).toContain("Who pays Each staff member");
    expect(visible).toContain("Each person enters their full name as on their ID and their email.");
    // Sold out or more staff coming: ask the team, with the brand and event in the subject
    expect(visible).toContain("Need more passes?");
    expect(hrefs(sent.html)).toContain("mailto:contact@dineatnight.com?subject=More%20staff%20passes%3A%20Suya%20Spot%20(DAN%205)");
    expect(hrefs(sent.html)).toContain("https://www.google.com/maps/search/?api=1&amp;query=Lagos");
    expect(sent.text).toContain("Need more passes?");
    expect(hrefs(sent.html)).toContain("https://www.dineatnight.com/staff-pass/abc");
    expect(sent.text).toContain("Get staff passes: https://www.dineatnight.com/staff-pass/abc");
    expect(sent.headers?.["List-Unsubscribe"]).toBeTruthy();
  });
});
