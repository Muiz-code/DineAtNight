"use client";

import { Fragment, useState } from "react";
import { ClipboardList, Download, Search } from "lucide-react";
import * as XLSX from "xlsx";
import type { DanEvent, DanTicket } from "@/lib/firestore";
import { buildEventReport, withRoster, type AgentWithStatus, type ReportCell, type RosterEntry } from "@/lib/eventReport";
import { eventOverAt, eventPhase } from "@/lib/eventDay";
import { timestampMillis } from "@/lib/entryWindow";
import { toast } from "@/app/admin/_components/toastStore";

const STATUS: Record<RosterEntry["status"], { label: string; color: string }> = {
  logged_in: { label: "Logged in", color: "#00FF41" },
  code_issued: { label: "Code not used", color: "#FFFF00" },
  logged_out: { label: "Logged out", color: "#9CA3AF" },
  revoked: { label: "Revoked", color: "#FF3333" },
};

const money = (kobo: number) => "₦" + (kobo / 100).toLocaleString("en-NG");
const time = (ms: number | null) =>
  ms === null
    ? "—"
    : new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

/**
 * One event's report on the admin Tickets page: every ticket type split by how
 * it was bought (online / at the door) plus vendor staff passes, and what each
 * gate agent did. Works for past events too ("Final" once the event is over).
 * Built from the tickets already loaded — see lib/eventReport.ts.
 *
 * `roster` = every gate agent account: until the event is over, all of them are
 * listed straight away (zeros until they scan) with their login status, and a
 * newly added agent gets a row as soon as the roster refreshes.
 */
