import { ExpertCommission, AppointmentBilling } from "@/types/models";
import {
  ClinicianCommissionConfig,
  GenericCommissionRecord,
  createCommissionGrouped,
  createCommissionFromItems,
  createRegistrationCommission as createRegistrationCommissionCore,
  getCommissionsByEntity,
  payCommission as payCommissionCore,
  updateCommissionStatus as updateCommissionStatusCore,
  reduceCommissionAmount as reduceCommissionAmountCore,
  getCommissionsByBillingId as getCommissionsByBillingIdCore,
} from "@/services/clinicianCommissionService";
import {
  earnedAmount,
  isClawback,
  summarizeCommissions,
} from "./core/commissionAggregatesCore";

const EXPERT_CONFIG: ClinicianCommissionConfig = {
  entityType: "expert",
  collectionName: "expertCommissions",
  entityCollection: "experts",
  idField: "expertId",
  nameField: "expertName",
  dateField: "date",
};

function toExpertCommission(r: GenericCommissionRecord): ExpertCommission {
  return {
    id: r.id,
    expertId: r.entityId,
    expertName: r.entityName,
    clinicId: r.clinicId,
    branchId: r.branchId,
    billingId: r.billingId,
    billingType: r.billingType as "appointment" | "pathology" | "other",
    invoiceNumber: r.invoiceNumber,
    date: r.serviceDate,
    patientId: r.patientId,
    patientName: r.patientName,
    serviceNames: r.serviceNames,
    totalInvoiceAmount: r.totalInvoiceAmount,
    commissionPercentage: r.commissionPercentage,
    commissionAmount: r.commissionAmount,
    status: r.status,
    paidDate: r.paidDate,
    paidAmount: r.paidAmount,
    paymentMethod: r.paymentMethod,
    paymentReference: r.paymentReference,
    paymentNotes: r.paymentNotes,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    createdBy: r.createdBy,
    paidBy: r.paidBy,
    clawbackOf: r.clawbackOf,
    clawbackReason: r.clawbackReason,
  };
}

class ExpertCommissionService {
  // Create commission records for multiple items across multiple experts in
  // an invoice — delegates to the shared core (see
  // clinicianCommissionService.ts); this is the same "auto-group-all-items"
  // algorithm as doctorCommissionService.createCommission.
  async createCommissionsFromBilling(
    billing: AppointmentBilling,
    defaultExpertCommissionPercent: number,
    createdBy: string,
  ): Promise<string[]> {
    return createCommissionGrouped(
      EXPERT_CONFIG,
      billing,
      defaultExpertCommissionPercent,
      createdBy,
    );
  }

  // Create commission records when invoice is created, computed only over a
  // caller-supplied pre-filtered subset of items (e.g. a referral bonus that
  // must exclude the referrer's own treating items).
  async createCommission(
    expertId: string,
    expertName: string,
    billing: AppointmentBilling,
    expertCommissionPercent: number,
    createdBy: string,
    // "referral" when this is a referral bonus rather than a treating
    // commission — see commissionDocId's doc comment.
    idKind?: string,
  ): Promise<string | null> {
    return createCommissionFromItems(
      EXPERT_CONFIG,
      expertId,
      expertName,
      billing,
      expertCommissionPercent,
      createdBy,
      idKind,
    );
  }

  // Get all commissions for an expert
  async getCommissionsByExpert(
    expertId: string,
    clinicId: string,
  ): Promise<ExpertCommission[]> {
    const records = await getCommissionsByEntity(EXPERT_CONFIG, expertId, clinicId);
    return records.map(toExpertCommission);
  }

