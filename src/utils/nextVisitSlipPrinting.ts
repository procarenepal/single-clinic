/**
 * The Next Visit Slip: a small take-home ticket telling a package patient
 * when to come back for their next session. Not a billing document — no
 * amounts, no invoice number — purely a scheduling handoff, modeled on
 * advanceReceiptPrinting.ts's small-slip pattern (A5 landscape, shared
 * clinic branding) rather than the big tax-invoice machinery.
 */
import {
  getPrintBrandingCSS,
  getPrintFontsLinkHTML,
  getPrintHeaderHTML,
} from "./printBranding";

import type { PrintLayoutConfig } from "@/types/printLayout";

export interface NextVisitSlipData {
  /** Short reference for this slip — the package id's first 8 chars, uppercased, matches the advance receipt's convention. */
  slipNo: string;
  issuedAt: Date;
  patient: { name: string; regNumber?: string; mobile?: string };
  packageName: string;
  /** The session just completed today (1-based), if any — omitted when the date is set ahead of any session (e.g. right after sale). */
  completedSessionNumber?: number;
  nextSessionNumber: number;
  totalSessions: number;
  nextVisitDate: Date;
  /** Who performed today's session, if this slip follows one. */
  performedBy?: string;
  issuedBy?: string;
}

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

export const generateNextVisitSlipHTML = (
  data: NextVisitSlipData,
  clinic: any,
  layoutConfig: PrintLayoutConfig | null,
): string => {
  const brandingCSS = layoutConfig
    ? getPrintBrandingCSS(layoutConfig, false)
    : "";
  const headerHTML = layoutConfig
    ? getPrintHeaderHTML(layoutConfig, clinic, false)
    : "";
  const remainingAfterNext =
    data.totalSessions - data.nextSessionNumber;

  return `<!DOCTYPE html>
<html>
<head>
  ${layoutConfig ? getPrintFontsLinkHTML() : ""}
  <title>Next Visit Slip - ${escapeHtml(data.patient.name)}</title>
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
    .title .ref { font-size: 10.5px; font-weight: 700; color: #555; }
    .meta { display:grid; grid-template-columns: 1fr 1fr; gap: 2px 16px; font-size: 11.5px; margin-bottom: 10px; }
    .meta b { font-weight: 700; }
    .date-box { margin: 14px 0; padding: 10px 14px; border: 1.5px solid #111; border-radius: 4px; display: flex; justify-content: space-between; align-items: center; }
    .date-box .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #444; }
    .date-box .value { font-size: 18px; font-weight: 800; }
    .progress { font-size: 11.5px; color: #333; margin-bottom: 6px; }
    .note { margin-top: 12px; font-size: 10.5px; color: #333; }
    .sign { margin-top: 20px; display:flex; justify-content: space-between; font-size: 10.5px; }
    .sign div { border-top: 1px solid #555; padding-top: 3px; min-width: 150px; text-align: center; }
    ${brandingCSS}
  </style>
</head>
<body>
  <div class="sheet">
    ${headerHTML}
    <div class="title">
      <h1>Next Visit Slip</h1>
      <span class="ref">Ref ${escapeHtml(data.slipNo)}</span>
    </div>
    <div class="meta">
      <div><b>Patient</b> ${escapeHtml(data.patient.name)}${data.patient.regNumber ? ` (Reg #${escapeHtml(data.patient.regNumber)})` : ""}</div>
      <div><b>Contact</b> ${escapeHtml(data.patient.mobile || "—")}</div>
      <div><b>Package</b> ${escapeHtml(data.packageName)}</div>
      <div><b>Issued</b> ${escapeHtml(data.issuedAt.toLocaleString("en-GB"))}</div>
    </div>
    ${
      data.completedSessionNumber
        ? `<p class="progress">Session <b>${data.completedSessionNumber}</b> of ${data.totalSessions} completed today${data.performedBy ? ` with <b>${escapeHtml(data.performedBy)}</b>` : ""}.</p>`
        : ""
    }
    <div class="date-box">
      <div>
        <div class="label">Next visit — Session ${data.nextSessionNumber} of ${data.totalSessions}</div>
        <div class="value">${escapeHtml(
          data.nextVisitDate.toLocaleDateString("en-GB", {
            weekday: "long",
            day: "2-digit",
            month: "long",
            year: "numeric",
          }),
        )}</div>
      </div>
    </div>
    <p class="progress">${
      remainingAfterNext > 0
        ? `${remainingAfterNext} session(s) will remain after this visit.`
        : `This is the final session of this package.`
    }</p>
    <p class="note">Please bring this slip or quote the reference above on your next visit. Contact the clinic if you need to reschedule.</p>
    <div class="sign">
      <div>Issued by${data.issuedBy ? `: ${escapeHtml(data.issuedBy)}` : ""}</div>
      <div>Patient / Guardian</div>
    </div>
  </div>
</body>
</html>`;
};
