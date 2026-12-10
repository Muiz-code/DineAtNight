/**
 * The gate rules a ticket agent must read and accept after each login, before
 * the scanner opens (app/scan/page.tsx; enforced by /api/scan/confirm).
 */
export const GATE_RULES: readonly string[] = [
  "Only admit on the result shown on your own phone, using the scanner inside the site. Never use the phone's camera app.",
  "Never accept screenshots of tickets, \"verified\" screens, or payment receipts.",
  "On \"Already scanned\", don't let them in. Point them to whoever is handling problems at the gate.",
  "Count heads on group tickets.",
  "If a phone goes missing, report it to an admin straight away: use Report on another agent's phone, or find an admin in person.",
];
