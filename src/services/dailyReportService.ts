import { patientService } from "./patientService";
import { appointmentService } from "./appointmentService";
import { appointmentBillingService } from "./appointmentBillingService";
import { pharmacyService } from "./pharmacyService";
import { walletService } from "./walletService";

import { Patient, Appointment, WalletTransaction } from "@/types/models";
import {
  summariseCashCollections,
  splitRevenueByLineKind,
  type CashCollectionSummary,
  type RevenueByKind,
  type CashRefundEvent,
} from "@/services/core/cashLedgerCore";

export interface DailyBillingSummary {
  id: string;
  type: "appointment" | "pharmacy" | "pathology";
  invoiceNumber: string;
  /** Only set when the row really resolves to a patient record — a pharmacy walk-in name has no id to link. */
  patientId?: string;
  patientName: string;
  /** Only set for appointment invoices; pharmacy/pathology counters aren't a real clinician record. */
  doctorId?: string;
  totalAmount: number;
  paidAmount: number; // Amount paid ON the selected date
  balanceAmount: number;
  date: Date; // Date of the invoice or payment
  paymentStatus: string;
  doctorName?: string;
  /**
   * Whether the invoice itself was created on the selected date, vs. only
   * receiving a payment on it (e.g. clearing a due from an older invoice).
   * "Revenue" cards should count only isCreatedToday invoices; "Collected"
   * cards sum paidAmount across ALL of them — so a same-day due payment on
   * an old invoice can make Collected exceed Revenue for a category. This
   * flag lets the UI split that out instead of presenting one "Collected"
   * number that silently mixes today's sales with old-due clearance.
   */
  isCreatedToday: boolean;
  /**
   * The individual payments recorded against this invoice on the selected
   * date, with how each was funded. `paidAmount` is their sum; this keeps
   * the funding method so wallet-funded payments (internal transfers of
   * money already recognised at deposit time) can be excluded from the
   * day's cash collections instead of being counted a second time.
   */
  paymentsToday?: Array<{ amount: number; method?: string }>;
  /**
   * This invoice's revenue attributed to what was actually sold. A single
   * billing-counter invoice can contain a consultation, lab tests and
   * medicines, so categorising by the collection it came from reported all
   * of it as clinical and left pharmacy/pathology at zero.
   */
  revenueByKind?: RevenueByKind;
  /**
   * How a refund/credit-note's reversed amount was actually given back —
   * set on a pharmacy-return row (MedicinePurchaseReturn.refundMethod) or an
   * appointment/pathology credit-note row (billingLifecycleCore's
   * creditNoteDocumentTail). getDailyReportData reads this to decide
   * whether it subtracts from today's Cash Collection — only a real-money
   * method does (see cashLedgerCore's NON_MONETARY_REFUND_METHODS).
   */
  refundMethod?: string;
  /**
   * For an appointment/pathology credit-note row only: the estimated
   * non-wallet amount actually being refunded, capped at what was paid by
   * a means other than the wallet (see buildItemizedCreditNoteSkeleton) —
   * deliberately NOT the same as Math.abs(totalAmount), which is the full
   * accounting reversal and can exceed what was ever collected. Pharmacy
   * returns have no equivalent field; getDailyReportData falls back to
   * Math.abs(totalAmount) for those, as it always has.
   */
  refundedAmount?: number;
}

export interface DailyReportData {
  patients: Patient[];
  appointments: Appointment[];
  billing: DailyBillingSummary[];
  /** Wallet movements on this date — where front-desk cash first lands. */
  walletTransactions: WalletTransaction[];
  /**
   * What the clinic actually collected today, reconciled so that a deposit
   * applied to an invoice the same day is not counted twice.
   */
  cash: CashCollectionSummary;
}

/**
 * Service for fetching daily report data
 */
