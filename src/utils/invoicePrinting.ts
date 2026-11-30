import {
  getPrintBrandingCSS,
  getPrintHeaderHTML,
  getPrintFooterHTML,
  getPrintFontsLinkHTML,
} from "./printBranding";

import { PathologyBilling, AppointmentBilling } from "@/types/models";
import { PrintLayoutConfig } from "@/types/printLayout";
import { numberToWords } from "./numberToWords";
import { adToBS } from "./dateConverter";
import { parseLocalDate, formatLocalDate } from "./localDate";
import { isCommissionOnlyLine } from "@/services/core/visitChargeCore";

export type PrintFormat =
  | "A4"
  | "A4_HALF"
  | "THERMAL_80MM"
  | "THERMAL_58MM"
  | "THERMAL_4INCH";

export interface UnifiedInvoiceItem {
  name: string;
  subtext?: string;
  quantity: number;
  price?: number;
  amount: number;
  /** IRD-required tax classification code. Printed as its own column on
   * A4/A5; folded into the subtext line on thermal, where an extra column
   * doesn't fit a 58mm receipt. */
  hsCode?: string;
}

export interface UnifiedInvoice {
  invoiceType: 'pathology' | 'appointment' | 'pharmacy';
  invoiceNumber: string;
  invoiceDate: Date | string;
  patientName: string;
  patientPanVat?: string;
  patientPhone?: string;
  patientAddress?: string;
  buyerPan?: string;
  subtotal: number;
  discountAmount?: number;
  taxableAmount?: number;
  /** Net post-discount value of items marked non-taxable/exempt — the
   * complement of taxableAmount (taxableAmount + exemptAmount + taxAmount
   * = totalAmount, per taxEngine.ts's calculateTaxBreakdown). Printed
   * alongside Taxable Amount so a mixed or fully-exempt invoice shows
   * where the rest of the total actually sits, instead of just a
   * standalone "Taxable Amount: 0" with no explanation. */
  exemptAmount?: number;
  taxPercentage?: number;
  taxAmount?: number;
  totalAmount: number;
  paidAmount: number;
  previousDuePaidAmount?: number;
  balanceAmount: number;
  irdSynced?: boolean;
  // Required on the printed invoice by IRD's Electronic Billing Procedure, Schedule 6.
  paymentMethod?: string;
  items: UnifiedInvoiceItem[];
  cliniciansHtml?: string;
  // Credit Note (sales return) marking — must be visually distinct from a
  // normal tax invoice, per IRD's cancellation/return provisions.
  isCreditNote?: boolean;
  creditNoteNote?: string;
  // A cancelled invoice must never print looking like a valid, unmarked tax
  // document — same visual-distinction requirement as Credit Note above.
  isCancelled?: boolean;
  cancelledNote?: string;
}

const formatCurrency = (amount: number) => `NPR ${amount.toLocaleString()}`;

/**
 * IRD's Electronic Billing Procedure, Schedule 6, defines three invoice
 * title variants: for VAT-registered clinics, the full "Tax Invoice" (has a
 * VAT line) or "Abbreviated Tax Invoice" (no VAT line — this specific bill
 * has no taxable amount); for a clinic that is NOT VAT-registered
 * (income-tax-only), a plain "Invoice" with no Taxable Amount/VAT rows at
 * all. Shared so both invoicePrinting.ts and pharmacy's print template stay
 * in sync on which title a given bill should carry.
 */
export const getIrdInvoiceTitle = (
  taxAmount?: number,
  isVatRegistered: boolean = true,
): string => {
  if (!isVatRegistered) return "बिल (INVOICE)";
  return (taxAmount || 0) > 0
    ? "कर बिजक (TAX INVOICE)"
    : "संक्षिप्त कर बिजक (ABBREVIATED TAX INVOICE)";
};

/**
 * "Taxable Amount" is a required row on both Tax Invoice and Abbreviated Tax
 * Invoice per Schedule 6 — it must show even when 0 for a fully exempt sale,
 * never be omitted. Only the VAT % line disappears for non-taxable bills.
 */
export const getIrdTaxableAmount = (
  taxAmount: number | undefined,
  taxableAmount: number | undefined,
  fallbackBase: number,
): number => {
  if (typeof taxableAmount === "number") return taxableAmount;
  return (taxAmount || 0) > 0 ? fallbackBase : 0;
};