  // Get commission statistics for an expert — mirrors
  // doctorCommissionService.getCommissionStats exactly (this was the one
  // piece missing for experts: getCommissionsByExpert already existed, but
  // nothing aggregated it into totals, so the expert profile's Commissions
  // tab had no "Total/Paid/Pending Commission" summary row at all).
  async getCommissionStats(
    expertId: string,
    clinicId: string,
  ): Promise<{
    totalCommission: number;
    paidCommission: number;
    pendingCommission: number;
    totalInvoices: number;
    paidInvoices: number;
    pendingInvoices: number;
  }> {
    try {
      const commissions = await this.getCommissionsByExpert(expertId, clinicId);

      // Cancelled/reversed commissions must not count toward totals — they
      // were never actually earned/collected (updateCommissionStatus already
      // reverses the expert's own totalCommissionEarned/Balance fields for
      // these; this stats aggregate needs to agree with that, not include
      // reversed records as if they were still live).
      const liveCommissions = commissions.filter(
        (c) => c.status !== "cancelled",
      );

      const stats = liveCommissions.reduce(
        (acc, commission) => {
          // A clawback (negative, owed back on a reversed invoice) is a
          // receivable, not earnings or an invoice — see
          // commissionAggregatesCore. It shows up in pendingCommission.
          if (isClawback(commission)) return acc;

          acc.totalCommission += earnedAmount(commission);
          acc.paidCommission += commission.paidAmount || 0;
          acc.totalInvoices += 1;

          if (commission.status === "paid") {
            acc.paidInvoices += 1;
          } else if (commission.status === "pending") {
            acc.pendingInvoices += 1;
          }

          return acc;
        },
        {
          totalCommission: 0,
          paidCommission: 0,
          pendingCommission: 0,
          totalInvoices: 0,
          paidInvoices: 0,
          pendingInvoices: 0,
        },
      );

      // Net of anything owed back: this is what the clinic still owes.
      stats.pendingCommission = summarizeCommissions(commissions).outstanding;

      return stats;
    } catch (error) {
      console.error("Error getting expert commission stats:", error);

      return {
        totalCommission: 0,
        paidCommission: 0,
        pendingCommission: 0,
        totalInvoices: 0,
        paidInvoices: 0,
        pendingInvoices: 0,
      };
    }
  }

  // Pay commission to expert
  async payCommission(
    commissionId: string,
    paidAmount: number,
    paymentMethod: string,
    paymentReference?: string,
    paymentNotes?: string,
    paidBy?: string,
  ): Promise<void> {
    return payCommissionCore(
      EXPERT_CONFIG,
      commissionId,
      paidAmount,
      paymentMethod,
      paymentReference,
      paymentNotes,
      paidBy,
    );
  }

  // Get all commissions for a billing
  async getCommissionsByBillingId(
    billingId: string,
  ): Promise<ExpertCommission[]> {
    const records = await getCommissionsByBillingIdCore(EXPERT_CONFIG, billingId);
    return records.map(toExpertCommission);
  }

  // Update commission status (for cancelling commissions)
  async updateCommissionStatus(
    commissionId: string,
    status: "pending" | "paid" | "cancelled",
  ): Promise<void> {
    return updateCommissionStatusCore(EXPERT_CONFIG, commissionId, status);
  }

  /**
   * Reduce a still-pending commission by a proportional amount (e.g. a
   * partial package refund) rather than fully cancelling it. Never reduces
   * below what has already been paid on it; the reversed share that had
   * already been paid out is recorded as owed back (a clawback, see
   * commissionClawbackCore).
   */
  async reduceCommissionAmount(
    commissionId: string,
    reduceByAmount: number,
  ): Promise<void> {
    return reduceCommissionAmountCore(EXPERT_CONFIG, commissionId, reduceByAmount);
  }

  /**
   * Create a commission record for a referring expert during registration
   * This is used when no full billing record (invoice) exists yet
   */
  async createRegistrationCommission(
    expertId: string,
    expertName: string,
    clinicId: string,
    patientId: string,
    patientName: string,
    appointmentTypeName: string,
    totalAmount: number,
    commissionAmount: number,
    commissionPercentage: number,
    createdBy: string,
  ): Promise<string | null> {
    return createRegistrationCommissionCore(
      EXPERT_CONFIG,
      expertId,
      expertName,
      clinicId,
      patientId,
      patientName,
      appointmentTypeName,
      totalAmount,
      commissionAmount,
      commissionPercentage,
      createdBy,
    );
  }
}

export const expertCommissionService = new ExpertCommissionService();
