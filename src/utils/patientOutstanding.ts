/**
 * Cross-module outstanding-balance lookup for a single patient, used to warn
 * front-desk staff of existing dues while they're creating a NEW invoice —
 * before the transaction that would trigger the "any data is frozen once
 * finalized/synced" IRD compliance guard. Read-only; never writes anything.
 *
 * Mirrors the exact due-calculation logic already used by the Unified
 * Patient Billing Summary (`PatientBillingTab.tsx`) so the numbers shown
 * here always agree with that page.
 */
import type { MedicinePurchase } from "@/types/models";

import { appointmentBillingService } from "@/services/appointmentBillingService";
import { pathologyBillingService } from "@/services/pathologyBillingService";
import { pharmacyService } from "@/services/pharmacyService";

export interface PatientOutstandingSummary {
  total: number;
  appointmentDue: number;
  pathologyDue: number;
  pharmacyDue: number;
  recordCount: number;
}

// Pharmacy stores no balanceAmount field — derive it the same way
// purchase-detail.tsx / PatientBillingTab.tsx do (return-adjusted net minus
// payments made).
const getPharmacyDue = (purchase: MedicinePurchase): number => {
  const totalReturnedAmount =
    typeof purchase.totalReturnedAmount === "number" &&
    purchase.totalReturnedAmount > 0
      ? purchase.totalReturnedAmount
      : (purchase.returns ?? []).reduce(
          (sum, r) => sum + Math.abs(r.totalAmount || 0),
          0,
        );
  const netAfterReturns = Math.max(
    0,
    (purchase.netAmount || 0) - totalReturnedAmount,
  );
  const paidAmount = Math.round(
    (purchase.paymentHistory || []).reduce((s, p) => s + p.amount, 0),
  );

  return Math.max(0, netAfterReturns - paidAmount);
};

export interface InvoiceLike {
  id: string;
  invoiceNumber?: string;
  status?: string;
  balanceAmount?: number;
  totalAmount?: number;
  isCreditNote?: boolean;
  linkedInvoiceId?: string;
  linkedInvoiceNumber?: string;
}

export interface InvoiceDue<T extends InvoiceLike = InvoiceLike> {
  invoice: T;
  due: number;
}

/**
 * What is still owed on each invoice in the list, after netting the
 * credit notes that reverse it. A credit note — full or partial — is its
 * own negative invoice linked to the original by id/number. The original
 * is immutable once filed with IRD, so its stored balanceAmount never
 * changes; the receivable it represents does. (A flag like hasCreditNote
 * cannot carry this: a partial credit note sets it too, and the rest of
 * the balance is still owed.)
 *
 * Returns one entry per still-owing original invoice (cancelled and
 * credit-note rows themselves excluded) paired with its net-of-credit-note
 * due amount — not just the bare numbers — so a caller can act per-invoice
 * (e.g. group by patient, show an aging date) rather than only sum them.
 */
export const invoiceDues = <T extends InvoiceLike>(
  list: readonly T[],
): InvoiceDue<T>[] => {
  const reversed = new Map<string, number>();

  for (const b of list) {
    if (!b.isCreditNote) continue;
    const key = b.linkedInvoiceId || b.linkedInvoiceNumber;

    if (key) {
      reversed.set(
        key,
        (reversed.get(key) || 0) + Math.abs(b.totalAmount || 0),
      );
    }
  }

  return list
    .filter((b) => b.status !== "cancelled" && !b.isCreditNote)
    .map((invoice) => ({
      invoice,
      due: Math.max(
        0,
        (invoice.balanceAmount || 0) -
          (reversed.get(invoice.id) || 0) -
          (reversed.get(invoice.invoiceNumber || "") || 0),
      ),
    }))
    .filter((entry) => entry.due >= 0.005);
};

export async function getPatientOutstandingSummary(
  patientId: string,
  clinicId: string,
): Promise<PatientOutstandingSummary> {
  // A failed lookup throws. Callers that only want a warning catch it;
  // the one caller that must not guess (patientService.deletePatient)
  // refuses on it. Silently reading "nothing owed" off a failed query was
  // how a delete could proceed past dues it never saw.
  const [appointmentBillings, pathologyBillings, pharmacyPurchases] =
    await Promise.all([
      appointmentBillingService.getBillingByPatient(patientId, clinicId),
      pathologyBillingService.getBillingByPatient(patientId, clinicId),
      pharmacyService.getMedicinePurchasesByPatient(patientId, clinicId),
    ]);

  const appointmentDues = invoiceDues(appointmentBillings);
  const pathologyDues = invoiceDues(pathologyBillings);
  const pharmacyDuesByPurchase = pharmacyPurchases
    .map((p) => getPharmacyDue(p))
    .filter((due) => due > 0);

  const appointmentDue = appointmentDues.reduce((s, d) => s + d.due, 0);
  const pathologyDue = pathologyDues.reduce((s, d) => s + d.due, 0);
  const pharmacyDue = pharmacyDuesByPurchase.reduce((s, due) => s + due, 0);

  return {
    total: appointmentDue + pathologyDue + pharmacyDue,
    appointmentDue,
    pathologyDue,
    pharmacyDue,
    recordCount:
      appointmentDues.length +
      pathologyDues.length +
      pharmacyDuesByPurchase.length,
  };
}