// Payment method values are stored as machine keys (e.g. "mobile_banking",
// "bank_transfer") — humanize for the printed "Method of Payment" line.
export const formatPaymentMethod = (method?: string): string => {
  if (!method) return "Cash";
  return method
    .replace(/[_-]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
};

/**
 * IRD's Electronic Billing Procedure, Schedule 6, requires the printed
 * "Method of Payment" line to be exactly one of Cash / Cheque / Creditor /
 * Other — a narrower set than the clinic's actual configurable payment
 * methods (card, mobile banking, bank transfer, etc). Maps into that
 * required category for the legal document while keeping the clinic's own
 * detail visible alongside it (e.g. "Other (Mobile Banking)").
 */
export const getIrdPaymentCategory = (
  method: string | undefined,
  balanceAmount: number | undefined,
): "Cash" | "Cheque" | "Creditor" | "Other" => {
  const m = (method || "").toLowerCase();

  if (m.includes("cheque") || m.includes("check")) return "Cheque";
  if (m.includes("cash")) return "Cash";
  if (method) return "Other";
  // No method was actually recorded — this is the only case "Creditor" is a
  // reasonable inference (payment genuinely outstanding, nothing collected).
  // A method being selected but payment not yet marked complete (this app
  // records payment as a separate step after invoice creation) must NOT be
  // read as a credit sale — that would mislabel almost every fresh invoice.
  return (balanceAmount || 0) > 0 ? "Creditor" : "Cash";
};

const formatDate = (date: Date | string) => {
  const d = typeof date === "string" ? parseLocalDate(date) : date;
  return d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
};

/**
 * The batch(es) a dispensed medicine line actually came out of, for the
 * subtext line under the item name.
 *
 * Printed because a patient returning an item, and the clinic answering a
 * recall, both need to know which lot left the shelf — and the invoice is
 * the only copy that leaves the building. It goes in the subtext rather
 * than a new column so the IRD-mandated columns (S.N. / Item / HS Code /
 * Qty / Price / Amount) are untouched, and so it survives the 58mm thermal
 * layout, which already drops the Price column to fit.
 *
 * FEFO can split one line across several batches, so each is named with the
 * quantity taken from it; a single batch prints without the quantity, which
 * would just repeat the Qty column.
 *
 * expiryDate arrives as a Firestore Timestamp, a Date or a string depending
 * on the read path — all three are handled rather than assumed.
 */
export const batchSubtext = (
  allocations:
    | Array<{ batchNumber?: string; quantity?: number; expiryDate?: any }>
    | undefined,
): string | undefined => {
  const named = (allocations || []).filter((a) => a && a.batchNumber);

  if (!named.length) return undefined;

  const expiryOf = (raw: any): string => {
    if (!raw) return "";
    const d =
      typeof raw?.toDate === "function"
        ? raw.toDate()
        : raw instanceof Date
          ? raw
          : parseLocalDate(raw);

    if (isNaN(d.getTime())) return "";

    return d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
  };

  return named
    .map((a) => {
      const qty = named.length > 1 && a.quantity ? ` x${a.quantity}` : "";
      const exp = expiryOf(a.expiryDate);

      return `Batch: ${a.batchNumber}${qty}${exp ? ` (Exp: ${exp})` : ""}`;
    })
    .join(" | ");
};

// IRD's invoice date fields are expected in both AD and BS (Nepali calendar).
const formatDateWithBS = (date: Date | string) => {
  const d = typeof date === "string" ? parseLocalDate(date) : date;
  try {
    return `${formatDate(d)} (BS ${adToBS(d).formatted})`;
  } catch {
    return formatDate(d);
  }
};

/**
 * Core engine for generating unified HTML invoice layouts.
 */
export const generateUnifiedInvoiceHTML = (
  invoice: UnifiedInvoice,
  format: PrintFormat,
  clinic: any,
  layoutConfig: any,
  // 0 = original; N = the Nth reprint — IRD requires reprints to be marked
  // "Copy of Original – 1, 2, 3…", not just a generic "copy" label.
  copyNumber: number = 0,
  printedBy: string = ""
): string => {
  const isThermal =
    format === "THERMAL_80MM" ||
    format === "THERMAL_58MM" ||
    format === "THERMAL_4INCH";

  let thermalWidth = "80mm";
  if (format === "THERMAL_80MM") thermalWidth = "80mm";
  else if (format === "THERMAL_58MM") thermalWidth = "58mm";
  else if (format === "THERMAL_4INCH") thermalWidth = "104mm";
  else if (isThermal && layoutConfig?.thermalPaperWidthMm) {
    thermalWidth = `${layoutConfig.thermalPaperWidthMm}mm`;
  }

  const brandingCSS = layoutConfig ? getPrintBrandingCSS(layoutConfig, isThermal) : "";
  const headerHTML = layoutConfig ? getPrintHeaderHTML(layoutConfig, clinic, isThermal) : "";
  // Defaults to VAT-registered (existing behavior) — CBMS is fundamentally
  // a VAT-context system, so only an explicit `false` opts a clinic out.
  const isVatRegistered = clinic?.isVatRegistered !== false;

  // Footer text depends on the invoice type
  let footerType: "pathology" | "appointment" | "pharmacy" = invoice.invoiceType;
  let footerHTML = layoutConfig ? getPrintFooterHTML(layoutConfig, footerType as any) : "";

  // HS Code column: required by Schedule 6/r.17 format, but per-line values
  // are routinely blank — the rule only mandates one for imported goods,
  // leaves it optional for domestic goods, and doesn't apply to services at
  // all. A4/A5 has room for its own column; a 58mm thermal receipt is
  // already dropping the Price column to fit, so HS Code folds into the
  // existing subtext line there instead of adding a column that would
  // overflow the paper.
  const itemsHtml = invoice.items
    // A service shared by more than one clinician bills the patient on
    // exactly one line (price > 0); every OTHER clinician assigned to it
    // gets a line with price 0 — nothing added to this invoice — whose
    // amount instead carries their OWN commission base (see
    // asCommissionOnlyLine / buildPackageSessionLine). That's an internal
    // payout detail, not a patient-facing charge, so it's dropped from the
    // printed invoice entirely (not even as a "Price: -, Amount: 0" row,
    // which read as a billing error / duplicate line to patients and
    // staff) — the on-screen invoice views already do the same. This only
    // changes what's rendered here; the commission records themselves are
    // created from this billing's own items elsewhere and are untouched.
    .filter((item) => !isCommissionOnlyLine(item))
    .map((item, index) => {
      const thermalSubtext = isThermal
        ? [item.subtext, `HS: ${item.hsCode || "-"}`]
            .filter(Boolean)
            .join(" &middot; ")
        : item.subtext;

      return `<tr>
          <td class="text-center" style="text-align: center;">${index + 1}</td>
          <td style="text-align: ${isThermal ? 'center' : 'left'};">
            <div style="font-weight: 500;">${item.name}</div>
            ${thermalSubtext ? `<div style="font-size: ${isThermal ? '0.9em' : '10px'}; color: #000000; font-weight: 600; margin-top: 2px;">${thermalSubtext}</div>` : ''}
          </td>
          ${!isThermal ? `<td class="text-center" style="text-align: center; white-space: nowrap;">${item.hsCode || "-"}</td>` : ""}
          <td class="text-center" style="text-align: center; white-space: nowrap;">${item.quantity}</td>
          ${!isThermal ? `<td style="text-align: right; white-space: nowrap;">${item.price !== undefined ? formatCurrency(item.price) : '-'}</td>` : ""}
          <td style="text-align: right; white-space: nowrap; font-weight: 600;">${formatCurrency(item.amount)}</td>
        </tr>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
  ${layoutConfig ? getPrintFontsLinkHTML() : ""}
  <title>Invoice - ${invoice.invoiceNumber}</title>
  <style>
    @page {
      ${format === "A4_HALF" ? "size: A5 landscape; margin: 0;" : format === "A4" ? "size: A4; margin: 0;" : `size: ${thermalWidth} auto; margin: 0;`}
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: white;
      -webkit-print-color-adjust: exact;
      width: 100%;
    }
    body {
      font-family: ${layoutConfig?.fontFamily || "'Nunito', 'Plus Jakarta Sans', 'Inter', system-ui, Arial, sans-serif"};
      color: ${layoutConfig?.textColor || "#333"};
      font-size: ${isThermal ? "9px" : layoutConfig?.contentFontSize ? `${layoutConfig.contentFontSize}px` : "12px"};
      line-height: 1.3;
    }
    .print-container {
      width: ${isThermal ? thermalWidth : "100%"};
      margin: 0 auto;
      background: white;
      display: flex;
      flex-direction: column;
      min-height: auto;
      padding: ${isThermal ? "2mm" : "5mm 8mm"};
      box-sizing: border-box;
    }
    
    ${brandingCSS}

    .content {
      flex: 1;
      padding: ${isThermal ? "2mm 0" : "4mm 6mm"};
      min-height: 0;
    }
    .document-title {
      text-align: center;
      margin: 2px 0 4px 0;
    }
    .document-title h2 {
      font-size: 15px;
      font-weight: 800;
      margin: 0;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: #000000;
    }
    .items-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: ${isThermal ? "8px" : "10px"};
    }
    .items-table th,
    .items-table td {
      border: 1px solid #e2e8f0;
      padding: ${isThermal ? "4px 4px" : "6px 8px"};
      font-size: ${isThermal ? "1em" : "13px"};
      color: #000000;
    }
    .items-table th {
      background-color: #f1f5f9;
      font-weight: 800;
      text-align: center;
      text-transform: uppercase;
      font-size: ${isThermal ? "0.85em" : "12px"};
      letter-spacing: 0.05em;
      color: #000000;
    }
    .summary-section {
      display: flex;
      justify-content: flex-end;
      margin-top: 6px;
    }
    .summary-table { width: ${isThermal ? '100%' : '340px'}; min-width: ${isThermal ? '100%' : '340px'}; border-collapse: collapse; }
    .summary-table td {
      padding: ${isThermal ? "3px 4px" : "4px 8px"};
      border-bottom: 1px solid #f1f5f9;
      font-size: ${isThermal ? "1em" : "13px"};
      color: #000000;
      white-space: nowrap;
    }
    .summary-table td:first-child { padding-right: 20px; }
    .text-right { text-align: right !important; }
    .text-center { text-align: center !important; }
    .font-bold { font-weight: 700; color: #000000; }

    @media screen {
      body {
        background-color: #f1f5f9;
        display: flex;
        justify-content: center;
        padding: 40px 20px;
      }
      .print-container {
        width: ${isThermal ? thermalWidth : "210mm"};
        min-height: ${isThermal ? "auto" : "297mm"};
        box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04);
        border-radius: 8px;
        position: relative;
      }
      .print-container::before {
        content: "PRINT PREVIEW";
        position: absolute;
        top: -25px;
        left: 0;
        font-size: 10px;
        font-weight: 800;
        color: #94a3b8;
        letter-spacing: 0.1em;
      }
    }

    @media print {
      body { 
        -webkit-print-color-adjust: exact;
        background: white !important;
        padding: 0 !important;
      }
      .print-container {
        box-shadow: none !important;
        width: 100% !important;
        margin: 0 !important;
        padding: ${isThermal ? "2mm" : "10mm"} !important;
      }
    }
  </style>
</head>
<body>
  <div class="print-container">
    ${headerHTML}
    ${copyNumber > 0 ? `<div style="text-align: right; margin: 4px 0 0 0;"><span style="display: inline-block; border: 1px solid #94a3b8; border-radius: 3px; padding: 1px 7px; font-size: 10px; font-weight: 700; color: #475569; text-transform: uppercase; letter-spacing: 0.08em;">Copy of Original &ndash; ${copyNumber}</span></div>` : ""}
    
    <div class="content">
      <div class="document-title">
        ${invoice.isCreditNote ? `<div style="text-align: center; font-weight: 800; font-size: 15px; color: #b91c1c; letter-spacing: 0.05em; border: 2px solid #b91c1c; padding: 4px 0; margin-bottom: 6px;">मूल्य फिर्ता बिजक (CREDIT NOTE / SALES RETURN)</div>` : ""}
        ${invoice.isCancelled ? `<div style="text-align: center; font-weight: 800; font-size: 15px; color: #b91c1c; letter-spacing: 0.05em; border: 2px solid #b91c1c; padding: 4px 0; margin-bottom: 6px;">रद्द गरिएको बिजक (CANCELLED — NOT A VALID TAX DOCUMENT)</div>` : ""}
        <h2>${getIrdInvoiceTitle(invoice.taxAmount, isVatRegistered)}</h2>
        ${isVatRegistered && !invoice.isCreditNote && !invoice.isCancelled && (invoice.taxAmount || 0) <= 0 ? `<div style="font-size: 10.5px; color: #64748b; text-align: center; margin-top: 3px;">No VAT applicable — all items on this bill are tax-exempt</div>` : ""}
        ${invoice.isCreditNote && invoice.creditNoteNote ? `<div style="font-size: 11px; color: #b91c1c; font-weight: 600; margin-top: 6px; text-align: center;">${invoice.creditNoteNote}</div>` : ""}
        ${invoice.isCancelled && invoice.cancelledNote ? `<div style="font-size: 11px; color: #b91c1c; font-weight: 600; margin-top: 6px; text-align: center;">${invoice.cancelledNote}</div>` : ""}
      </div>

      <div style="border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0; padding: ${isThermal ? "6px 0" : "8px 0"}; margin: 10px 0;">
        ${(() => {
          // IRD's format requires BOTH Transaction Date and Invoice Issue
          // Date, so neither can be dropped. They were previously joined into
          // one sentence, each rendered with its AD and BS form — about 110
          // characters that wrapped onto a second line and became the most
          // visually prominent thing on the invoice. Stacking them as a small
          // label/value pair keeps both fields and gives the width back to
          // the invoice number, which is what identifies the document.
          const dated = formatDateWithBS(invoice.invoiceDate);

          if (isThermal) {
            return `<div style="font-size: 13px; color: #000000; margin-bottom: 6px;">
              <div style="font-weight: 700;"># ${invoice.invoiceNumber}</div>
              <div>Transaction Date: ${dated}</div>
              <div>Invoice Issue Date: ${dated}</div>
            </div>`;
          }

          return `<div style="display: flex; justify-content: space-between; align-items: flex-start; width: 100%; gap: 16px; margin-bottom: 8px;">
            <span style="font-size: 15px; font-weight: 700; color: #0f172a; white-space: nowrap; letter-spacing: 0.01em;">${invoice.invoiceNumber}</span>
            <table style="border-collapse: collapse; font-size: 11px; color: #334155;">
              <tr>
                <td style="padding: 0 8px 1px 0; text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap;">Transaction Date</td>
                <td style="padding: 0 0 1px 0; text-align: right; font-weight: 600; color: #0f172a; white-space: nowrap;">${dated}</td>
              </tr>
              <tr>
                <td style="padding: 0 8px 0 0; text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap;">Invoice Issue Date</td>
                <td style="padding: 0; text-align: right; font-weight: 600; color: #0f172a; white-space: nowrap;">${dated}</td>
              </tr>
            </table>
          </div>`;
        })()}
        ${(() => {
          const lbl = `padding: 1px 0; color: #000000; text-transform: uppercase; font-size: 12px; letter-spacing: 0.03em; vertical-align: top; white-space: nowrap;`;
          const val = `padding: 1px 8px 1px 0; font-weight: 600; vertical-align: top;`;
          const patientName =
            invoice.patientName && invoice.patientName !== "Unknown Patient"
              ? invoice.patientName
              : "Unknown Patient";
          const paymentCategory = getIrdPaymentCategory(invoice.paymentMethod, invoice.balanceAmount);
          const paymentDetail = formatPaymentMethod(invoice.paymentMethod);
          // Only show the parenthetical detail when it adds real information
          // — a method was actually recorded, and it says something beyond
          // what the category already states (e.g. skip "Cash (Cash)").
          const paymentLine =
            invoice.paymentMethod && paymentDetail !== paymentCategory
              ? `${paymentCategory} (${paymentDetail})`
              : paymentCategory;

          // Left column is always present (required fields). On the right,
          // Address is also a fixed Schedule 6 field slot — like Purchaser's
          // PAN, it always renders (with a "-" fallback) rather than
          // disappearing when blank; Phone is not schedule-required, so it's
          // only shown when there's actually a value.
          const leftRows = [
            ["Bill To", patientName],
            ["PAN", invoice.buyerPan || invoice.patientPanVat || "-"],
            ["Payment", paymentLine],
          ];
          // Address first so it lands on a fixed row position regardless of
          // whether the optional Phone row is present.
          const rightRows = [
            ["Address", invoice.patientAddress || "-"],
            invoice.patientPhone ? ["Phone", invoice.patientPhone] : null,
          ].filter(Boolean) as [string, string][];

          if (isThermal) {
            const allRows = [...leftRows, ...rightRows];
            return `<table style="width: 100%; border-collapse: collapse; font-size: 13px; color: #000000;">
              ${allRows.map(([label, value]) => `<tr><td style="width: 70px; ${lbl}">${label}</td><td style="${val}">${value}</td></tr>`).join("")}
            </table>`;
          }

          const rowCount = Math.max(leftRows.length, rightRows.length);
          const bodyRows = Array.from({ length: rowCount }, (_, i) => {
            const [ll, lv] = leftRows[i] || ["", ""];
            const [rl, rv] = rightRows[i] || ["", ""];

            return `<tr>
              <td style="width: 78px; ${lbl}">${ll}</td>
              <td style="width: 40%; ${val}">${lv}</td>
              <td style="width: 65px; ${lbl}">${rl}</td>
              <td style="${val}">${rv}</td>
            </tr>`;
          }).join("");

          return `<table style="width: 100%; border-collapse: collapse; font-size: 13px; color: #000000;">${bodyRows}</table>`;
        })()}
      </div>

      <table class="items-table">
        <thead>
          <tr>
            <th style="width: 40px; text-align: center;">S.N.</th>
            <th style="text-align: left;">Item / Service</th>
            ${!isThermal ? `<th style="width: 70px; text-align: center; white-space: nowrap;">HS Code</th>` : ""}
            <th style="width: 50px; text-align: center; white-space: nowrap;">Qty</th>
            ${!isThermal ? `<th style="width: 100px; text-align: right; white-space: nowrap;">Price</th>` : ""}
            <th style="width: 110px; text-align: right; white-space: nowrap;">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${itemsHtml}
        </tbody>
      </table>
      
      <div class="summary-section">
        <table class="summary-table">
          <tr>
            <td>Gross Amount</td>
            <td class="text-right">${formatCurrency(invoice.subtotal)}</td>
          </tr>
          <tr><td>Discount % (${invoice.subtotal > 0 ? (((invoice.discountAmount || 0) / invoice.subtotal) * 100).toFixed(1) : "0.0"}%)</td><td class="text-right">- ${formatCurrency(invoice.discountAmount || 0)}</td></tr>
          ${isVatRegistered ? `<tr><td>Taxable Amount</td><td class="text-right">${formatCurrency(getIrdTaxableAmount(invoice.taxAmount, invoice.taxableAmount, invoice.subtotal - (invoice.discountAmount || 0)))}</td></tr>` : ""}
          ${(() => {
            if (!isVatRegistered) return "";
            // Same "always show, even 0" treatment as Taxable Amount above —
            // the two are complements of the same post-discount total, so
            // showing one without the other leaves half the breakdown
            // unexplained on a fully taxable or fully exempt invoice alike.
            const taxableBase = getIrdTaxableAmount(
              invoice.taxAmount,
              invoice.taxableAmount,
              invoice.subtotal - (invoice.discountAmount || 0),
            );
            const netPostDiscount =
              invoice.subtotal - (invoice.discountAmount || 0);
            const exempt =
              typeof invoice.exemptAmount === "number"
                ? invoice.exemptAmount
                : Math.max(0, netPostDiscount - taxableBase);

            return `<tr><td>Non-Taxable / Exempt Amount</td><td class="text-right">${formatCurrency(exempt)}</td></tr>`;
          })()}
          ${(() => {
            if (!isVatRegistered || (invoice.taxAmount || 0) <= 0) return "";
            // Gate on taxAmount (what was actually charged), not
            // taxPercentage — an invoice can have real taxAmount with a
            // missing/stale taxPercentage field (e.g. per-item tax rates
            // that don't collapse to one invoice-level percentage), and
            // gating on taxPercentage alone used to hide the VAT line
            // entirely on such invoices even though tax was genuinely
            // charged and included in the Total.
            const taxableBase = getIrdTaxableAmount(
              invoice.taxAmount,
              invoice.taxableAmount,
              invoice.subtotal - (invoice.discountAmount || 0),
            );
            const effectiveRate =
              invoice.taxPercentage ||
              (taxableBase > 0
                ? Math.round(((invoice.taxAmount || 0) / taxableBase) * 100)
                : 0);

            return `<tr><td>VAT (${effectiveRate}%)</td><td class="text-right">${formatCurrency(invoice.taxAmount || 0)}</td></tr>`;
          })()}
          <tr class="font-bold">
            <td style="border-top: 2px solid #0f172a; padding-top: 6px; font-size: 14px; letter-spacing: 0.02em;">Total Amount</td>
            <td class="text-right" style="border-top: 2px solid #0f172a; padding-top: 6px; font-size: 16px; font-weight: 800; color: #0f172a; white-space: nowrap;">${formatCurrency(invoice.totalAmount)}</td>
          </tr>
        </table>
      </div>
      
      ${(() => {
        // The amount in words restates the Total, so it belongs WITH the money
        // rather than floating under it as an orphaned line — it reads as part
        // of the summary now instead of as the start of the footer.
        const words = `Rupees ${numberToWords(invoice.totalAmount || 0)} Only`;

        if (isThermal) {
          return `
            <div style="margin-top: 6px; padding-top: 6px; border-top: 1px dashed #cbd5e1; font-size: 12px; color: #0f172a;">
              <span style="text-transform: uppercase; letter-spacing: 0.04em; color: #475569; font-size: 10px;">Amount in words</span><br/>
              <strong>${words}</strong>
            </div>
            <div style="margin-top: 12px; font-size: 11px; color: #475569;">
              Printed by: <strong style="color: #0f172a;">${printedBy || "—"}</strong>
            </div>
            <div style="margin-top: 18px; text-align: center; font-size: 11px; color: #475569;">
              <div style="border-top: 1px solid #0f172a; width: 60%; margin: 0 auto 3px auto;"></div>
              Authorized Signature
            </div>`;
        }

        return `
          <div style="margin-top: 6px; padding: 7px 10px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 3px; font-size: 12.5px; color: #0f172a;">
            <span style="text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; font-size: 10px; margin-right: 6px;">Amount in words</span>
            <strong>${words}</strong>
          </div>

          <div style="margin-top: 34px; display: flex; justify-content: space-between; align-items: flex-end; gap: 40px;">
            <!-- An audit field (Schedule 5 "Printed_by"), not a second
                 signature — it was previously laid out identically to the
                 signature block, so the two read as a matching pair. -->
            <div style="font-size: 10.5px; color: #64748b; line-height: 1.5;">
              Printed by <span style="color: #0f172a; font-weight: 600;">${printedBy || "—"}</span>
            </div>
            <!-- Rule first, label beneath: the conventional place to sign, and
                 a real border rather than a row of underscores. -->
            <div style="text-align: center; min-width: 210px;">
              <div style="border-top: 1px solid #0f172a; margin-bottom: 4px;"></div>
              <div style="font-size: 11px; color: #334155; letter-spacing: 0.03em;">Authorized Signature</div>
            </div>
          </div>`;
      })()}
    </div>
    
    ${!isThermal && footerHTML
      ? footerHTML
      : `
    ${(() => {
      // "Computerized Billing System" is a statement ABOUT the document and
      // belongs in the margin, not in bold competing with the content.
      //
      // The thank-you line used to be hardcoded as a fallback, so a clinic
      // that had deliberately cleared its footer text still got marketing
      // printed on a tax document. It now appears only when one is actually
      // configured.
      const configured =
        (invoice.invoiceType === "appointment" ? layoutConfig?.appointmentFooterText : "") ||
        (invoice.invoiceType === "pathology" ? layoutConfig?.pathologyFooterText : "") ||
        layoutConfig?.footerText ||
        "";
      const message = layoutConfig?.showFooter ? String(configured).trim() : "";

      return `
    <div style="margin-top: ${isThermal ? "10px" : "18px"}; text-align: center; border-top: 1px solid #e2e8f0; padding-top: 6px; line-height: 1.6;">
      ${message ? `<p style="margin: 0 0 2px 0; font-size: 11px; color: #334155;">${message}</p>` : ""}
      <p style="margin: 0; font-size: 9.5px; color: #94a3b8; letter-spacing: 0.06em; text-transform: uppercase;">Computerized Billing System</p>
      ${isThermal ? `<p style="margin: 2px 0 0 0; font-size: 9.5px; color: #94a3b8;">${new Date().toLocaleString()}</p>` : ""}
    </div>
    `;
    })()}
    `
    }
  </div>
</body>
</html>`;
};

/**
 * Wrapper for pathology invoices
 */
export const generateInvoiceHTML = (
  billing: PathologyBilling,
  format: PrintFormat,
  clinic: any,
  layoutConfig: any,
  copyNumber: number = 0,
  printedBy: string = ""
): string => {
  const unifiedInvoice: UnifiedInvoice = {
    invoiceType: 'pathology',
    invoiceNumber: billing.invoiceNumber,
    invoiceDate: billing.invoiceDate,
    patientName: billing.patientName,
    patientPanVat: billing.patientPanVat,
    patientPhone: billing.patientPhone,
    patientAddress: billing.patientAddress,
    subtotal: billing.subtotal || 0,
    discountAmount: billing.discountAmount || 0,
    // Prefer the actual per-item taxable base stored on the invoice (items
    // can each be independently taxable) — only fall back to "the whole
    // post-discount amount" when that real figure wasn't persisted (legacy
    // invoices predating per-item tax).
    taxableAmount:
      typeof billing.taxableAmount === "number"
        ? billing.taxableAmount
        : (billing.taxPercentage || 0) > 0
          ? (billing.subtotal || 0) - (billing.discountAmount || 0)
          : undefined,
    exemptAmount: billing.exemptAmount,
    taxPercentage: billing.taxPercentage || 0,
    taxAmount: billing.taxAmount || 0,
    totalAmount: billing.totalAmount || 0,
    paidAmount: billing.paidAmount || 0,
    balanceAmount: billing.balanceAmount || 0,
    irdSynced: billing.irdSynced,
    paymentMethod: billing.paymentMethod,
    isCreditNote: billing.isCreditNote,
    creditNoteNote: billing.isCreditNote ? billing.notes : undefined,
    isCancelled: billing.status === "cancelled",
    cancelledNote: billing.status === "cancelled" ? billing.notes : undefined,
    items: billing.items.map(i => ({
      name: i.testName,
      subtext: i.testType ? `(${i.testType})` : undefined,
      quantity: i.quantity,
      price: i.price || 0,
      amount: i.amount || 0,
      hsCode: i.hsCode
    }))
  };

  return generateUnifiedInvoiceHTML(unifiedInvoice, format, clinic, layoutConfig, copyNumber, printedBy);
};

/**
 * Wrapper for appointment invoices
 */
export const generateAppointmentInvoiceHTML = (
  invoice: AppointmentBilling,
  clinic: any,
  layoutConfig: PrintLayoutConfig | null,
  patient: any,
  format: PrintFormat = "A4",
  doctor?: any,
  copyNumber: number = 0,
  printedBy: string = ""
): string => {
  // Get involved clinicians
  const cliniciansMap = new Map();
  const primaryDocId = invoice.doctorId && invoice.doctorId !== "unassigned" ? invoice.doctorId : doctor?.id || "unassigned";

  const primaryDocName = (() => {
    if (doctor?.name && doctor.name !== "Unknown Doctor" && doctor.name !== "Expert Cabin") return doctor.name;
    if (invoice.doctorName && invoice.doctorName !== "Unknown Doctor" && invoice.doctorName !== "Expert Cabin") return invoice.doctorName;
    return primaryDocId !== "unassigned" ? "Unknown Doctor" : "Expert Cabin";
  })();

  if (primaryDocName && primaryDocName !== "Unknown Doctor") {
    cliniciansMap.set(primaryDocId, { name: primaryDocName, isPrimary: true });
  }

  invoice.items.forEach((item) => {
    if (item.doctorId && item.doctorId !== "unassigned" && !cliniciansMap.has(item.doctorId)) {
      const name = item.doctorName && item.doctorName !== "Unknown Doctor" && item.doctorName !== "Expert Cabin" ? item.doctorName : "Expert Cabin";
      cliniciansMap.set(item.doctorId, { name, isPrimary: false });
    }
  });

  const cliniciansList = Array.from(cliniciansMap.values());
  const cliniciansHtml = cliniciansList.length > 0
    ? `<div>
        <h3 style="margin: 0 0 6px 0; font-size: 10px; font-weight: 700; color: #000000; text-transform: uppercase; letter-spacing: 0.03em;">${cliniciansList.length > 1 ? "Clinicians" : "Clinician"}:</h3>
        ${cliniciansList.map((c) => `<p style="margin: 2px 0; font-size: 11px; font-weight: 600; color: #000000;">${c.name}${c.isPrimary && cliniciansList.length > 1 ? " (Primary)" : ""}</p>`).join("")}
      </div>`
    : "";

  const unifiedInvoice: UnifiedInvoice = {
    invoiceType: 'appointment',
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate,
    patientName: patient?.name || (invoice.patientName && invoice.patientName !== "Unknown Patient" ? invoice.patientName : "Unknown Patient"),
    // Two fields hold the buyer's PAN and different screens write
    // different ones: the billing counter writes both, the "new
    // appointment" screen writes only buyerPan, and front-office checkout
    // (plus the prescription fallback) writes only patientPanVat — which is
    // also the field the patient record itself uses and the one sent to
    // Java/IRD. Reading buyerPan alone printed a blank Purchaser's PAN on
    // every invoice raised anywhere but that one screen, even though the
    // PAN was on both the invoice and the patient. The patient record is
    // the last resort so print matches the on-screen preview exactly.
    patientPanVat:
      invoice.buyerPan || invoice.patientPanVat || patient?.patientPanVat,
    patientPhone: patient?.mobile,
    patientAddress: patient?.address,
    subtotal: invoice.subtotal || 0,
    discountAmount: invoice.discountAmount || 0,
    // Same reasoning as the pathology wrapper above: prefer the real
    // per-item taxable base when it was persisted on the invoice, since a
    // mixed invoice (e.g. a taxable Skin Test alongside an exempt Doctor
    // Consultation) is not "the whole post-discount amount".
    taxableAmount:
      typeof invoice.taxableAmount === "number"
        ? invoice.taxableAmount
        : invoice.taxPercentage > 0
          ? invoice.subtotal - invoice.discountAmount
          : undefined,
    exemptAmount: invoice.exemptAmount,
    taxPercentage: invoice.taxPercentage || 0,
    taxAmount: invoice.taxAmount || 0,
    totalAmount: invoice.totalAmount || 0,
    paidAmount: invoice.paidAmount || 0,
    previousDuePaidAmount: (invoice as any).previousDuePaidAmount || 0,
    balanceAmount: invoice.balanceAmount || 0,
    irdSynced: invoice.irdSynced,
    paymentMethod: invoice.paymentMethod,
    isCreditNote: invoice.isCreditNote,
    creditNoteNote: invoice.isCreditNote ? invoice.notes : undefined,
    isCancelled: invoice.status === "cancelled",
    cancelledNote: invoice.status === "cancelled" ? invoice.notes : undefined,
    cliniciansHtml,
    items: invoice.items.map(i => ({
      name: i.appointmentTypeName,
      // Which clinician a line is assigned to is internal routing/
      // commission bookkeeping, not something a patient needs to see on
      // their printed copy. The batch it was dispensed from is the
      // opposite: only the printed copy leaves the building, and it is
      // what a return or a recall is traced by.
      subtext: batchSubtext((i as any).batchAllocations),
      quantity: i.quantity,
      price: i.price,
      amount: i.amount,
      hsCode: i.hsCode
    }))
  };

  return generateUnifiedInvoiceHTML(unifiedInvoice, format, clinic, layoutConfig, copyNumber, printedBy);
};

/**
 * Wrapper for generic pharmacy invoices
 */
export const generatePharmacyInvoiceHTML = (
  saleData: any,
  format: PrintFormat,
  clinic: any,
  layoutConfig: any,
  copyNumber: number = 0,
  printedBy: string = ""
): string => {
  const unifiedInvoice: UnifiedInvoice = {
    invoiceType: 'pharmacy',
    invoiceNumber: saleData.invoiceNumber || saleData.id,
    invoiceDate: saleData.invoiceDate || saleData.createdAt || new Date(),
    patientName: saleData.patientName || saleData.customerName || "Cash Customer",
    patientPanVat: saleData.patientPanVat || saleData.buyerPan,
    patientPhone: saleData.patientPhone || saleData.customerPhone,
    patientAddress: saleData.patientAddress || saleData.customerAddress,
    subtotal: saleData.subtotal || 0,
    discountAmount: saleData.discountAmount || 0,
    taxableAmount: saleData.taxableAmount || (saleData.taxPercentage > 0 ? (saleData.subtotal - (saleData.discountAmount || 0)) : 0),
    exemptAmount: saleData.exemptAmount,
    taxPercentage: saleData.taxPercentage || 0,
    taxAmount: saleData.taxAmount || 0,
    totalAmount: saleData.totalAmount || 0,
    paidAmount: saleData.paidAmount || 0,
    balanceAmount: saleData.balanceAmount || 0,
    irdSynced: saleData.irdSynced,
    paymentMethod: saleData.paymentMethod || saleData.paymentType,
    isCreditNote: saleData.isCreditNote,
    creditNoteNote: saleData.creditNoteNote,
    items: (saleData.items || []).map((i: any) => ({
      name: i.name || i.medicineName || i.itemName,
      subtext: i.subtext || (i.batchNumber ? `Batch: ${i.batchNumber}` : undefined),
      quantity: i.quantity || 1,
      price: i.price || i.unitPrice || 0,
      amount: i.amount || i.totalPrice || (i.quantity * (i.price || i.unitPrice || 0)),
      hsCode: i.hsCode
    }))
  };

  return generateUnifiedInvoiceHTML(unifiedInvoice, format, clinic, layoutConfig, copyNumber, printedBy);
};


export const generatePatientSlipHTML = (
  patient: any,
  clinic: any,
  format: PrintFormat,
  layoutConfig: PrintLayoutConfig | null,
): string => {
  const isThermal =
    format === "THERMAL_80MM" ||
    format === "THERMAL_58MM" ||
    format === "THERMAL_4INCH";

  // Use config-defined width if available and format is thermal
  let thermalWidth = "80mm";

  if (format === "THERMAL_80MM") thermalWidth = "80mm";
  else if (format === "THERMAL_58MM") thermalWidth = "58mm";
  else if (format === "THERMAL_4INCH") thermalWidth = "104mm";
  else if (isThermal && layoutConfig?.thermalPaperWidthMm) {
    thermalWidth = `${layoutConfig.thermalPaperWidthMm}mm`;
  }

  const brandingCSS = layoutConfig
    ? getPrintBrandingCSS(layoutConfig, isThermal)
    : "";

  // Helper for date formatting
  const formatDate = (date: Date | string) => {
    const d = typeof date === "string" ? parseLocalDate(date) : date;

    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  };

  const calculateAge = (dob: Date | string): number => {
    const today = new Date();
    const b = typeof dob === "string" ? parseLocalDate(dob) : dob;
    let a = today.getFullYear() - b.getFullYear();

    if (
      today.getMonth() < b.getMonth() ||
      (today.getMonth() === b.getMonth() && today.getDate() < b.getDate())
    )
      a--;

    return a;
  };

  const ageGender = [
    patient.dob
      ? calculateAge(patient.dob) + " yrs"
      : patient.age
        ? patient.age + " yrs"
        : "",
    patient.gender || "",
  ]
    .filter(Boolean)
    .join(" / ");

  const slipDate = formatLocalDate().replace(/-/g, "/");

  // Layout for A4/A5
  const standardLayout = `
    <table class="slip-table">
      <tbody>
        <tr>
          <td class="label">Reg#:</td><td class="value">${patient.regNumber || ""}</td>
          <td class="label">Name:</td><td class="value">${patient.name}</td>
        </tr>
        <tr>
          <td class="label">Age/Gender:</td><td class="value">${ageGender}</td>
          <td class="label">Date:</td><td class="value">${slipDate}</td>
        </tr>
        <tr>
          <td class="label">Contact:</td><td class="value">${patient.mobile || ""}</td>
          <td class="label">Address:</td><td class="value">${patient.address || ""}</td>
        </tr>
        <tr>
          <td class="label">Ref By:</td><td class="value" colspan="3">${patient.referredBy || ""}</td>
        </tr>
      </tbody>
    </table>
  `;

  // Layout for Thermal
  const thermalLayout = `
    <table class="slip-table-thermal">
      <tbody>
        <tr><td class="label">Reg#:</td><td class="value">${patient.regNumber || ""}</td></tr>
        <tr><td class="label">Name:</td><td class="value">${patient.name}</td></tr>
        <tr><td class="label">Age/Gen:</td><td class="value">${ageGender}</td></tr>
        <tr><td class="label">Date:</td><td class="value">${slipDate}</td></tr>
        <tr><td class="label">Contact:</td><td class="value">${patient.mobile || ""}</td></tr>
        <tr><td class="label">Address:</td><td class="value">${patient.address || ""}</td></tr>
        <tr><td class="label">Ref By:</td><td class="value">${patient.referredBy || ""}</td></tr>
      </tbody>
    </table>
  `;

  return `<!DOCTYPE html>
<html>
<head>
  <title>Patient Slip - ${patient.name}</title>
  <style>
    @page {
      ${format === "A4_HALF" ? "size: A5 landscape; margin: 0;" : format === "A4" ? "size: A4; margin: 0;" : `size: ${thermalWidth} auto; margin: 0;`}
    }
    ${brandingCSS}

    .print-container {
      width: ${isThermal ? thermalWidth : "100%"};
      margin: 0 auto;
      padding: ${isThermal ? "2mm" : "20mm"};
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
    }
    
    .document-title {
      text-align: center;
      margin: ${isThermal ? "5px 0" : "15px 0"};
      border-bottom: 1px solid #333;
      padding-bottom: 5px;
    }
    .document-title h2 {
      font-size: ${isThermal ? "14px" : "18px"};
      margin: 0;
      text-transform: uppercase;
    }

    /* Standard Table Styles */
    .slip-table { width: 100%; border-collapse: collapse; margin-top: 10px; }
    .slip-table td { border: 1px solid #333; padding: 6px 8px; vertical-align: top; }
    .slip-table td.label { background: #f5f5f5; font-weight: bold; width: 15%; }
    .slip-table td.value { width: 35%; }

    /* Thermal Table Styles */
    .slip-table-thermal { width: 100%; border-collapse: collapse; margin-top: 5px; }
    .slip-table-thermal td { border: 1px solid #333; padding: 4px 6px; vertical-align: top; }
    .slip-table-thermal td.label { font-weight: bold; width: 35%; background: #f9f9f9; }
    .slip-table-thermal td.value { width: 65%; }

    .header-thermal {
      text-align: center;
      margin-bottom: 10px;
    }
    .clinic-name-thermal { font-weight: bold; font-size: 14px; margin: 0; }
    .clinic-info-thermal { font-size: 10px; margin: 2px 0; }

    .footer {
      margin-top: 15px;
      text-align: center;
      font-size: 10px;
      color: #000000;
      border-top: 1px solid #eee;
      padding-top: 5px;
    }
    @media print {
      body { -webkit-print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <div class="print-container">
    <div style="text-align: center; margin-bottom: 10px; border-bottom: 1px dashed #eee; padding-bottom: 5px;">
      <h1 style="font-weight: bold; font-size: 14px; margin: 0;">PATIENT SLIP</h1>
    </div>
    
    ${isThermal ? thermalLayout : standardLayout}
    
    <div class="footer">
      <p>Thank you</p>
      <p>${new Date().toLocaleString()}</p>
    </div>
  </div>
</body>
</html>`;
};
