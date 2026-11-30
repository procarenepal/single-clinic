/**
 * The Session Completion Receipt: proof that one session of a pre-paid
 * package was performed today. The patient already paid for this at
 * package sale, so there is nothing to bill — this is deliberately NOT a
 * tax invoice and NOT a billing document at all: no amount, no invoice
 * number, no VAT. Modeled on advanceReceiptPrinting.ts's small-slip
 * pattern, even more starkly — there isn't even a pending amount here,
 * just a service record. See appointmentBillingService.recordSessionCompletion
 * for why this exists instead of a zero-total invoice.
 */
import {
  getPrintBrandingCSS,
  getPrintFontsLinkHTML,
  getPrintHeaderHTML,
} from "./printBranding";

import type { PrintLayoutConfig } from "@/types/printLayout";

export interface SessionReceiptData {
  /** A short, human-readable reference — not an invoice number. */
  receiptNo: string;
  date: Date;
  patient: { name: string; regNumber?: string; mobile?: string };
  packageName: string;
  sessionNumber: number;
  totalSessions: number;
  performedBy: string;
  loggedBy?: string;
}

/**
 * Which wallet rows are "a session was performed", and which ticket.
 *
 * Transaction History is where staff go to reprint a receipt after the
 * fact, but a package-tagged deduction is not always a session: refunding
 * unused sessions removes wallet credit through the same referenceType.
 * consumeSession is the only writer of this exact note shape, so the
 * ticket number it records is what separates the two — and it is also the
 * session number the receipt needs.
 *
 * Returns null for anything that is not a session consumption, so callers
 * can use it as the predicate as well as the parse.
 */
export const sessionTicketFromWalletNote = (
  notes: string | undefined,
): number | null => {
  if (!notes) return null;

  const m = /^Consumed 1 session of .+ \(Ticket #(\d+)\)$/.exec(notes.trim());

  if (!m) return null;

  const n = Number(m[1]);

  return Number.isInteger(n) && n > 0 ? n : null;
};

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) =>
    c === "&"
      ? "&amp;"
      : c === "<"
        ? "&lt;"
        : c === ">"
          ? "&gt;"
          : c === '"'
            ? "&quot;"
            : "&#39;",
  );

export const generateSessionReceiptHTML = (
  data: SessionReceiptData,
  clinic: any,
  layoutConfig: PrintLayoutConfig | null,
): string => {
  const brandingCSS = layoutConfig
    ? getPrintBrandingCSS(layoutConfig, false)
    : "";
  const headerHTML = layoutConfig
    ? getPrintHeaderHTML(layoutConfig, clinic, false)
    : "";

  return `<!DOCTYPE html>
<html>
<head>
  ${layoutConfig ? getPrintFontsLinkHTML() : ""}
  <title>Session Receipt - ${escapeHtml(data.patient.name)}</title>
  <style>
    @page { size: A5 landscape; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #fff; -webkit-print-color-adjust: exact; }
    body {
      font-family: ${layoutConfig?.fontFamily || "'Nunito', 'Inter', system-ui, Arial, sans-serif"};
      color: #111; font-size: 12px; line-height: 1.35;
    }
    .sheet { padding: 6mm 8mm; }
    .title { display:flex; justify-content:space-between; align-items:baseline; border-bottom: 1.5px solid #111; padding-bottom: 4px; margin: 6px 0 8px; }
    .title h1 { font-size: 15px; margin: 0; letter-spacing: 0.02em; text-transform: uppercase; }
    .title .not { font-size: 10.5px; font-weight: 700; color: #7a1f1f; border: 1px solid #7a1f1f; padding: 1px 6px; border-radius: 3px; }
    .meta { display:grid; grid-template-columns: 1fr 1fr; gap: 2px 16px; font-size: 11.5px; margin-bottom: 8px; }
    .meta b { font-weight: 700; }
    .session-box { border: 1.5px solid #111; border-radius: 4px; padding: 10px 14px; margin: 10px 0; display: flex; justify-content: space-between; align-items: center; }
    .session-box .pkg { font-size: 13px; font-weight: 700; }
    .session-box .count { font-size: 18px; font-weight: 800; letter-spacing: 0.02em; }
    .note { margin-top: 10px; font-size: 10.5px; color: #333; }
    .sign { margin-top: 18px; display:flex; justify-content: space-between; font-size: 10.5px; }
    .sign div { border-top: 1px solid #555; padding-top: 3px; min-width: 150px; text-align: center; }
    ${brandingCSS}
  </style>
</head>
<body>
  <div class="sheet">
    ${headerHTML}
    <div class="title">
      <h1>Session Completion Receipt</h1>
      <span class="not">Not a tax invoice</span>
    </div>
    <div class="meta">
      <div><b>Receipt no.</b> ${escapeHtml(data.receiptNo)}</div>
      <div><b>Date</b> ${escapeHtml(data.date.toLocaleString("en-GB"))}</div>
      <div><b>Patient</b> ${escapeHtml(data.patient.name)}${data.patient.regNumber ? ` (Reg #${escapeHtml(data.patient.regNumber)})` : ""}</div>
      <div><b>Contact</b> ${escapeHtml(data.patient.mobile || "—")}</div>
      <div><b>Performed by</b> ${escapeHtml(data.performedBy)}</div>
      <div><b>Logged by</b> ${escapeHtml(data.loggedBy || "—")}</div>
    </div>
    <div class="session-box">
      <span class="pkg">${escapeHtml(data.packageName)}</span>
      <span class="count">Session ${data.sessionNumber} of ${data.totalSessions}</span>
    </div>
    <p class="note">This session was already paid for when the package was purchased — nothing is due today. This slip is a record that the session took place, not a bill.</p>
    <div class="sign">
      <div>Recorded by${data.loggedBy ? `: ${escapeHtml(data.loggedBy)}` : ""}</div>
      <div>Patient / Guardian</div>
    </div>
  </div>
</body>
</html>`;
};