export default function EventReport({
  event,
  tickets,
  now,
  roster,
}: {
  event: DanEvent;
  tickets: DanTicket[];
  now: number;
  roster?: RosterEntry[] | null;
}) {
  const report = buildEventReport(tickets, event);
  const dateMs = timestampMillis(event.date);
  const over = eventPhase(dateMs, now) === "over";
  const agentRows: AgentWithStatus[] = !over && roster ? withRoster(report.agents, roster) : report.agents;
  // The Status column is there whenever the roster is (live), even before anyone is listed
  const showStatus = (!over && !!roster) || agentRows.some((a) => a.status);
  // People who haven't come in: "Not in yet" while it's on, "Didn't come" after
  const missLabel = over ? "Didn't come" : "Not in yet";
  const total = report.rows.find((r) => r.kind === "total")!.total;

  // Gate agents and their scans, as one table: each agent's row, then the tickets they
  // scanned (newest first). Search by ticket ID or name narrows the scans.
  const [scanSearch, setScanSearch] = useState("");
  const q = scanSearch.trim().toLowerCase();
  const scans = report.scans.filter((sc) => !q || sc.reference.toLowerCase().includes(q) || sc.name.toLowerCase().includes(q));
  const agentCount = agentRows.filter((a) => a.kind !== "unknown").length;
  const groups = agentRows
    .map((a) => ({ agent: a, scans: scans.filter((sc) => sc.agentId === a.id) }))
    .filter((g) => !q || g.scans.length > 0);

  const download = () => {
    const by = (c: ReportCell | null) => (c ? [c.people, c.checkedIn, c.people - c.checkedIn, c.revenueKobo / 100] : ["", "", "", ""]);
    const types = report.rows.map((r) => {
      const [onP, onIn, , onRev] = by(r.online);
      const [dP, dIn, , dRev] = by(r.door);
      const [p, inn, miss, rev] = by(r.total);
      return {
        "Ticket type": r.label,
        "Bought online (people)": onP,
        "Online checked in": onIn,
        "Online revenue (NGN)": onRev,
        "Bought at the door (people)": dP,
        "Door checked in": dIn,
        "Door revenue (NGN)": dRev,
        "Total people": p,
        "Checked in": inn,
        [missLabel]: miss,
        "Revenue (NGN)": rev,
      };
    });
    const agents = agentRows.map((a) => ({
      "Gate agent": a.name,
      Role: a.kind === "admin" ? "Admin" : a.kind === "staff" ? "Gate agent" : "—",
      ...(showStatus ? { Status: a.status ? STATUS[a.status].label : "" } : {}),
      "Tickets scanned": a.tickets,
      "People let in": a.people,
      "Let in anyway (overrides)": a.overrides,
      "First scan": time(a.firstMs),
      "Last scan": time(a.lastMs),
    }));
    const log = report.scans.map((sc) => ({
      "Checked in": time(sc.atMs),
      "Ticket ID": sc.reference,
      "Ticket holder": sc.name,
      "Ticket type": sc.type,
      Bought: sc.kind === "staff" ? "Vendor staff pass" : sc.atDoor ? "At the door" : "Online",
      Admits: sc.people,
      "Gate agent": sc.agentName,
      "Let in anyway": sc.override ?? "",
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(types), "By ticket type");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(agents.length ? agents : [{ "Gate agent": "No gate agents yet" }]), "Gate agents");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(log.length ? log : [{ "Checked in": "No one checked in yet" }]), "Scan log");
    const safeName = event.title.replace(/[^a-z0-9]/gi, "_").toLowerCase();
    try {
      XLSX.writeFile(wb, `${safeName}_event_report.xlsx`);
      toast.success("Report downloaded");
    } catch (err) {
      console.error("[tickets] report export failed:", err);
      toast.error("Couldn't create the report. Please try again.");
    }
  };

  const th = "font-normal py-2 px-2 text-right whitespace-nowrap";
  const num = (n: number) => n.toLocaleString("en-NG");
  const pair = (c: ReportCell | null) =>
    !c ? <span className="text-gray-700">—</span> : c.people === 0 ? <span className="text-gray-700">0</span> : (
      <>
        {num(c.people)}
        <span className="block text-[10px] text-gray-600">{num(c.checkedIn)} in</span>
      </>
    );

  return (
    <section className="rounded-xl border border-white/8 bg-[#0a0a0a] p-4 sm:p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white uppercase tracking-widest flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-[#FFFF00]" /> Event report
            <span
              className={`text-[10px] px-2 py-0.5 rounded-full tracking-widest ${over ? "bg-white/10 text-gray-300" : "bg-[#00FF41]/10 text-[#00FF41]"}`}
            >
              {over ? "Final" : "Live"}
            </span>
          </h3>
          <p className="text-gray-600 text-xs mt-1">
            {over && dateMs !== null
              ? `The event ended ${time(eventOverAt(dateMs))}. Counted in people: a group QR for 4 counts 4.`
              : "Updates as tickets are bought and scanned. Counted in people: a group QR for 4 counts 4."}
          </p>
        </div>
        <button
          type="button"
          onClick={download}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold border border-[#FFFF00]/30 text-[#FFFF00] bg-[#FFFF00]/5 hover:bg-[#FFFF00]/10 transition-colors"
        >
          <Download className="w-3 h-3" /> Download report
        </button>
      </div>

      {/* Headline */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: "People", value: num(total.people), sub: "tickets and staff passes" },
          { label: "Checked in", value: num(total.checkedIn), sub: total.people ? `${Math.round((total.checkedIn / total.people) * 100)}%` : "—" },
          { label: missLabel, value: num(total.people - total.checkedIn), sub: over ? "no-shows" : "still to arrive" },
          { label: "Revenue", value: money(total.revenueKobo), sub: report.doorSales ? "online and at the door" : "all online" },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border border-white/5 bg-white/[0.02] px-3 py-2.5 min-w-0">
            <p className="text-gray-600 text-[10px] uppercase tracking-widest truncate">{s.label}</p>
            <p className="text-white text-lg font-bold mt-0.5 tabular-nums truncate">{s.value}</p>
            <p className="text-gray-600 text-[10px] truncate">{s.sub}</p>
          </div>
        ))}
      </div>

      {/* By ticket type */}
      <div>
        <h4 className="text-[10px] text-gray-500 uppercase tracking-widest">By ticket type</h4>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[620px] text-xs tabular-nums">
            <thead>
              <tr className="text-gray-600 text-[10px] uppercase tracking-widest">
                <th className="font-normal py-2 text-left">Type</th>
                <th className={th}>Bought online</th>
                <th className={th}>At the door</th>
                <th className={th}>Total</th>
                <th className={th}>Checked in</th>
                <th className={th}>{missLabel}</th>
                <th className="font-normal py-2 pl-2 text-right">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((r) => {
                const isTotal = r.kind === "total";
                return (
                  <tr key={r.label} className={`border-t ${isTotal ? "border-white/15 font-bold text-white" : "border-white/5 text-gray-300"}`}>
                    <td className={`py-2 ${r.kind === "staff" ? "text-[#22D3EE]" : "text-white"}`}>{r.label}</td>
                    <td className="py-2 px-2 text-right align-top">{pair(r.online)}</td>
                    <td className="py-2 px-2 text-right align-top">{pair(r.door)}</td>
                    <td className="py-2 px-2 text-right align-top">{num(r.total.people)}</td>
                    <td className="py-2 px-2 text-right align-top text-[#00FF41]">{num(r.total.checkedIn)}</td>
                    <td className="py-2 px-2 text-right align-top">{num(r.total.people - r.total.checkedIn)}</td>
                    <td className="py-2 pl-2 text-right align-top text-white">{money(r.total.revenueKobo)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!report.doorSales && <p className="text-gray-600 text-[11px] mt-2">No tickets sold at the door for this event.</p>}
      </div>

      {/* Gate agents and their scans: one scrollable table, headers pinned */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-[10px] text-gray-500 uppercase tracking-widest">
            Gate agents &amp; scans{" "}
            <span className="text-gray-700 normal-case tracking-normal">
              · {num(agentCount)} agent{agentCount === 1 ? "" : "s"} · {num(report.scans.length)} check-in
              {report.scans.length === 1 ? "" : "s"}
            </span>
          </h4>
          <label className="relative">
            <Search className="w-3 h-3 text-gray-600 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={scanSearch}
              onChange={(e) => setScanSearch(e.target.value)}
              placeholder="Ticket ID or name"
              className="w-44 pl-7 pr-2 py-1.5 bg-black border border-white/10 rounded-lg text-[11px] text-white placeholder:text-gray-600 focus:outline-none focus:border-[#FFFF00]/50"
            />
          </label>
        </div>
        <div className="mt-2 max-h-[560px] overflow-auto rounded-lg border border-white/5">
          <table className="w-full min-w-[760px] text-xs">
            <thead className="sticky top-0 z-10 bg-[#0d0d0d]">
              <tr className="text-gray-600 text-[10px] uppercase tracking-widest">
                <th className="font-normal py-2 pl-3 text-left whitespace-nowrap">Checked in</th>
                <th className="font-normal py-2 px-2 text-left whitespace-nowrap">Ticket ID</th>
                <th className="font-normal py-2 px-2 text-left whitespace-nowrap">Ticket holder</th>
                <th className="font-normal py-2 px-2 text-left whitespace-nowrap">Ticket type</th>
                <th className="font-normal py-2 px-2 text-left whitespace-nowrap">Bought</th>
                <th className="font-normal py-2 pl-2 pr-3 text-right whitespace-nowrap">Admits</th>
              </tr>
            </thead>
            <tbody>
              {groups.length === 0 && (
                <tr className="border-t border-white/5">
                  <td colSpan={6} className="py-8 text-center text-gray-600">
                    {q
                      ? `No check-in matches “${scanSearch.trim()}”.`
                      : over
                        ? "No one was checked in at this event."
                        : "No gate agents yet. Add them on the Scan Ticket tab and they'll appear here with every ticket they scan."}
                  </td>
                </tr>
              )}
              {groups.map(({ agent: a, scans: rows }) => (
                <Fragment key={a.id}>
                  {/* The agent, with their totals */}
                  <tr className="border-t border-white/10 bg-white/[0.03]">
                    <td colSpan={6} className="py-2.5 px-3">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="text-white font-bold text-[13px]">
                          {a.name}
                          {a.kind === "admin" && <span className="ml-1.5 text-[9px] text-[#22D3EE] uppercase tracking-widest">Admin</span>}
                        </span>
                        {a.status && (
                          <span className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: STATUS[a.status].color }}>
                            <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS[a.status].color }} />
                            {STATUS[a.status].label}
                          </span>
                        )}
                        <span className="text-gray-400 tabular-nums">
                          <span className="text-white font-bold">{num(a.people)}</span> {a.people === 1 ? "person" : "people"} let in ·{" "}
                          {num(a.tickets)} ticket{a.tickets === 1 ? "" : "s"}
                          {a.overrides > 0 && <span className="text-[#FF9F1C]"> · {num(a.overrides)} let in anyway</span>}
                        </span>
                        {a.firstMs !== null && (
                          <span className="text-gray-600 tabular-nums">
                            {time(a.firstMs)} – {time(a.lastMs)}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                  {rows.length === 0 && !q && (
                    <tr>
                      <td colSpan={6} className="py-2 px-3 text-gray-700 text-[11px]">
                        No scans yet
                      </td>
                    </tr>
                  )}
                  {/* Every ticket they scanned */}
                  {rows.map((sc) => (
                    <tr key={sc.reference} className="border-t border-white/5 text-gray-300 align-top">
                      <td className="py-2 pl-3 whitespace-nowrap tabular-nums">{time(sc.atMs)}</td>
                      <td className="py-2 px-2 font-mono text-[11px] text-gray-400 break-all">{sc.reference}</td>
                      <td className="py-2 px-2 text-white">
                        {sc.name}
                        {sc.override && <span className="block text-[10px] text-[#FF9F1C]">{sc.override}</span>}
                      </td>
                      <td className={`py-2 px-2 whitespace-nowrap ${sc.kind === "staff" ? "text-[#22D3EE]" : "text-gray-200"}`}>{sc.type}</td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        {sc.kind === "staff" ? (
                          <span className="text-gray-500">Vendor pass</span>
                        ) : sc.atDoor ? (
                          <span className="text-[#FF9F1C] font-bold">At the door</span>
                        ) : (
                          "Online"
                        )}
                      </td>
                      <td className="py-2 pl-2 pr-3 text-right whitespace-nowrap tabular-nums">
                        {sc.people > 1 ? <span className="text-[#FFFF00] font-bold">Group · {sc.people}</span> : "1"}
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-gray-600 text-[11px] mt-2">
          From each ticket&apos;s check-in record, so it stays complete even if an agent is removed later.
          {!over && roster && " Every gate agent is listed straight away; new agents appear within 30 seconds."}
          {agentRows.some((a) => a.kind === "unknown") && " “Not recorded” are check-ins from before agents were tracked."}
        </p>
      </div>
    </section>
  );
}