export const dailyReportService = {
  /**
   * Get patients registered on a specific date
   * @param {string} clinicId - ID of the clinic
   * @param {Date} date - Date to get patients for
   * @returns {Promise<Patient[]>} - Array of patients registered on the date
   */
  async getDailyPatients(
    clinicId: string,
    date: Date,
  ): Promise<Patient[]> {
    try {
      const allPatients = await patientService.getPatientsByClinic(clinicId);

      // Filter patients by registration date (createdAt)
      const startOfDay = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
      );
      const endOfDay = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        23,
        59,
        59,
      );

      return allPatients.filter((patient) => {
        const createdAt = patient.createdAt;

        if (!createdAt) return false;

        const patientDate = new Date(createdAt);

        return patientDate >= startOfDay && patientDate <= endOfDay;
      });
    } catch (error) {
      console.error("Error fetching daily patients:", error);
      throw error;
    }
  },

  /**
   * Get appointments for a specific date
   * @param {string} clinicId - ID of the clinic
   * @param {Date} date - Date to get appointments for
   * @returns {Promise<Appointment[]>} - Array of appointments for the date
   */
  async getDailyAppointments(
    clinicId: string,
    date: Date,
  ): Promise<Appointment[]> {
    try {
      return await appointmentService.getAppointmentsByDate(date, clinicId);
    } catch (error) {
      console.error("Error fetching daily appointments:", error);
      throw error;
    }
  },

  /**
   * Get unified appointment and pharmacy billing/invoices for a specific date
   * @param {string} clinicId - ID of the clinic
   * @param {Date} date - Date to get billing for
   * @returns {Promise<DailyBillingSummary[]>} - Array of billing records for the date
   */
  async getDailyBilling(
    clinicId: string,
    date: Date,
  ): Promise<DailyBillingSummary[]> {
    try {
      const startOfDay = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
      ).getTime();
      const endOfDay = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        23,
        59,
        59,
      ).getTime();

      // Include pathologyBillingService
      const { pathologyBillingService } = await import(
        "./pathologyBillingService"
      );

      const [allAppointmentBilling, allPurchases, allPathologyBilling] =
        await Promise.all([
          appointmentBillingService.getBillingByClinic(clinicId),
          pharmacyService.getMedicinePurchasesByClinic(clinicId),
          pathologyBillingService.getBillingByClinic(clinicId),
        ]);

      const summaries: DailyBillingSummary[] = [];

      const processInvoice = (
        id: string,
        type: "appointment" | "pharmacy" | "pathology",
        invoiceNumber: string,
        patientName: string,
        totalAmount: number,
        balanceAmount: number,
        paymentStatus: string,
        doctorName: string,
        createdDate: Date | null,
        paymentHistory: any[] | undefined,
        status?: string,
        /** Only a real record's id links; undefined renders as plain text. */
        patientId?: string,
        doctorId?: string,
        /**
         * The invoice's own lines. A unified counter invoice can carry
         * services, lab tests and medicines together, so revenue has to be
         * attributed by what was sold rather than by which collection the
         * invoice happens to live in.
         */
        lineItems?: Array<{ amount?: number; lineKind?: string | null }>,
        /**
         * Both credit-note skeleton builders (billingLifecycleCore.ts) write
         * `paymentHistory: []` unconditionally and `paymentStatus: "paid"` —
         * meaningful facts about a credit note (no payment was ever made
         * against THIS document), not missing legacy data. The "no
         * paymentHistory" fallback below exists for pre-paymentHistory
         * invoices and must not fire for a credit note, or every credit
         * note reports its full (negative) amount as cash collected today
         * even when the original invoice was never actually paid (a credit
         * note only requires IRD sync, not a paid balance).
         */
        isCreditNote?: boolean,
        /** See DailyBillingSummary.refundMethod. */
        refundMethod?: string,
        /** See DailyBillingSummary.refundedAmount. */
        refundedAmount?: number,
      ) => {
        // A cancelled invoice never counts as revenue — matches how the
        // Reports > Pathology tab already excludes cancelled invoices;
        // this shared helper previously didn't, so a same-day cancelled
        // appointment invoice still inflated Daily Report revenue.
        if (status === "cancelled") return;

        let paidToday = 0;
        let hasPaymentToday = false;
        // Each payment taken today, with how it was funded. A payment whose
        // method is "wallet" is an internal transfer of money already
        // recognised on the day its deposit was taken, so cash reporting
        // must be able to tell the two apart (see cashLedgerCore).
        const paymentsToday: Array<{ amount: number; method?: string }> = [];

        // Sum payments made exactly on this date
        if (paymentHistory && paymentHistory.length > 0) {
          paymentHistory.forEach((p: any) => {
            let pDate = p.date || p.paymentDate;
            let pTime = 0;

            if (pDate) {
              if (typeof pDate.toDate === "function") {
                pTime = pDate.toDate().getTime();
              } else if (pDate.seconds !== undefined) {
                pTime = pDate.seconds * 1000;
              } else {
                pTime = new Date(pDate).getTime();
              }
            }

            if (pTime >= startOfDay && pTime <= endOfDay) {
              paidToday += p.amount;
              hasPaymentToday = true;
              paymentsToday.push({ amount: p.amount, method: p.method });
            }
          });
        } else if (!isCreditNote) {
          // Fallback if no paymentHistory but it was paid/created today —
          // legacy pre-paymentHistory invoices only. A credit note's empty
          // paymentHistory means no payment was ever made against it, so it
          // must not fall into this branch (see the isCreditNote param doc).
          const cTime = createdDate ? createdDate.getTime() : 0;

          if (
            cTime >= startOfDay &&
            cTime <= endOfDay &&
            paymentStatus === "paid"
          ) {
            paidToday = totalAmount;
          }
        }

        const createdTime = createdDate ? createdDate.getTime() : 0;
        const isCreatedToday =
          createdTime >= startOfDay && createdTime <= endOfDay;

        // Include if invoice was created today OR received a payment today
        if (isCreatedToday || hasPaymentToday) {
          summaries.push({
            id,
            type,
            invoiceNumber,
            patientId,
            patientName: patientName || "Unknown",
            doctorId,
            totalAmount,
            paidAmount: paidToday, // Cash collected today
            balanceAmount,
            date: createdDate || new Date(),
            paymentStatus: paymentStatus || "unpaid",
            doctorName,
            isCreatedToday,
            paymentsToday,
            refundMethod,
            refundedAmount,
            // Pharmacy and pathology module invoices are wholly their own
            // kind; an appointment invoice is split by its lines, because
            // the billing counter can put all three on one bill.
            revenueByKind:
              type === "appointment"
                ? splitRevenueByLineKind(lineItems, totalAmount)
                : {
                  clinical: 0,
                  pathology: type === "pathology" ? totalAmount : 0,
                  pharmacy: type === "pharmacy" ? totalAmount : 0,
                },
          });
        }
      };

      // A cancelled invoice's own revenue is correctly never counted —
      // processInvoice's `status === "cancelled"` guard skips it entirely.
      // But cancelBilling allows cancelling an already-PAID invoice (it only
      // blocks on irdSynced, not payment state), and when staff records how
      // that payment was given back, today's Cash Collection needs to see
      // it — the same gap credit notes had before refundMethod tracking.
      // This pushes that refund as its OWN row, dated on the cancellation
      // (cancelledAt), NOT the original invoice date — same reasoning as a
      // pharmacy return's own-date entry below. totalAmount is deliberately
      // 0 here (NOT -refundedAmount): unlike a credit note, which reverses
      // revenue that WAS counted, a cancelled invoice's revenue was never
      // counted in the first place, so this row must have zero revenue
      // impact — only refundedAmount (read by cashRefunds below) carries
      // the actual amount. The refunded figure is embedded in the label
      // instead, since the Amount column would otherwise show a confusing
      // "NPR 0.00" for a row that's entirely about money leaving the drawer.
      const pushCancelRefundRow = (
        billing: any,
        type: "appointment" | "pathology",
        doctorLabel: string,
      ) => {
        if (
          billing.status !== "cancelled" ||
          !billing.refundMethod ||
          !(billing.refundedAmount > 0)
        ) {
          return;
        }

        processInvoice(
          `${billing.id}_cancel_refund`,
          type,
          `${billing.invoiceNumber} (Cancelled — Refunded ${billing.refundedAmount.toLocaleString()})`,
          billing.patientName,
          0,
          0,
          // "paid", not "cancelled" — matches the convention pharmacy-
          // return/credit-note rows already use for a synthetic refund
          // row, so the Finance card's Total/Paid/Partial/Unpaid counts
          // stay internally consistent (a "cancelled" status here would
          // inflate Total without landing in any of the other three
          // buckets).
          "paid",
          doctorLabel,
          billing.cancelledAt ? new Date(billing.cancelledAt) : null,
          undefined,
          undefined,
          billing.patientId,
          billing.doctorId,
          undefined,
          true,
          billing.refundMethod,
          billing.refundedAmount,
        );
      };

      allAppointmentBilling.forEach((billing) => {
        processInvoice(
          billing.id,
          "appointment",
          billing.invoiceNumber,
          billing.patientName,
          billing.totalAmount || 0,
          billing.balanceAmount || 0,
          billing.paymentStatus || "unpaid",
          billing.doctorName || "",
          billing.invoiceDate ? new Date(billing.invoiceDate) : null,
          billing.paymentHistory,
          (billing as any).status,
          billing.patientId,
          billing.doctorId,
          (billing as any).items,
          (billing as any).isCreditNote,
          (billing as any).refundMethod,
          (billing as any).refundedAmount,
        );
        pushCancelRefundRow(billing, "appointment", billing.doctorName || "");
      });

      allPurchases.forEach((purchase) => {
        const bal =
          purchase.paymentStatus === "paid"
            ? 0
            : (purchase as any).balanceAmount || purchase.netAmount || 0;

        // The sale itself — its gross amount, NOT netted against any
        // return. A return is its own separately-dated entry below, on the
        // day it actually happened — matching how appointment/pathology
        // credit notes already work (each is its own document, picked up
        // on its own issue date), and keeping this report's revenue
        // attribution consistent across all three modules. Netting a
        // return back into the ORIGINAL sale's day (the old behavior)
        // meant a day's report could silently read differently tomorrow
        // than it did when first viewed/printed/reconciled today.
        processInvoice(
          purchase.id,
          "pharmacy",
          purchase.purchaseNo,
          purchase.patientName || "Walk-in Customer",
          purchase.netAmount || 0,
          bal,
          purchase.paymentStatus || "unpaid",
          "Pharmacy Counter",
          purchase.purchaseDate ? new Date(purchase.purchaseDate) : null,
          purchase.paymentHistory,
        );

        ((purchase as any).returns ?? []).forEach((ret: any) => {
          processInvoice(
            `${purchase.id}_return_${ret.id}`,
            "pharmacy",
            `${purchase.purchaseNo} (Return)`,
            purchase.patientName || "Walk-in Customer",
            ret.totalAmount || 0, // already negative — see MedicinePurchaseReturn
            0,
            "paid",
            "Pharmacy Counter",
            ret.createdAt ? new Date(ret.createdAt) : null,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            // Same reasoning as a credit note's isCreditNote flag: a return
            // has no paymentHistory of its own, and must not be assumed to
            // be cash collected/paid out today just because it's dated
            // today and marked "paid".
            true,
            // How this refund was actually given back — getDailyReportData
            // reads this to decide whether it subtracts from today's Cash
            // Collection (only "cash" does; see cashLedgerCore.ts).
            ret.refundMethod,
          );
        });
      });

      allPathologyBilling.forEach((billing) => {
        processInvoice(
          billing.id,
          "pathology",
          billing.invoiceNumber,
          billing.patientName,
          billing.totalAmount || 0,
          billing.balanceAmount || 0,
          billing.paymentStatus || "unpaid",
          "Pathology Lab",
          billing.invoiceDate ? new Date(billing.invoiceDate) : null,
          billing.paymentHistory,
          (billing as any).status,
          billing.patientId,
          undefined,
          undefined,
          (billing as any).isCreditNote,
          (billing as any).refundMethod,
          (billing as any).refundedAmount,
        );
        pushCancelRefundRow(billing, "pathology", "Pathology Lab");
      });

      return summaries.sort((a, b) => b.date.getTime() - a.date.getTime());
    } catch (error) {
      console.error("Error fetching daily billing:", error);
      throw error;
    }
  },

  /**
   * Wallet movements for the day — where front-desk cash first lands,
   * before any invoice exists for it.
   */
  async getDailyWalletActivity(
    clinicId: string,
    date: Date,
  ): Promise<WalletTransaction[]> {
    const startOfDay = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
    );
    const endOfDay = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      23,
      59,
      59,
      999,
    );

    try {
      return await walletService.getClinicTransactionsInRange(
        clinicId,
        startOfDay,
        endOfDay,
      );
    } catch (error) {
      // Never let the wallet read break the rest of the report.
      console.error("Error fetching daily wallet activity:", error);

      return [];
    }
  },

  async getDailyReportData(
    clinicId: string,
    date: Date,
  ): Promise<DailyReportData> {
    try {
      const [patients, appointments, billing, walletTransactions] =
        await Promise.all([
          this.getDailyPatients(clinicId, date),
          this.getDailyAppointments(clinicId, date),
          this.getDailyBilling(clinicId, date),
          this.getDailyWalletActivity(clinicId, date),
        ]);

      // Front-desk cash goes into a wallet at check-in and only reaches an
      // invoice at checkout, so invoice payment history alone misses money
      // taken today for a visit that checks out later (or never). Deposits
      // are recognised on the day they arrive; invoice payments funded FROM
      // wallet are treated as internal transfers so nothing is counted
      // twice. See cashLedgerCore for the rule and its tests — including
      // why a package sale's wallet-credit grant (referenceType "package")
      // must not be counted here even though it is also a "deposit" row.
      const deposits = walletTransactions
        .filter((t) => t.type === "deposit")
        .map((t) => ({
          amount: t.amount,
          paymentMethod: t.paymentMethod,
          patientId: t.patientId,
          referenceType: t.referenceType,
        }));

      // A refund-bearing row dated today (a pharmacy return, an
      // appointment/pathology credit note, or a cancelled-and-refunded
      // invoice — each its own row, see getDailyBilling) with a real
      // refundMethod is money that physically left the drawer today.
      // summariseCashCollections only subtracts a real-money method (an
      // "adjustment"/"other"/"wallet" one didn't move real money) — see
      // cashLedgerCore.ts. Not conditioned on totalAmount < 0: a cancel
      // row's totalAmount is deliberately 0 (its revenue was never
      // counted, so it must have no revenue impact), with refundedAmount
      // carrying the actual figure instead — refundMethod's mere presence
      // is what marks a row as a refund event, not the sign of totalAmount.
      const cashRefunds: CashRefundEvent[] = billing
        .filter((b) => b.isCreatedToday && b.refundMethod)
        .map((b) => ({
          amount:
            b.refundedAmount !== undefined
              ? b.refundedAmount
              : Math.abs(b.totalAmount),
          method: b.refundMethod,
        }));

      const cash = summariseCashCollections({
        walletDeposits: deposits,
        invoicePayments: billing.flatMap((b) =>
          (b.paymentsToday || []).map((p) => ({
            amount: p.amount,
            method: p.method,
            invoiceId: b.id,
          })),
        ),
        cashRefunds,
      });

      return {
        patients,
        appointments,
        billing,
        walletTransactions,
        cash,
      };
    } catch (error) {
      console.error("Error fetching daily report data:", error);
      throw error;
    }
  },
};
