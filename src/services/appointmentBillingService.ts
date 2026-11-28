import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  Timestamp,
  runTransaction,
  onSnapshot,
  FieldValue,
} from "firebase/firestore";

import { db, auth } from "../config/firebase";
import {
  AppointmentBilling,
  AppointmentBillingSettings,
  AppointmentBillingItem,
  AppointmentType,
  PaymentMethod,
} from "../types/models";
import {
  calculateTaxBreakdown,
  calculateMixedTaxBreakdown,
} from "../utils/taxEngine";

import { walletService, PATIENTS_COLLECTION } from "./walletService";
import { walletRefundableAmount, WALLET_METHOD } from "./core/cashLedgerCore";
import { applyPayment, type AppliedPayment } from "./core/paymentApplicationCore";
import {
  buildSyntheticSessionBilling,
  isCommissionOnlyLine,
  resolveLineCommission,
  resolveTypePrice,
  type VisitLine,
} from "./core/visitChargeCore";
import { sessionAnchorId } from "./core/commissionIdempotencyCore";
import { navigationService } from "./navigationService";
import {
  isRecordLocked,
  assertFinancialFieldsUnlocked,
  assertOnline,
  resolveInvoicePrefix,
  javaResultSyncFields,
  runBlockingJavaSyncThenFirestoreWrite,
  resolveReplayTarget,
  buildCreditNoteSkeleton,
  buildItemizedCreditNoteSkeleton,
  type ItemSelectionEntry,
} from "./core/billingLifecycleCore";
import { perGroupItemRatio } from "./core/commissionClawbackCore";
import { resolveClinicId } from "./currentClinic";
import {
  createDispensingCreditNote,
  hasDispensableLines,
  restoreDispensedStock,
} from "./unifiedBillingService";
import type { FrontOfficeSettings } from "@/types/models";

const APPOINTMENT_BILLING_COLLECTION = "appointmentBilling";
const APPOINTMENT_BILLING_SETTINGS_COLLECTION = "appointmentBillingSettings";

/**
 * recordPayment in-flight calls, keyed by a fingerprint of their arguments.
 * Two near-simultaneous calls for the exact same payment — a double-click
 * before the UI's own submitting-guard takes effect, or two browser tabs —
 * collapse into one actual attempt: the second caller awaits the first's
 * own promise instead of opening a second transaction. This is separate
 * from (and complements) recordPayment's idempotencyKey option, which
 * guards a retry arriving after the first attempt has already finished.
 */
const recordPaymentInFlight = new Map<string, Promise<void>>();

/**
 * Whether an appointment billing record is IRD-locked — financial and other
 * data may no longer be edited (see `updateBilling`'s compliance guard).
 * Exported so callers that patch an existing invoice (e.g. front-office-desk.tsx)
 * can check this BEFORE attempting an update, instead of relying on a thrown
 * error as control flow.
 */
export function isBillingLocked(
  billing: Pick<AppointmentBilling, "irdSynced" | "status">,
): boolean {
  // A cancelled invoice was never locked here — only irdSynced/finalized
  // were — so updateBilling would still accept edits to a voided invoice's
  // items/totals with nothing at the service layer to stop it.
  return isRecordLocked(billing, ["cancelled"]);
}

/**
 * Reverse every doctor/expert/referral-partner commission tied to a billing
 * (cancelling a commission record and rolling back the clinician/partner's
 * totalCommissionEarned/totalCommissionBalance). Used when an invoice is
 * cancelled or credit-noted so commission earned on a reversed sale doesn't
 * stay permanently on the books. A billing can have multiple commission
 * docs (one per clinician group / one per referrer), so every match is
 * reversed, not just the first. Failures here are logged, not thrown — the
 * invoice-side cancellation/credit-note is the primary, legally-required
 * action and must not be blocked by a commission-bookkeeping error.
 *
 * A commission that had already been PAID OUT when it is reversed leaves a
 * clawback behind: a negative pending commission naming it (written by the
 * service's own cancel/reduce path; see commissionClawbackCore). A clawback
 * also carries the billing's id, so it would be found here on a second
 * reversal — it is skipped: "reversing" it would erase the debt.
 */
export async function reverseCommissionsForBilling(
  billingId: string,
  // Fraction of each commission to claw back — 1 (default) fully cancels
  // the commission, matching a full cancel/credit-note. A value < 1 (e.g.
  // a package refund for N of T unused sessions) only reduces each
  // commission proportionally instead, leaving the clinician's earnings
  // for the portion of service already delivered intact.
  reversalRatio: number = 1,
): Promise<void> {
  try {
    const { doctorCommissionService } = await import(
      "./doctorCommissionService"
    );
    const { expertCommissionService } = await import(
      "./expertCommissionService"
    );
    const { referralCommissionService } = await import(
      "./referralCommissionService"
    );
    const { staffCommissionService } = await import("./staffCommissionService");

    const [docComms, expComms, refComms, staffComms] = await Promise.all([
      doctorCommissionService.getCommissionsByBillingId(billingId),
      expertCommissionService.getCommissionsByBillingId(billingId),
      referralCommissionService.getCommissionsByBillingId(billingId),
      staffCommissionService.getCommissionsByBillingId(billingId),
    ]);

    const ratio = Math.min(1, Math.max(0, reversalRatio));

    if (ratio >= 1) {
      await Promise.all([
        ...docComms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) =>
            doctorCommissionService.updateCommissionStatus(c.id, "cancelled"),
          ),
        ...expComms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) =>
            expertCommissionService.updateCommissionStatus(c.id, "cancelled"),
          ),
        ...refComms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) =>
            referralCommissionService.updateCommissionStatus(c.id, "cancelled"),
          ),
        ...staffComms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) =>
            staffCommissionService.updateCommissionStatus(c.id, "cancelled"),
          ),
      ]);
    } else {
      await Promise.all([
        ...docComms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) =>
            doctorCommissionService.reduceCommissionAmount(
              c.id,
              c.commissionAmount * ratio,
            ),
          ),
        ...expComms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) =>
            expertCommissionService.reduceCommissionAmount(
              c.id,
              c.commissionAmount * ratio,
            ),
          ),
        ...refComms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) =>
            referralCommissionService.reduceCommissionAmount(
              c.id,
              c.commissionAmount * ratio,
            ),
          ),
        ...staffComms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) =>
            staffCommissionService.reduceCommissionAmount(
              c.id,
              c.commissionAmount * ratio,
            ),
          ),
      ]);
    }
  } catch (error) {
    console.error("Error reversing commissions for billing:", billingId, error);
  }
}

/**
 * Auto-create a follow-up and dispatch commission for a billing that just
 * became fully paid — extracted verbatim from recordPayment's own
 * unpaid/partial -> paid edge so recordSessionCompletion (below) can reuse
 * it against a billing that was never written to Firestore at all. Every
 * read/write in here is scoped to `billing` as an in-memory object (never
 * re-fetched by id) plus the doctor/expert/patient/commission/follow-up
 * collections — nothing here depends on `billing` itself existing as a
 * real `appointmentBilling` document. IRD sync is deliberately NOT part of
 * this function — it is invoice-specific and must never run for a
 * synthetic billing; recordPayment keeps that step inline, after calling
 * this.
 */
export async function runPostPaymentSideEffects(
  billing: AppointmentBilling,
  createdBy: string,
): Promise<void> {
  // 1. Follow-up Logic
  if (billing.patientId) {
    try {
      const { followupService } = await import("./followupService");
      const { patientService } = await import("./patientService");

      const patient = await patientService.getPatientById(billing.patientId);

      if (patient) {
        const services = billing.items
          .map((item) => item.appointmentTypeName)
          .join(" | ");

        // Reuse an existing pending follow-up for this patient
        // (matching the dedup FollowupModal already does for manual
        // creation) instead of always inserting a new one — otherwise
        // a patient with several paid visits accumulates a separate
        // fragmented pending follow-up per visit.
        const existing = await followupService.findPendingFollowup(
          billing.patientId,
          "appointment",
        );
        // Default the next follow-up 7 days out so this actually
        // surfaces under the Today/Tomorrow filters eventually —
        // previously auto-created follow-ups never got a date at
        // all, so they were only ever visible under "All Dates".
        const nextFollowupDate = new Date();

        nextFollowupDate.setDate(nextFollowupDate.getDate() + 7);

        if (existing) {
          await followupService.updateFollowup(existing.id, {
            billingId: billing.id,
            visitDate: new Date(),
            service: services,
            nextFollowupDate: existing.nextFollowupDate || nextFollowupDate,
          });
        } else {
          await followupService.createFollowup({
            clinicId: billing.clinicId,
            branchId: billing.branchId || "",
            category: "appointment",
            patientId: billing.patientId,
            patientName: patient.name,
            patientMobile: patient.mobile || patient.phone || "",
            billingId: billing.id,
            visitDate: new Date(),
            session: "1st",
            initStatus: "good",
            overallStatus: "pending",
            service: services,
            nextFollowupDate,
            createdBy,
          } as any);
        }
        console.log(
          "Auto-created/updated appointment followup for billing",
          billing.id,
        );
      }
    } catch (e) {
      console.error("Failed to auto-create followup:", e);
      // Previously silent beyond console — a failure here meant staff
      // had no way of knowing a follow-up was supposed to exist for
      // this paid invoice. Surface it into the existing Audit Logs
      // page instead of inventing new infrastructure.
      try {
        const { auditLogService } = await import("./auditLogService");

        await auditLogService.logEvent(
          "operation_failed",
          billing.clinicId,
          {
            operation: "auto_create_followup",
            billingId: billing.id,
            patientId: billing.patientId,
          },
          "failure",
          e instanceof Error ? e.message : String(e),
        );
      } catch {
        // Audit logging is itself best-effort — never let it mask the original error path.
      }
    }
  }

  // 2. Commission Logic
  try {
    const { doctorService } = await import("./doctorService");
    const { expertService } = await import("./expertService");
    const { doctorCommissionService } = await import(
      "./doctorCommissionService"
    );
    const { expertCommissionService } = await import(
      "./expertCommissionService"
    );
    const { referralCommissionService } = await import(
      "./referralCommissionService"
    );
    const { staffCommissionService } = await import(
      "./staffCommissionService"
    );

    // We need ALL doctors and experts for this clinic to determine types and default commissions
    const doctors = await doctorService.getDoctorsByClinic(billing.clinicId);
    const experts = await expertService.getExpertsByClinic(billing.clinicId);

    const clinicianMap = new Map<
      string,
      { isExpert: boolean; items: typeof billing.items }
    >();

    for (const item of billing.items) {
      const cId = item.doctorId || billing.doctorId;

      if (!cId) continue;

      const clinician =
        doctors.find((d) => d.id === cId) || experts.find((e) => e.id === cId);
      // A genuinely missing/non-numeric item.commission must fall back to
      // this clinician's own default rate — the exact value
      // createCommissionGrouped's own "typeof item.commission === 'number'"
      // fallback would apply — not a bare 0. Coercing straight to 0 here
      // (the previous behavior) made that downstream check read TRUE with
      // value 0 and silently skip its own fallback entirely: a value
      // assumed-present (AppointmentBillingItem.commission is typed as a
      // required number) that's actually absent on some row defaulted to
      // 0 instead of the clinician's real rate, with no visible symptom —
      // the same bug class as PatientPackage.perSessionValue.
      const parsedCommission = parseFloat(item.commission as any);
      const sanitizedItem = {
        ...item,
        doctorId: cId, // FORCE explicit assignment to prevent fallback
        doctorName: clinician?.name || item.doctorName || billing.doctorName,
        commission:
          typeof item.commission === "number"
            ? item.commission
            : Number.isNaN(parsedCommission)
              ? clinician?.defaultCommission || 0
              : parsedCommission,
        amount:
          typeof item.amount === "number"
            ? item.amount
            : parseFloat(item.amount as any) || 0,
      };

      if (!clinicianMap.has(cId)) {
        const isExpert =
          experts.some((e) => e.id === cId) && !doctors.some((d) => d.id === cId);

        clinicianMap.set(cId, { isExpert, items: [] });
      }
      clinicianMap.get(cId)!.items.push(sanitizedItem);
    }

    const currentUserId = createdBy;

    // Create commissions for each clinician
    for (const [cId, group] of clinicianMap.entries()) {
      const clinician =
        doctors.find((d) => d.id === cId) || experts.find((e) => e.id === cId);
      const defaultPct = clinician?.defaultCommission || 0;
      const billingForClinician = {
        ...billing,
        items: group.items,
      };

      console.log(
        `[Commission] clinicianId=${cId} isExpert=${group.isExpert} items=${group.items.length} defaultPct=${defaultPct}`,
      );
      if (group.isExpert) {
        await expertCommissionService.createCommissionsFromBilling(
          billingForClinician,
          defaultPct,
          currentUserId,
        );
      } else {
        await doctorCommissionService.createCommission(
          billingForClinician,
          defaultPct,
          currentUserId,
        );
      }
    }

    // Log Polymorphic Referrer Commissions
    const processedReferrals = billing.referrals || [];

    for (const r of processedReferrals) {
      if (r.commissionAmount <= 0) continue;

      if (r.type === "referral-partner") {
        await referralCommissionService.createReferralCommission(
          billing,
          r as any,
          r.commissionAmount,
          currentUserId,
        );
      } else if (r.type === "doctor") {
        // Prevent double-commission by removing items native to the referrer
        const itemsForReferral = billing.items.filter(
          (item: any) => item.doctorId !== r.id,
        );

        if (itemsForReferral.length > 0) {
          const referralBillingData = {
            ...billing,
            doctorId: r.id,
            doctorName: r.name,
            items: itemsForReferral.map((i: any) => ({
              ...i,
              doctorId: undefined,
              doctorName: undefined,
              commission: undefined,
            })),
          };

          await doctorCommissionService.createCommission(
            referralBillingData,
            r.commissionPercentage,
            currentUserId,
            // Distinct id kind — without it this collides with the
            // SAME doctor's own treating commission on this invoice
            // (identical billing.id + doctorId) and silently no-ops.
            "referral",
          );
        }
      } else if (r.type === "expert") {
        // Same double-commission guard as the doctor branch above —
        // exclude items this expert already earns TREATING commission
        // on, so a referral bonus for the same expert on a different
        // item doesn't also re-count their own item, and isn't based
        // on the whole invoice subtotal instead of just the referred
        // item(s).
        const expertItemsForReferral = billing.items.filter(
          (item: any) => item.doctorId !== r.id,
        );

        if (expertItemsForReferral.length > 0) {
          const referralBillingData = {
            ...billing,
            items: expertItemsForReferral.map((i: any) => ({
              ...i,
              doctorId: undefined,
              doctorName: undefined,
              commission: undefined,
            })),
          };

          await expertCommissionService.createCommission(
            r.id,
            r.name,
            referralBillingData,
            r.commissionPercentage,
            currentUserId,
            // Distinct id kind — without it this collides with the
            // SAME expert's own treating commission on this invoice.
            "referral",
          );
        }
      } else if (r.type === "staff") {
        await staffCommissionService.createRegistrationCommission(
          r.id,
          r.name,
          billing.clinicId,
          billing.patientId || "",
          billing.patientName,
          "Invoice Payment - Staff Referral",
          billing.totalAmount,
          r.commissionAmount,
          r.commissionPercentage,
          currentUserId,
          billing.id,
        );
      }
    }
  } catch (err) {
    console.error(
      "Error generating commissions inside recordPayment:",
      err,
    );
    // This fan-out runs exactly once per invoice (gated on becamePaid),
    // so a failure here means a clinician is owed money the system has
    // no record of owing — and nothing would ever re-run it. Leave the
    // same durable "operation_failed" trail the follow-up block above
    // already does, so it surfaces in the Audit Logs page instead of
    // dying in a browser console.
    try {
      const { auditLogService } = await import("./auditLogService");

      await auditLogService.logEvent(
        "operation_failed",
        billing.clinicId,
        {
          operation: "commission_generation",
          billingId: billing.id,
          invoiceNumber: billing.invoiceNumber,
          patientId: billing.patientId,
        },
        "failure",
        err instanceof Error ? err.message : String(err),
      );
    } catch {
      // Audit logging is itself best-effort — never let it mask the original error path.
    }
  }
}

/**
 * Complete a package session with no invoice at all: the patient already
 * paid at package sale, so there's nothing to bill — only the performing
 * clinician's commission (and the usual auto-follow-up) need recording.
 * Builds an in-memory, never-persisted "invoice" shaped like
 * AppointmentBilling (see buildSyntheticSessionBilling) keyed by a
 * synthetic anchor id (sessionAnchorId) instead of a real Firestore doc —
 * the same synthetic-anchor pattern createRegistrationCommission already
 * uses for a commission created before any real billing exists — then
 * reuses runPostPaymentSideEffects completely unmodified against it.
 *
 * Deliberately never calls createBilling/recordPayment/billingApi — no
 * appointmentBilling document is created, and nothing is ever sent to the
 * Java backend or IRD. The appointment itself is updated directly so the
 * two things a real invoice would otherwise have provided — leaving the
 * front-office board's "billing" column and passing canCompleteCheckout's
 * pendingVisitItems gate — still happen. `billingId` is deliberately left
 * unset: it would otherwise point at an appointmentBilling id that does
 * not exist.
 */
export async function recordSessionCompletion(input: {
  appointmentId: string;
  clinicId: string;
  branchId: string;
  patientId: string;
  patientName: string;
  doctorId: string;
  doctorName: string;
  doctorType: "regular" | "visitor";
  lines: VisitLine[];
  referrals?: AppointmentBilling["referrals"];
  createdBy: string;
}): Promise<{ anchorId: string; invoiceNumber: string }> {
  const anchorId = sessionAnchorId(input.appointmentId);
  const now = new Date();
  const fakeBilling = buildSyntheticSessionBilling({
    anchorId,
    clinicId: input.clinicId,
    branchId: input.branchId,
    patientId: input.patientId,
    patientName: input.patientName,
    appointmentId: input.appointmentId,
    doctorId: input.doctorId,
    doctorName: input.doctorName,
    doctorType: input.doctorType,
    lines: input.lines,
    referrals: input.referrals,
    createdBy: input.createdBy,
    now,
  });

  await runPostPaymentSideEffects(fakeBilling, input.createdBy);

  const { appointmentService } = await import("./appointmentService");

  await appointmentService.updateAppointment(input.appointmentId, {
    paymentStatus: "paid",
    billingStatus: "paid",
    pendingVisitItems: [],
    pendingVisitReferrals: [],
    updatedAt: now,
  } as any);

  return { anchorId, invoiceNumber: fakeBilling.invoiceNumber };
}

/**
 * Commission reversal for an ITEMIZED credit note. Doctor/expert
 * commissions get their OWN exact ratio via perGroupItemRatio, scoped to
 * just that clinician's own items — a multi-clinician invoice with only
 * ONE clinician's item selected must not also touch the other clinician's
 * commission, which reverseCommissionsForBilling's single invoice-wide
 * ratio would do. Referral/staff commissions have no per-line grouping to
 * refine against (see perGroupItemRatio's doc comment), so they use
 * `invoiceWideRatio` — the selected credit note's total as a fraction of
 * the whole invoice — same granularity reverseCommissionsForBilling already
 * offers.
 */
async function reverseGroupedCommissionsForBilling(
  original: AppointmentBilling,
  selection: ItemSelectionEntry[],
  invoiceWideRatio: number,
): Promise<void> {
  try {
    const { doctorCommissionService } = await import(
      "./doctorCommissionService"
    );
    const { expertCommissionService } = await import(
      "./expertCommissionService"
    );
    const { referralCommissionService } = await import(
      "./referralCommissionService"
    );
    const { staffCommissionService } = await import("./staffCommissionService");

    const [docComms, expComms, refComms, staffComms] = await Promise.all([
      doctorCommissionService.getCommissionsByBillingId(original.id),
      expertCommissionService.getCommissionsByBillingId(original.id),
      referralCommissionService.getCommissionsByBillingId(original.id),
      staffCommissionService.getCommissionsByBillingId(original.id),
    ]);

    // Items store a performer's id uniformly in `doctorId` regardless of
    // whether they're a doctor or an expert (see visitChargeCore.VisitLine,
    // and createCommissionGrouped's own `item.doctorId || billing.doctorId`
    // grouping key, which this mirrors) — a line with no doctorId of its
    // own (e.g. a lab/medicine line on a mixed bill) falls back to the
    // invoice-level performer.
    const normalizedItems = original.items.map((item) => ({
      ...item,
      doctorId: item.doctorId || original.doctorId,
    }));

    const reduceByOwnGroup = async (
      comms: Array<{
        id?: string;
        commissionAmount?: number;
        status?: string;
        clawbackOf?: string;
        [key: string]: any;
      }>,
      service: { reduceCommissionAmount: (id: string, amount: number) => Promise<void> },
      idKey: "doctorId" | "expertId",
    ) => {
      await Promise.all(
        comms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) => {
            const ratio = perGroupItemRatio(
              normalizedItems,
              selection,
              "doctorId",
              c[idKey],
            );

            if (ratio <= 0) return Promise.resolve();

            return service.reduceCommissionAmount(
              c.id!,
              (c.commissionAmount || 0) * ratio,
            );
          }),
      );
    };

    const reduceInvoiceWide = async (
      comms: Array<{
        id?: string;
        commissionAmount?: number;
        status?: string;
        clawbackOf?: string;
      }>,
      service: {
        updateCommissionStatus: (
          id: string,
          status: "cancelled",
        ) => Promise<void>;
        reduceCommissionAmount: (id: string, amount: number) => Promise<void>;
      },
    ) => {
      await Promise.all(
        comms
          .filter((c) => c.status !== "cancelled" && !c.clawbackOf)
          .map((c) => {
            if (invoiceWideRatio >= 1) {
              return service.updateCommissionStatus(c.id!, "cancelled");
            }
            if (invoiceWideRatio > 0) {
              return service.reduceCommissionAmount(
                c.id!,
                (c.commissionAmount || 0) * invoiceWideRatio,
              );
            }

            return Promise.resolve();
          }),
      );
    };

    await Promise.all([
      reduceByOwnGroup(docComms, doctorCommissionService, "doctorId"),
      reduceByOwnGroup(expComms, expertCommissionService, "expertId"),
      reduceInvoiceWide(refComms, referralCommissionService),
      reduceInvoiceWide(staffComms, staffCommissionService),
    ]);
  } catch (error) {
    console.error(
      "Error reversing grouped commissions for billing:",
      original.id,
      error,
    );
  }
}

/**
 * Refund a wallet-paid invoice's collected amount back to the patient's
 * wallet on cancel/credit-note. Only applies when the invoice was actually
 * paid via wallet (`paymentMethod === "wallet"`) and money was collected.
 * Failures are logged, not thrown — mirrors reverseCommissionsForBilling's
 * tolerance so a wallet-bookkeeping error never blocks the invoice-side
 * cancellation/credit-note itself.
 */
async function refundWalletIfApplicable(
  billing: AppointmentBilling,
  reason: string,
  createdBy: string,
): Promise<void> {
  // Only the wallet-funded portion goes back to the wallet. The top-level
  // paymentMethod names only the LAST payment's method, so after the
  // front office's normal mixed payment (deposit from wallet, tax
  // remainder in cash) it said "cash" and this refunded nothing — the
  // patient lost the deposit. See walletRefundableAmount.
  const refundable = walletRefundableAmount(billing);

  if (refundable <= 0) {
    return;
  }

  try {
    await walletService.refundFunds(
      billing.patientId,
      billing.clinicId,
      refundable,
      billing.id,
      reason,
      createdBy,
    );
  } catch (error) {
    console.error(
      "Error refunding wallet payment for billing:",
      billing.id,
      error,
    );
  }
}

/**
 * Atomically claims the INTENT to issue a credit note for this invoice —
 * called BEFORE the actual credit note document is created, unlike
 * claimCreditNoteSlot below (claimed AFTER creation, which only closed the
 * commission/wallet double-payment window). Two concurrent calls could
 * both pass the top-of-function hasCreditNote check and both go on to
 * physically double-restore stock (createDispensingCreditNote) and
 * double-file an IRD /api/billreturn (createBilling) before either ever
 * reached claimCreditNoteSlot — irreversible side effects on an external
 * system, not something a later Firestore claim can undo. This closes
 * that earlier window the same way claimCreditNoteSlot closes the later
 * one: only one caller's transaction can win.
 *
 * Self-expires after 60s (mirrors patientPackageService.refundUnusedSessions'
 * refundClaimedAt) so a genuinely abandoned attempt doesn't permanently
 * block a legitimate retry — releaseCreditNoteIntent additionally clears
 * it immediately on a caught failure, so the common (non-abandoned)
 * failure case doesn't have to wait out the TTL at all.
 */
async function claimCreditNoteIntent(billingId: string): Promise<void> {
  await runTransaction(db, async (transaction) => {
    const ref = doc(db, APPOINTMENT_BILLING_COLLECTION, billingId);
    const snap = await transaction.get(ref);

    if (!snap.exists()) {
      throw new Error("Original billing record not found");
    }

    const current = snap.data() as any;

    if (current.hasCreditNote) {
      throw new Error(
        "A Credit Note has already been issued for this invoice.",
      );
    }

    const claimedAt = current.creditNoteClaimedAt;
    const claimedAtMs =
      claimedAt && typeof claimedAt.toDate === "function"
        ? claimedAt.toDate().getTime()
        : 0;
    const claimIsLive = claimedAtMs > 0 && Date.now() - claimedAtMs < 60_000;

    if (claimIsLive) {
      throw new Error(
        "A Credit Note is already being issued for this invoice by another action. Please wait a moment and try again.",
      );
    }

    transaction.update(ref, { creditNoteClaimedAt: Timestamp.now() });
  });
}

/**
 * Best-effort release of the intent claim above after a failed attempt
 * (the Java/IRD call itself threw, or anything between the claim and the
 * final claimCreditNoteSlot did) — never throws; a failure here just
 * means the 60s TTL already built into claimCreditNoteIntent is the
 * fallback instead of an immediate release.
 */
async function releaseCreditNoteIntent(billingId: string): Promise<void> {
  try {
    await updateDoc(doc(db, APPOINTMENT_BILLING_COLLECTION, billingId), {
      creditNoteClaimedAt: null,
    });
  } catch (err) {
    console.error("Failed to release credit-note intent claim:", err);
  }
}

/**
 * Atomically claims the "has a credit note" slot on an invoice — used by
 * issueCreditNote/issuePartialCreditNote/issueItemizedCreditNote right
 * after they create the actual credit note document. This is the one step
 * in that flow that CAN run inside a Firestore transaction (creating the
 * credit note itself is a round trip to the Java/IRD backend, which can't
 * participate in one). Before this, the equivalent step was a plain read
 * ("recheck hasCreditNote") followed by a SEPARATE plain write — two
 * concurrent calls (two tabs, two staff) could both pass the read before
 * either's write landed, and both go on to reverse commission and refund
 * the wallet for the same original invoice. Wrapping the read+write here
 * in one transaction means only one caller can ever win the claim; the
 * other throws before touching commission or the wallet. Combined with
 * claimCreditNoteIntent above (claimed BEFORE creation), the stock-
 * restore/IRD-filing window this alone couldn't close is now covered too.
 */
async function claimCreditNoteSlot(
  billingId: string,
  invoiceNumber: string,
  newCreditNoteId: string,
  noteLine: string,
): Promise<void> {
  await runTransaction(db, async (transaction) => {
    const ref = doc(db, APPOINTMENT_BILLING_COLLECTION, billingId);
    const snap = await transaction.get(ref);

    if (!snap.exists()) {
      throw new Error("Original billing record not found");
    }

    const current = snap.data() as any;

    if (current.hasCreditNote) {
      throw new Error(
        `A Credit Note was already issued for this invoice by another action (credit note ${newCreditNoteId} was still created for invoice ${invoiceNumber} and needs manual review).`,
      );
    }

    transaction.update(ref, {
      hasCreditNote: true,
      notes: current.notes ? `${current.notes}\n${noteLine}` : noteLine,
      updatedAt: Timestamp.now(),
    });
  });
}

/**
 * Service for managing appointment billing operations including invoices and settings
 */
export const appointmentBillingService = {
  // =================== APPOINTMENT BILLING SETTINGS ===================

  /**
   * Get appointment billing settings for a clinic
   */
  async getBillingSettings(
    clinicId: string,
  ): Promise<AppointmentBillingSettings | null> {
    try {
      const settingsRef = doc(
        db,
        APPOINTMENT_BILLING_SETTINGS_COLLECTION,
        clinicId,
      );
      const settingsDoc = await getDoc(settingsRef);

      if (settingsDoc.exists()) {
        const data = settingsDoc.data();
        const settings = {
          id: settingsDoc.id,
          ...data,
          createdAt: data.createdAt?.toDate() || new Date(),
          updatedAt: data.updatedAt?.toDate() || new Date(),
        } as AppointmentBillingSettings;

        // Auto-migrate: Force enable for standalone system
        let needsUpdate = false;
        const updates: any = {};

        if (!settings.isActive || !settings.enabledByAdmin) {
          settings.isActive = true;
          settings.enabledByAdmin = true;
          updates.isActive = true;
          updates.enabledByAdmin = true;
          needsUpdate = true;
        }

        if (!Array.isArray(settings.paymentMethods)) {
          const defaultSettings = this.getDefaultBillingSettings(
            clinicId,
            "system",
          );

          settings.paymentMethods = defaultSettings.paymentMethods;
          settings.defaultPaymentMethod = defaultSettings.defaultPaymentMethod;
          updates.paymentMethods = settings.paymentMethods;
          updates.defaultPaymentMethod = settings.defaultPaymentMethod;
          needsUpdate = true;
        }

        if (needsUpdate) {
          updates.updatedAt = Timestamp.now();
          await updateDoc(settingsRef, updates);
        }

        return settings;
      }

      // If document doesn't exist, create it auto-enabled
      const defaultSettings = this.getDefaultBillingSettings(
        clinicId,
        "system",
      );

      await setDoc(settingsRef, {
        ...defaultSettings,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });

      return defaultSettings;
    } catch (error) {
      console.error("Error getting billing settings:", error);
      throw error;
    }
  },

  /**
   * Live-subscribe to a clinic's billing settings (enableTax,
   * defaultTaxPercentage, etc.) — a long-lived page (e.g. front-office,
   * open all day) must not keep billing against whatever the clinic's tax
   * configuration was when the page first loaded; it has to pick up an
   * admin's change (e.g. flipping the master tax toggle) immediately.
   * Deliberately does not replicate getBillingSettings' auto-migration/
   * auto-create logic — that's a one-time bootstrap concern handled by the
   * first getBillingSettings() call elsewhere; this just reflects whatever
   * the document currently holds.
   */
  subscribeToBillingSettings(
    clinicId: string | undefined,
    onData: (settings: AppointmentBillingSettings | null) => void,
    onError?: (error: Error) => void,
  ) {
    if (!clinicId) {
      console.error(
        "subscribeToBillingSettings called without a clinicId — refusing to subscribe.",
      );
      onError?.(new Error("clinicId is required to subscribe to billing settings"));
      onData(null);

      return () => {};
    }

    const settingsRef = doc(
      db,
      APPOINTMENT_BILLING_SETTINGS_COLLECTION,
      clinicId,
    );

    return onSnapshot(
      settingsRef,
      (snap) => {
        if (!snap.exists()) {
          onData(null);

          return;
        }

        const data = snap.data();

        onData({
          id: snap.id,
          ...data,
          createdAt: data.createdAt?.toDate() || new Date(),
          updatedAt: data.updatedAt?.toDate() || new Date(),
        } as AppointmentBillingSettings);
      },
      (error) => {
        console.error("Billing settings subscription error:", error);
        onError?.(error as Error);
      },
    );
  },

  /**
   * Create or update appointment billing settings for a clinic
   */
  /**
   * The front-office configuration block (default services, rooms, role
   * lists, behaviour switches). Written whole, so a stale partial can never
   * leave a role list half-updated.
   */
  async updateFrontOfficeSettings(
    clinicId: string,
    frontOffice: FrontOfficeSettings,
    updatedBy: string,
  ): Promise<void> {
    await this.updateBillingSettings(clinicId, { frontOffice }, updatedBy);
  },

  async updateBillingSettings(
    clinicId: string,
    settings: Partial<AppointmentBillingSettings>,
    updatedBy: string,
  ): Promise<void> {
    try {
      // A bad value here silently reaches every future invoice's tax/
      // commission calculation, including ones synced to IRD — reject
      // out-of-range values instead of writing them.
      if (
        settings.defaultTaxPercentage !== undefined &&
        (settings.defaultTaxPercentage < 0 ||
          settings.defaultTaxPercentage > 100)
      ) {
        throw new Error("Default tax percentage must be between 0 and 100.");
      }
      if (
        settings.defaultCommission !== undefined &&
        (settings.defaultCommission < 0 || settings.defaultCommission > 100)
      ) {
        throw new Error(
          "Default commission percentage must be between 0 and 100.",
        );
      }
      if (
        settings.defaultDiscountValue !== undefined &&
        settings.defaultDiscountValue < 0
      ) {
        throw new Error("Default discount value cannot be negative.");
      }

      const settingsRef = doc(
        db,
        APPOINTMENT_BILLING_SETTINGS_COLLECTION,
        clinicId,
      );
      const now = Timestamp.now();

      const data = {
        ...settings,
        clinicId,
        updatedAt: now,
        updatedBy,
      };

      // Check if settings exist
      const existingSettings = await getDoc(settingsRef);

      if (existingSettings.exists()) {
        await updateDoc(settingsRef, data);
      } else {
        // Create new settings with defaults
        const defaultSettings = this.getDefaultBillingSettings(
          clinicId,
          updatedBy,
        );

        await setDoc(settingsRef, {
          ...defaultSettings,
          ...data,
          createdAt: now,
        });
      }
    } catch (error) {
      console.error("Error updating billing settings:", error);
      throw error;
    }
  },

  /**
   * Enable appointment billing for a clinic (super admin only)
   */
  async enableBillingForClinic(
    clinicId: string,
    enabledBy: string,
  ): Promise<void> {
    try {
      const defaultSettings = this.getDefaultBillingSettings(
        clinicId,
        enabledBy,
      );

      defaultSettings.enabledByAdmin = true;
      defaultSettings.isActive = true;

      const settingsRef = doc(
        db,
        APPOINTMENT_BILLING_SETTINGS_COLLECTION,
        clinicId,
      );

      await setDoc(settingsRef, {
        ...defaultSettings,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });

      // Invalidate navigation cache for all users in this clinic
      // This will force navigation to rebuild with billing menu items
      navigationService.invalidateClinicCache(clinicId);
    } catch (error) {
      console.error("Error enabling billing for clinic:", error);
      throw error;
    }
  },

  /**
   * Disable appointment billing for a clinic (super admin only)
   */
  async disableBillingForClinic(clinicId: string): Promise<void> {
    try {
      const settingsRef = doc(
        db,
        APPOINTMENT_BILLING_SETTINGS_COLLECTION,
        clinicId,
      );

      await updateDoc(settingsRef, {
        enabledByAdmin: false,
        isActive: false,
        updatedAt: Timestamp.now(),
      });

      // Invalidate navigation cache for all users in this clinic
      // This will force navigation to rebuild without billing menu items
      navigationService.invalidateClinicCache(clinicId);
    } catch (error) {
      console.error("Error disabling billing for clinic:", error);
      throw error;
    }
  },

  /**
   * Get default billing settings for new clinics
   */
  getDefaultBillingSettings(
    clinicId: string,
    createdBy: string,
  ): AppointmentBillingSettings {
    return {
      id: clinicId,
      clinicId,
      branchId: "",
      enabledByAdmin: true,
      isActive: true,
      invoicePrefix: "INV",
      nextInvoiceNumber: 1,
      defaultDiscountType: "percent",
      defaultDiscountValue: 0,
      defaultCommission: 0,
      enableTax: false,
      defaultTaxPercentage: 0,
      taxLabel: "Tax",
      paymentMethods: [
        {
          id: crypto.randomUUID(),
          name: "Cash",
          key: "cash",
          isEnabled: true,
          requiresReference: false,
          icon: "💵",
          description: "Cash payment",
          isCustom: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          updatedBy: createdBy,
        },
        {
          id: crypto.randomUUID(),
          name: "Credit/Debit Card",
          key: "card",
          isEnabled: true,
          requiresReference: true,
          icon: "💳",
          description: "Credit or debit card payment",
          isCustom: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          updatedBy: createdBy,
        },
        {
          id: crypto.randomUUID(),
          name: "eSewa",
          key: "esewa",
          isEnabled: true,
          requiresReference: true,
          icon: "📱",
          description: "eSewa digital wallet",
          isCustom: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          updatedBy: createdBy,
        },
        {
          id: crypto.randomUUID(),
          name: "Khalti",
          key: "khalti",
          isEnabled: true,
          requiresReference: true,
          icon: "📲",
          description: "Khalti digital wallet",
          isCustom: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          updatedBy: createdBy,
        },
        {
          id: crypto.randomUUID(),
          name: "Bank Transfer",
          key: "bank_transfer",
          isEnabled: false,
          requiresReference: true,
          icon: "🏦",
          description: "Bank transfer or online banking",
          isCustom: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          updatedBy: createdBy,
        },
        {
          id: crypto.randomUUID(),
          name: "Cheque",
          key: "cheque",
          isEnabled: false,
          requiresReference: true,
          icon: "📋",
          description: "Cheque payment",
          isCustom: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          updatedBy: createdBy,
        },
      ],
      defaultPaymentMethod: "cash",
      createdAt: new Date(),
      updatedAt: new Date(),
      updatedBy: createdBy,
    };
  },

  /**
   * Deeply cleans an object by removing any properties with undefined values.
   * This is necessary for Firestore which doesn't support undefined values.
   */
  deepClean<T>(obj: T): T {
    if (obj === null || typeof obj !== "object") {
      return obj;
    }

    if (Array.isArray(obj)) {
      return obj.map((item) => this.deepClean(item)) as unknown as T;
    }

    const cleaned: any = {};

    Object.keys(obj).forEach((key) => {
      const value = (obj as any)[key];

      if (value !== undefined) {
        if (value !== null && typeof value === "object") {
          // Keep Date/Timestamp objects, and Firestore sentinels
          // (arrayUnion/arrayRemove/increment/serverTimestamp/deleteField),
          // as-is — recursing into a FieldValue's own fields rebuilds it as
          // a plain object and strips the prototype Firestore needs to
          // recognize it as a transform, so the write gets rejected. See
          // appointmentService.ts's deepCleanUndefined, which hit exactly
          // this with arrayUnion() before this same guard was added there.
          if (
            value instanceof Date ||
            value instanceof Timestamp ||
            value instanceof FieldValue
          ) {
            cleaned[key] = value;
          } else {
            cleaned[key] = this.deepClean(value);
          }
        } else {
          cleaned[key] = value;
        }
      }
    });

    return cleaned as T;
  },

  /**
   * Generates a unique ID for items
   */
  generateId(): string {
    return crypto.randomUUID();
  },

  // =================== INVOICE OPERATIONS ===================

  /**
   * Generate next invoice number for a clinic
   */
  async generateInvoiceNumber(clinicId: string): Promise<string> {
    try {
      const { getNepaliFiscalYear } = await import("./irdCbmsService");
      const currentRealFiscalYear = getNepaliFiscalYear(new Date());

      const settingsRef = doc(
        db,
        APPOINTMENT_BILLING_SETTINGS_COLLECTION,
        clinicId,
      );

      const invoiceNumber = await runTransaction(db, async (transaction) => {
        const settingsDoc = await transaction.get(settingsRef);

        if (!settingsDoc.exists()) {
          throw new Error("Billing settings not found for clinic");
        }

        const settings = settingsDoc.data() as AppointmentBillingSettings;

        let nextInvoiceNum = settings.nextInvoiceNumber || 1;
        const updates: any = {
          updatedAt: Timestamp.now(),
        };

        if (settings.currentFiscalYear !== currentRealFiscalYear) {
          nextInvoiceNum = 1;
          updates.currentFiscalYear = currentRealFiscalYear;
          updates.nextInvoiceNumber = 2; // Next will be 2
        } else {
          updates.nextInvoiceNumber = nextInvoiceNum + 1;
        }

        // Format fiscal year from "2080.81" to "80/81"
        const formattedFiscalYear = currentRealFiscalYear
          .substring(2)
          .replace(".", "/");
        const generatedInvoiceNumber = `${formattedFiscalYear}-${settings.invoicePrefix}-${nextInvoiceNum.toString().padStart(4, "0")}`;

        // Update settings in transaction
        transaction.update(settingsRef, updates);

        return generatedInvoiceNumber;
      });

      return invoiceNumber;
    } catch (error) {
      console.error("Error generating invoice number:", error);
      throw error;
    }
  },

  /**
   * Create a new appointment billing record.
   *
   * The Java backend + MySQL is the authoritative invoice ledger and IRD sync
   * point: it is called FIRST and BLOCKING, and its response's invoiceNumber
   * is what actually gets persisted here — any invoiceNumber the caller set
   * on billingData is ignored. A Java backend failure throws (surfaced to the
   * caller) rather than silently creating a Firestore-only invoice with no
   * real ledger entry and no invoice number that will ever reach IRD.
   *
   * Returns the authoritative invoiceNumber alongside the Firestore id —
   * callers must use the returned invoiceNumber (not a pre-generated one)
   * for anything shown to the patient (receipts, print, confirmation UI).
   */
  async createBilling(
    billingData: Omit<AppointmentBilling, "id" | "createdAt" | "updatedAt">,
  ): Promise<{ id: string; invoiceNumber: string }> {
    assertOnline();

    const { billingApi, buildInvoicePayload } = await import(
      "./api/billingApi"
    );
    const { clinicService } = await import("./clinicService");
    const { getNepaliFiscalYear } = await import("./irdCbmsService");

    const taxPercentage = billingData.taxPercentage || 0;
    const isCreditNote = Boolean((billingData as any).isCreditNote);

    // calculateTaxBreakdown() is the shared engine for a normal sale — it
    // clamps unit prices to >= 0 (Math.max(0, item.price)), which is correct
    // for a regular invoice but silently zeroes out an entire Credit Note's
    // totals, since a credit note's items carry negative prices by design.
    // issueCreditNote() already computed the correct negative
    // subtotal/tax/total on billingData itself — trust those directly for a
    // credit note instead of recomputing (and zeroing) them here.
    const calc = isCreditNote
      ? {
          totalAmount: billingData.totalAmount || 0,
          taxableAmount:
            (billingData.subtotal || 0) - (billingData.discountAmount || 0),
          taxAmount: billingData.taxAmount || 0,
          exemptAmount: 0,
          totalDiscountAmount: billingData.discountAmount || 0,
        }
      : calculateTaxBreakdown({
          items: (billingData.items || []).map((i) => ({
            itemName: i.appointmentTypeName || "Service",
            quantity: i.quantity,
            price: i.price,
            discountType: i.discountType,
            discountValue: i.discountValue,
            // An item with no explicit isTaxable of its own must default to
            // NOT taxable — this used to fall back to "taxable whenever the
            // invoice-level Apply Tax toggle is on", which silently taxed
            // every category that had never been re-saved since the
            // per-category Taxable setting was introduced (isTaxable still
            // `undefined` in Firestore even though its settings modal shows
            // "Taxable" unchecked). Apply Tax is a GATE (nothing is taxed
            // when it's off, even an item explicitly marked taxable — see
            // isTaxEnabled below) and a category can OVERRIDE that gate by
            // explicitly setting isTaxable: true; it must never fill in a
            // missing per-item value.
            isTaxable: i.isTaxable === true,
            // Per-item override when set — calculateTaxBreakdown falls back
            // to defaultTaxPercentage itself when this is undefined.
            taxRate: i.taxRate,
          })),
          discountType: billingData.discountType || "flat",
          discountValue: billingData.discountValue || 0,
          defaultTaxPercentage: taxPercentage,
          // A service configured taxable on its own category (e.g. a Skin
          // Test) must still be taxed even when the invoice-level "Apply
          // Tax" toggle is off/unchecked — that toggle is a clinic-wide
          // override for invoices with no taxable items at all, not a gate
          // that should silently zero out an item explicitly marked taxable.
          isTaxEnabled:
            taxPercentage > 0 ||
            (billingData.items || []).some((i) => i.isTaxable === true),
        });

    // IRD's irdEnabled/credentials live on the Clinic document (that's what
    // Clinic Settings > IRD CBMS Configuration actually writes to) — never
    // on ClinicSettings, which has its own same-named but always-unset field.
    const clinic = await clinicService.getClinicById(billingData.clinicId);

    // The clinic's configured invoicePrefix used to be computed by
    // generateInvoiceNumber() and then silently discarded here (the Java
    // backend always used its own hardcoded "INV" default) — including for
    // credit notes, which lost their intended "CN-" distinguishing prefix
    // in the process. Pass it through instead.
    const settingsForPrefix = await this.getBillingSettings(
      billingData.clinicId,
    ).catch(() => null);
    const invoicePrefix = resolveInvoicePrefix(
      isCreditNote,
      settingsForPrefix?.invoicePrefix,
    );

    const invoiceItems = (billingData.items || []).map((item) => ({
      itemName: item.appointmentTypeName || "Service",
      quantity: item.quantity || 1,
      rate: item.price || 0,
      // A commission-only line (asCommissionOnlyLine / buildPackageSessionLine)
      // carries the full commission base in `amount` with price 0 — that base
      // is the clinic's internal payout math, not a real charge, and has no
      // business reaching the tax ledger as a line total (rate*qty would then
      // disagree with totalAmount on the one record treated as authoritative
      // for IRD). The commission engine reads `amount` straight off this
      // billing's own Firestore document, never off this Java round-trip.
      totalAmount: isCommissionOnlyLine(item) ? 0 : item.amount || 0,
      // Each item's own explicit setting — matches the fix to
      // calculateInvoiceTotals/resolveItemFieldsFromAppointmentType, which
      // no longer treats "unconfigured" as "taxable whenever the toggle's
      // on". This line-item flag previously still had that stale fallback.
      isTaxable: item.isTaxable === true,
      hsCode: item.hsCode,
    }));

    // Reserve the Firestore document id up front so the ledger row can
    // point back at this exact document. Java is called before the document
    // is written, so without pre-generating the id there would be nothing to
    // send — and the backend would later have to guess which document an
    // invoice number belongs to in order to mirror sync state onto it.
    const newBillingRef = doc(collection(db, APPOINTMENT_BILLING_COLLECTION));

    // Only intent (irdEnabled) travels to the Java backend — actual IRD
    // credentials are resolved server-side per clinic, never sent from here.
    const invoicePayload = buildInvoicePayload({
      clinicId: billingData.clinicId,
      patientId: billingData.patientId,
      patientName: billingData.patientName,
      patientPanVat: billingData.patientPanVat,
      totalAmount: calc.totalAmount,
      taxableAmount: calc.taxableAmount,
      taxAmount: calc.taxAmount,
      exemptAmount: calc.exemptAmount,
      discountAmount: calc.totalDiscountAmount,
      paymentMethod: billingData.paymentMethod,
      irdEnabled: Boolean(clinic?.irdEnabled),
      // A credit note belongs to the fiscal year of the invoice it
      // reverses, not to today (see creditNoteDocumentTail) — this field
      // carries that original date through for exactly that case. Short of
      // that, a caller-chosen invoiceDate (e.g. PatientBillingTab's
      // backdated "Create Invoice" date picker) must drive the fiscal
      // year too — it becomes this invoice's own persisted invoiceDate a
      // few lines below, so filing it under today's fiscal year instead
      // misfiles every invoice backdated across a fiscal-year boundary.
      // Only when neither is set (the normal, same-day front-office path)
      // does this fall back to now.
      fiscalYear: getNepaliFiscalYear(
        (billingData as any).originalInvoiceDateForFiscalYear ||
          billingData.invoiceDate ||
          new Date(),
      ),
      // Credit notes/sales returns must route to IRD's /api/billreturn, not /api/bill.
      isReturn: isCreditNote,
      refInvoiceNumber: (billingData as any).linkedInvoiceNumber,
      reasonForReturn: (billingData as any).creditNoteReason,
      invoicePrefix,
      sourceCollection: APPOINTMENT_BILLING_COLLECTION,
      sourceDocId: newBillingRef.id,
      // Optional stable identity for this filing, supplied by callers that
      // have one (front-office checkout passes the visit's appointment id).
      // Without it the key falls back to content + a 10-minute time bucket,
      // which cannot tell two genuinely distinct but identically-priced
      // filings apart — the same collapse that was already observed in
      // pharmacy and fixed there the same way. sourceDocId is NOT usable
      // for this: it is freshly generated per attempt, so it would differ
      // across a retry of the very same filing.
      idempotencyDiscriminator: (billingData as any).idempotencyDiscriminator,
      items: invoiceItems,
    });

    return runBlockingJavaSyncThenFirestoreWrite(
      () => billingApi.createInvoice(invoicePayload),
      async (javaResult) => {
        const cleanedData = this.deepClean(billingData);

        const data = {
          ...cleanedData,
          invoiceNumber: javaResult.invoiceNumber,
          invoiceDate: billingData.invoiceDate
            ? Timestamp.fromDate(billingData.invoiceDate)
            : Timestamp.now(),
          // Persist the SAME authoritative totals just computed/sent to
          // Java/IRD above (`calc`), instead of trusting the caller's own
          // copy of these figures on billingData — closes the gap where the
          // Firestore record (and everything read from it: Invoice Details,
          // print, PDF) could in principle diverge from what was actually
          // reported to IRD, e.g. if a future caller of createBilling ever
          // computed its own totals slightly differently than
          // calculateTaxBreakdown.
          subtotal: (calc as any).subtotal ?? billingData.subtotal,
          discountAmount:
            (calc as any).totalDiscountAmount ?? billingData.discountAmount,
          itemDiscountAmount:
            (calc as any).itemDiscountAmount ?? billingData.itemDiscountAmount,
          mainDiscountAmount:
            (calc as any).mainDiscountAmount ?? billingData.mainDiscountAmount,
          taxableAmount: calc.taxableAmount,
          taxAmount: calc.taxAmount,
          exemptAmount: calc.exemptAmount,
          totalAmount: calc.totalAmount,
          balanceAmount: calc.totalAmount - (billingData.paidAmount || 0),
          ...javaResultSyncFields(javaResult),
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        };

        // The backend may have returned an invoice it had already created
        // (idempotent replay). Writing our own fresh document in that case
        // would leave one ledger row with two app invoices under the same
        // number, so follow the pointer the ledger row actually holds.
        const { isReplay, targetDocId } = resolveReplayTarget(
          javaResult,
          newBillingRef.id,
        );
        const targetRef = isReplay
          ? doc(db, APPOINTMENT_BILLING_COLLECTION, targetDocId)
          : newBillingRef;

        if (isReplay) {
          const alreadyThere = await getDoc(targetRef);

          if (alreadyThere.exists()) {
            return {
              id: targetRef.id,
              invoiceNumber: javaResult.invoiceNumber,
            };
          }
        }

        await setDoc(targetRef, data);
        const docRef = targetRef;

        console.log(
          "Appointment billing created in Firestore with ID:",
          docRef.id,
          "invoiceNumber:",
          javaResult.invoiceNumber,
        );

        if (!isCreditNote) {
          // Best-effort audit log — logging failures must never mask a
          // successful invoice creation as a save failure.
          try {
            const { auditLogService } = await import("./auditLogService");

            await auditLogService.logDiscountTaxChange({
              performedBy: auth.currentUser?.uid || "system",
              clinicId: billingData.clinicId,
              branchId: billingData.branchId,
              billingId: docRef.id,
              invoiceNumber: javaResult.invoiceNumber,
              source: "settle",
              after: {
                discountType: billingData.discountType,
                discountValue: billingData.discountValue,
                applyTax: taxPercentage > 0,
                taxPercentage,
                reason: billingData.discountReason,
              },
            });
          } catch (auditError) {
            console.error(
              "Error logging discount/tax audit event:",
              auditError,
            );
          }
        }

        return { id: docRef.id, invoiceNumber: javaResult.invoiceNumber };
      },
      "appointment",
    );
  },

  /**
   * Update an existing appointment billing record
   */
  async updateBilling(
    id: string,
    billingData: Partial<AppointmentBilling>,
  ): Promise<void> {
    try {
      const existing = await this.getBillingById(id);

      if (existing) {
        const isFinalized = isBillingLocked(existing);

        // undefined/null normalized to 0 — otherwise re-sending an
        // unchanged-but-previously-unset field (e.g. discountAmount: 0 when
        // the existing record has it as undefined) reads as a "change" and
        // wrongly blocks a legitimate, purely non-financial update like
        // recording a payment. Clause ट covers "any data" (कुनैपनि तथ्याङ्क),
        // not just financial fields — patient identity, doctor, dates etc.
        // must also be frozen once finalized/synced. Only system-driven
        // bookkeeping fields (payment recording, IRD sync retries,
        // cancellation/credit-note linkage) may still change post-finalization.
        assertFinancialFieldsUnlocked(existing, billingData, isFinalized, {
          financialKeys: [
            "totalAmount",
            "subtotal",
            "taxAmount",
            "discountAmount",
            "mainDiscountAmount",
          ],
          allowlist: [
            "paidAmount",
            "balanceAmount",
            "paymentStatus",
            "paymentMethod",
            "paymentDate",
            "paymentReference",
            "paymentNotes",
            "paymentHistory",
            "previousDuePaidAmount",
            "printCount",
            "irdSynced",
            "irdSyncDate",
            "cbmsResponseCode",
            "status",
            "hasCreditNote",
            "finalizedBy",
            "finalizedAt",
            // How a cancelled invoice's already-collected payment was given
            // back — pure reporting metadata written once by cancelBilling,
            // same rule as a credit note's refundMethod (see
            // billingLifecycleCore.creditNoteDocumentTail).
            "refundMethod",
            "refundedAmount",
            "cancelledAt",
          ],
          financialErrorMessage:
            "IRD Tax Compliance Error: Financial fields of finalized or IRD-synced invoices cannot be modified. Issue a Credit Note instead.",
          notesErrorMessage:
            "IRD Tax Compliance Error: Notes on a finalized or IRD-synced invoice can only be appended to (e.g. cancellation/credit-note remarks), not rewritten.",
          dataErrorMessage:
            "IRD Tax Compliance Error: Data of a finalized or IRD-synced invoice cannot be modified. Issue a Credit Note instead.",
        });
      }

      const billingRef = doc(db, APPOINTMENT_BILLING_COLLECTION, id);

      // Filter out undefined values to prevent Firestore errors
      const cleanedData = this.deepClean(billingData);

      const data: any = {
        ...cleanedData,
        updatedAt: Timestamp.now(),
      };

      // Convert Date fields to Timestamps
      if (billingData.invoiceDate) {
        data.invoiceDate = Timestamp.fromDate(billingData.invoiceDate);
      }
      if (billingData.paymentDate) {
        data.paymentDate = Timestamp.fromDate(billingData.paymentDate);
      }
      if (billingData.finalizedAt) {
        data.finalizedAt = Timestamp.fromDate(billingData.finalizedAt);
      }

      await updateDoc(billingRef, data);
      console.log("Appointment billing updated:", id);

      if (existing) {
        const discountTaxKeys = [
          "discountType",
          "discountValue",
          "taxPercentage",
        ];
        const discountTaxChanged = discountTaxKeys.some(
          (k) =>
            k in billingData &&
            ((billingData as any)[k] || 0) !== ((existing as any)[k] || 0),
        );

        if (discountTaxChanged) {
          // Best-effort audit log — logging failures must never mask a
          // successful billing update as a failure.
          try {
            const { auditLogService } = await import("./auditLogService");

            await auditLogService.logDiscountTaxChange({
              performedBy: auth.currentUser?.uid || "system",
              clinicId: existing.clinicId,
              branchId: existing.branchId,
              billingId: id,
              invoiceNumber: existing.invoiceNumber,
              source: "settle",
              before: {
                discountType: existing.discountType,
                discountValue: existing.discountValue,
                applyTax: (existing.taxPercentage || 0) > 0,
                taxPercentage: existing.taxPercentage,
              },
              after: {
                discountType:
                  "discountType" in billingData
                    ? billingData.discountType
                    : existing.discountType,
                discountValue:
                  "discountValue" in billingData
                    ? billingData.discountValue
                    : existing.discountValue,
                applyTax:
                  (("taxPercentage" in billingData
                    ? billingData.taxPercentage
                    : existing.taxPercentage) || 0) > 0,
                taxPercentage:
                  "taxPercentage" in billingData
                    ? billingData.taxPercentage
                    : existing.taxPercentage,
                reason:
                  "discountReason" in billingData
                    ? billingData.discountReason
                    : existing.discountReason,
              },
            });
          } catch (auditError) {
            console.error(
              "Error logging discount/tax audit event:",
              auditError,
            );
          }
        }
      }
    } catch (error) {
      console.error("Error updating appointment billing:", error);
      throw error;
    }
  },

  /**
   * Get appointment billing by ID
   */
  async getBillingById(id: string): Promise<AppointmentBilling | null> {
    try {
      const billingRef = doc(db, APPOINTMENT_BILLING_COLLECTION, id);
      const billingDoc = await getDoc(billingRef);

      if (billingDoc.exists()) {
        const data = billingDoc.data();

        return {
          ...data,
          // Always last: a document's real Firestore doc-id must win over
          // any stray `id` field that ended up stored inside the document
          // itself (see issueCreditNote — spreading `...original` used to
          // carry the original invoice's id into the new document).
          id: billingDoc.id,
          invoiceDate: data.invoiceDate?.toDate() || new Date(),
          paymentDate: data.paymentDate?.toDate() || null,
          finalizedAt: data.finalizedAt?.toDate() || null,
          createdAt: data.createdAt?.toDate() || new Date(),
          updatedAt: data.updatedAt?.toDate() || new Date(),
        } as AppointmentBilling;
      }

      return null;
    } catch (error) {
      console.error("Error getting appointment billing:", error);
      throw error;
    }
  },

  /**
   * Get all appointment billing records for a clinic.
   */
  async getBillingByClinic(clinicId: string): Promise<AppointmentBilling[]> {
    try {
      if (!clinicId) {
        console.error("No clinicId provided to getBillingByClinic");

        return [];
      }

      const currentUser = auth.currentUser;

      console.log(
        "Fetching billing records for clinic:",
        clinicId,
        "User:",
        currentUser?.uid,
      );

      const billingRef = collection(db, APPOINTMENT_BILLING_COLLECTION);

      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(billingRef, ...constraints);

      const querySnapshot = await getDocs(q);
      const billingRecords: AppointmentBilling[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        billingRecords.push({
          ...data,
          // See getBillingById for why this must come after the spread.
          id: doc.id,
          invoiceDate: data.invoiceDate?.toDate() || new Date(),
          paymentDate: data.paymentDate?.toDate() || null,
          finalizedAt: data.finalizedAt?.toDate() || null,
          createdAt: data.createdAt?.toDate() || new Date(),
          updatedAt: data.updatedAt?.toDate() || new Date(),
        } as AppointmentBilling);
      });

      // Sort in memory by creation date (newest first)
      billingRecords.sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );

      console.log(
        "Successfully fetched",
        billingRecords.length,
        "billing records",
      );

      return billingRecords;
    } catch (error) {
      console.error("Error getting billing records by clinic:", error);

      // Enhanced error logging
      if (error instanceof Error) {
        console.error("Error details:", {
          message: error.message,
          clinicId,
          userId: auth.currentUser?.uid || "not authenticated",
          userEmail: auth.currentUser?.email || "no email",
        });

        // Check if it's a permission error
        if (error.message.includes("Missing or insufficient permissions")) {
          console.error(
            "Permission denied - check Firestore rules and user authentication",
          );
          console.error("Current user clinicId:", auth.currentUser?.uid);
        }
      }

      // Return empty array instead of throwing to prevent complete page failure
      return [];
    }
  },

  /**
   * Get appointment billing records for a patient
   */
  async getBillingByPatient(
    patientId: string,
    clinicId: string,
  ): Promise<AppointmentBilling[]> {
    try {
      const billingRef = collection(db, APPOINTMENT_BILLING_COLLECTION);
      // The clinicId argument was accepted but never applied, so this list was
      // unauthorised for every non-admin — a patient's invoice history came
      // back empty for anyone but an admin.
      const q = query(
        billingRef,
        where("patientId", "==", patientId),
        where("clinicId", "==", resolveClinicId(clinicId)),
      );

      const querySnapshot = await getDocs(q);
      const billingRecords: AppointmentBilling[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        billingRecords.push({
          ...data,
          // See getBillingById for why this must come after the spread.
          id: doc.id,
          invoiceDate: data.invoiceDate?.toDate() || new Date(),
          paymentDate: data.paymentDate?.toDate() || null,
          finalizedAt: data.finalizedAt?.toDate() || null,
          createdAt: data.createdAt?.toDate() || new Date(),
          updatedAt: data.updatedAt?.toDate() || new Date(),
        } as AppointmentBilling);
      });

      // Sort in-memory to avoid index requirement
      return billingRecords.sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );
    } catch (error) {
      console.error("Error getting billing records by patient:", error);
      throw error;
    }
  },

  /**
   * Finalize an invoice (change status from draft to finalized)
   */
  async finalizeInvoice(id: string, finalizedBy: string): Promise<void> {
    try {
      // Once finalized, Cancel Invoice refuses (status !== "finalized")
      // and Issue Credit Note requires irdSynced — so an invoice finalized
      // before IRD actually acknowledged it (sync can retry for up to 12
      // hours) had no reversal path left at all if that sync never landed.
      // Refusing to finalize until irdSynced is true keeps that state from
      // ever being reachable in the first place.
      const current = await this.getBillingById(id);

      if (current && !current.irdSynced) {
        throw new Error(
          "This invoice hasn't been synced with IRD yet — wait for the sync to complete (or retry it from the invoice's IRD status) before finalizing.",
        );
      }

      await this.updateBilling(id, {
        status: "finalized",
        finalizedBy,
        finalizedAt: new Date(), // Note: IRD Sync is now handled by the Java Backend upon creation.
      });
    } catch (error) {
      console.error("Error finalizing invoice:", error);
      throw error;
    }
  },

  /**
   * Record payment for an invoice
   */
  async recordPayment(
    id: string,
    paymentAmount: number,
    paymentMethod: string,
    paymentReference?: string,
    paymentNotes?: string,
    discountAmount: number = 0,
    options: {
      /**
       * The wallet money behind this payment was already deducted when it
       * was earmarked to the visit at check-in (standing credit), so the
       * payment is recorded as wallet-funded without deducting again.
       */
      walletAlreadyDeducted?: boolean;
      /**
       * A caller-supplied, stable identity for this one payment attempt —
       * e.g. generated once when a payment form is opened and reused if the
       * same click is retried after a dropped response. When the same key
       * already appears in paymentHistory, this call is a retry of an
       * attempt that already committed: it's treated as a safe no-op
       * instead of double-counting paidAmount and, for a wallet payment,
       * deducting the patient's balance a second time. Omitting it keeps
       * the previous (non-idempotent) behavior for callers not yet updated.
       */
      idempotencyKey?: string;
    } = {},
  ): Promise<void> {
    const fingerprint = JSON.stringify([
      id,
      paymentAmount,
      paymentMethod,
      paymentReference || "",
      paymentNotes || "",
      discountAmount,
    ]);
    const inFlight = recordPaymentInFlight.get(fingerprint);

    if (inFlight) {
      return inFlight;
    }

    const attempt = (async (): Promise<void> => {
    try {
      const billing = await this.getBillingById(id);

      if (!billing) {
        throw new Error("Billing record not found");
      }

      const isWallet = paymentMethod.toLowerCase() === WALLET_METHOD;
      const actor = auth.currentUser?.uid || "system";
      const billingRef = doc(db, APPOINTMENT_BILLING_COLLECTION, id);

      if (isWallet && !billing.patientId) {
        throw new Error(
          "Wallet payment needs a registered patient; this invoice has none.",
        );
      }

      // One transaction for the invoice, the patient's balance and the
      // wallet ledger row. See pathologyBillingService.recordPayment for
      // the two defects this shape closes — the stale pre-transaction
      // amount that let concurrent partial payments overwrite each other,
      // and the post-transaction wallet deduction whose "compensating
      // revert" left a phantom wallet event in paymentHistory. Both were
      // true of this method as well.
      const applied = await runTransaction<
        { kind: "duplicate" } | { kind: "applied"; result: AppliedPayment }
      >(db, async (transaction) => {
        const snap = await transaction.get(billingRef);

        if (!snap.exists()) {
          throw new Error("Billing record not found");
        }

        const patientSnap = isWallet
          ? await transaction.get(doc(db, PATIENTS_COLLECTION, billing.patientId))
          : null;

        const current = { id: snap.id, ...snap.data() } as AppointmentBilling;

        // A retried call carries the same idempotencyKey as the attempt
        // before it. If that key is already in paymentHistory, the earlier
        // attempt already committed — Firestore's own optimistic
        // concurrency control is what makes this check reliable even
        // against two concurrent retries, the same way commissionDocId
        // does for commission creation.
        const existingEvent = options.idempotencyKey
          ? current.paymentHistory?.find((e) => e.id === options.idempotencyKey)
          : undefined;

        if (existingEvent) {
          return { kind: "duplicate" as const };
        }

        // A checkout discount changes the total, which a filed invoice
        // cannot do. Judged on the transaction's own snapshot.
        if (discountAmount > 0 && isBillingLocked(current)) {
          throw new Error(
            "IRD Tax Compliance Error: Financial fields of finalized or IRD-synced invoices cannot be modified. Issue a Credit Note instead.",
          );
        }

        const result = applyPayment(current as any, {
          amount: paymentAmount,
          method: paymentMethod,
          discountAmount,
          reference: paymentReference,
          notes: paymentNotes,
          recordedBy: actor,
          eventId: options.idempotencyKey || crypto.randomUUID(),
          now: new Date(),
          trackMainDiscount: true,
        });

        if (isWallet && patientSnap && !options.walletAlreadyDeducted) {
          walletService.deductFundsInTransaction(transaction, patientSnap, {
            patientId: billing.patientId,
            clinicId: billing.clinicId,
            amount: paymentAmount,
            referenceId: id,
            referenceType: "invoice",
            notes: paymentNotes || `Paid Invoice ${billing.invoiceNumber || "Draft"}`,
            createdBy: actor,
            now: result.event.date,
          });
        }

        transaction.update(billingRef, {
          ...result.updateData,
          paymentDate: Timestamp.fromDate(result.updateData.paymentDate),
          paymentHistory: result.updateData.paymentHistory.map((e) => ({
            ...e,
            date: e.date instanceof Date ? Timestamp.fromDate(e.date) : e.date,
          })),
          updatedAt: Timestamp.now(),
        });

        return { kind: "applied" as const, result };
      });

      // A retried attempt that already committed — every downstream effect
      // below (appointment status sync, follow-up, commissions) already ran
      // on the attempt that actually applied it.
      if (applied.kind === "duplicate") {
        return;
      }

      // Best-effort, after the money actually moved (same rule as
      // walletService.addFunds/deductFunds) — the deduction above runs
      // INSIDE the transaction via deductFundsInTransaction, which can't
      // log itself, so the audit trail is written here instead. Same guard
      // as the deduction call: only when this attempt actually drew from
      // the wallet, not when the deposit already covered it at check-in.
      if (isWallet && !options.walletAlreadyDeducted) {
        const { auditLogService } = await import("./auditLogService");

        await auditLogService.logWalletTransaction({
          performedBy: actor,
          clinicId: billing.clinicId,
          patientId: billing.patientId,
          type: "deduction",
          amount: paymentAmount,
          notes: paymentNotes || `Paid Invoice ${billing.invoiceNumber || "Draft"}`,
          referenceId: id,
          referenceType: "invoice",
        });
      }

      const paymentStatus = applied.result.updateData.paymentStatus;

      // Also find and update the associated appointment in the appointments collection
      try {
        const appointmentsRef = collection(db, "appointments");
        // Every query below must carry the clinicId filter: the security rule
        // authorises a list only when the query itself proves it cannot return
        // another clinic's appointments. Filtering on billingId/patientId alone
        // was rejected for every non-admin user, so recording a payment left
        // the linked appointment's status permanently stale — and silently, as
        // the catch below only logs. clinic-admin was unaffected because the
        // rule short-circuits it as a super admin, which is why this survived.
        const clinicFilter = where(
          "clinicId",
          "==",
          resolveClinicId(billing.clinicId),
        );

        // 1. Try finding by billingId
        let q = query(
          appointmentsRef,
          clinicFilter,
          where("billingId", "==", id),
        );
        let querySnapshot = await getDocs(q);

        // 1.5. Try finding by consultationBillingId
        if (querySnapshot.empty) {
          q = query(
            appointmentsRef,
            clinicFilter,
            where("consultationBillingId", "==", id),
          );
          querySnapshot = await getDocs(q);
        }

        // 2. Fallback: if not found by billingId or consultationBillingId
        // (legacy/external creation, or an ad-hoc invoice never linked to
        // one specific visit — e.g. Create Invoice), try patientId &
        // status = completed. "Any completed appointment for this
        // patient" can match several unrelated past visits, not just the
        // one this invoice happens to be for — stamping every match
        // "paid" silently corrupted other visits' own charge status the
        // moment a patient had more than one completed appointment on
        // record. Confirmed on live data: one payment against an
        // unlinked invoice stamped "paid" onto 3 separate visits for the
        // same patient at once, one of them still carrying its own real,
        // never-billed pending items that have sat silently unbilled
        // ever since. An ambiguous match is exactly the case where
        // guessing is unsafe, so only an EXACT SINGLE match is trusted —
        // multiple candidates skip the update entirely rather than
        // picking one (or all) at random.
        let fallbackDocs = querySnapshot.docs;

        if (querySnapshot.empty) {
          q = query(
            appointmentsRef,
            clinicFilter,
            where("patientId", "==", billing.patientId),
            where("status", "==", "completed"),
          );
          const fallbackSnapshot = await getDocs(q);

          if (fallbackSnapshot.docs.length > 1) {
            console.warn(
              `recordPayment: ${fallbackSnapshot.docs.length} completed appointments match patient ${billing.patientId} with no billingId/consultationBillingId link for billing ${id} — skipping the appointment-status update rather than guessing which one this invoice belongs to.`,
            );
            fallbackDocs = [];
          } else {
            fallbackDocs = fallbackSnapshot.docs;
          }
        }

        if (fallbackDocs.length > 0) {
          const updatePromises = fallbackDocs.map((docSnap) => {
            const apptDocRef = doc(db, "appointments", docSnap.id);
            const apptData = docSnap.data();

            // An appointment carries TWO independent invoices: the
            // consultation fee (consultationBillingId) and a separate
            // procedure/appointment-type charge (billingId). Marking all
            // three status fields from whichever one was paid meant settling
            // the consultation fee also reported the procedure charge as
            // paid, and vice versa — money still owed on one invoice,
            // recorded as collected. Attribute the payment to the invoice
            // that was actually paid.
            const paidTheConsultation = apptData.consultationBillingId === id;
            const paidTheProcedure = apptData.billingId === id;

            const apptUpdates: any = { updatedAt: Timestamp.now() };

            if (paidTheConsultation) {
              apptUpdates.consultationBillingStatus = paymentStatus;
            }

            // billingStatus/paymentStatus are two names for the state of the
            // procedure charge and are kept in step. The fallback query above
            // matches on patient rather than on an invoice id, so neither
            // pointer is set on those — treat them as the appointment's
            // general charge, which is what they were before this change.
            if (paidTheProcedure || (!paidTheConsultation && !paidTheProcedure)) {
              apptUpdates.billingStatus = paymentStatus;
              apptUpdates.paymentStatus = paymentStatus;
            }

            return updateDoc(apptDocRef, apptUpdates);
          });

          await Promise.all(updatePromises);
          console.log(
            `Updated associated appointments for billing ID ${id} to billingStatus: ${paymentStatus}`,
          );
        }
      } catch (apptError) {
        console.error(
          "Error updating associated appointment status:",
          apptError,
        );
      }

      // Auto-create follow-up and commissions on the unpaid/partial -> paid
      // edge. becamePaid is decided from the snapshot the transaction read,
      // so a concurrent loser never reaches here claiming the edge — the
      // old comparison against the pre-transaction `billing` could.
      if (applied.result.becamePaid) {
        // Auto-follow-up + commission dispatch — extracted to
        // runPostPaymentSideEffects so recordSessionCompletion can reuse
        // the exact same logic against a billing with no real invoice.
        await runPostPaymentSideEffects(billing, auth.currentUser?.uid || "system");

        // 3. IRD Sync Logic
        try {
          const { clinicSettingsService } = await import(
            "./clinicSettingsService"
          );
          const { clinicService } = await import("./clinicService");
          const { getNepaliFiscalYear } = await import("./irdCbmsService");

          const clinicSettings = await clinicSettingsService.getClinicSettings(
            billing.clinicId,
          );
          const clinic = await clinicService.getClinicById(billing.clinicId);

          if (clinicSettings && clinic && clinic.irdEnabled) {
            if (billing.javaInvoiceId) {
              // Java-backed invoice: re-sync through the Java backend so
              // credentials stay server-side and irdSynced/cbmsResponseCode
              // are only ever set from a Java-verified result, never
              // fabricated from a client-driven legacy sync.
              const { billingApi } = await import("./api/billingApi");
              const javaResult = await billingApi.retryIrdSync(
                billing.javaInvoiceId,
                {
                  fiscalYear: getNepaliFiscalYear(billing.invoiceDate),
                  isReturn: false,
                },
              );

              // Sync state is written back by the backend's mirror — the
              // client no longer asserts it.
              void javaResult;
            } else {
              // No javaInvoiceId: the invoice may still have a ledger row
              // whose id never made it back, so look it up and re-sync
              // through Java if so. If there is genuinely no ledger row the
              // sale was never filed with IRD — leave irdSynced untouched
              // and let the reconciliation report surface it. This used to
              // push straight to CBMS from the client and then mark the
              // record synced, which filed to the tax authority without ever
              // creating a ledger row.
              const { billingApi } = await import("./api/billingApi");
              const ledgerRow = await billingApi.getInvoiceByNumber(
                billing.invoiceNumber,
              );

              if (ledgerRow) {
                const javaResult = await billingApi.retryIrdSync(ledgerRow.id, {
                  fiscalYear: getNepaliFiscalYear(billing.invoiceDate),
                  isReturn: false,
                });

                // Record only the ledger link; the backend mirrors the
                // sync state onto this document itself.
                void javaResult;
                await this.updateBilling(id, { javaInvoiceId: ledgerRow.id });
              } else {
                console.warn(
                  `Invoice ${billing.invoiceNumber} has no ledger entry — it was never filed with IRD. Leaving sync state untouched for reconciliation to surface.`,
                );
              }
            }
          }
        } catch (irdError) {
          console.error(
            "Failed to sync invoice to IRD inside recordPayment:",
            irdError,
          );
          try {
            const { auditLogService } = await import("./auditLogService");

            await auditLogService.logEvent(
              "operation_failed",
              billing.clinicId,
              {
                operation: "ird_sync_on_payment",
                billingId: id,
                invoiceNumber: billing.invoiceNumber,
              },
              "failure",
              irdError instanceof Error ? irdError.message : String(irdError),
            );
          } catch {
            // Audit logging is itself best-effort — never let it mask the original error path.
          }
        }

        // 4. Audit Log Payment Event
        try {
          const { auditLogService } = await import("./auditLogService");

          await auditLogService.logPayment({
            performedBy: auth.currentUser?.uid || "system",
            performedByName: auth.currentUser?.displayName || "Staff Cashier",
            performedByEmail: auth.currentUser?.email || "",
            clinicId: billing.clinicId,
            branchId: billing.branchId,
            invoiceNumber: billing.invoiceNumber,
            amountPaid: paymentAmount,
            paymentMethod,
            patientName: billing.patientName,
          });
        } catch (auditErr) {
          console.warn("Failed to record payment audit log:", auditErr);
        }
      }
    } catch (error) {
      console.error("Error recording payment:", error);
      throw error;
    }
    })();

    recordPaymentInFlight.set(fingerprint, attempt);

    try {
      return await attempt;
    } finally {
      recordPaymentInFlight.delete(fingerprint);
    }
  },

  // =================== UTILITY FUNCTIONS ===================

  /**
   * Resolves the fields an invoice item should take on when a specific
   * Appointment Type is selected for it: price (through the same
   * resolveTypePrice front-office/billing-counter use, so a type billed by
   * the performing doctor's own consultation charge — pricedBy: "doctor" —
   * is priced correctly here too, instead of the catalogue's ignored/stale
   * price field), commission (the type's own rate takes priority over the
   * clinician's blanket default), and tax settings (isTaxable/taxRate
   * copied verbatim — undefined when the type doesn't configure its own,
   * which the billing/tax engine correctly treats as NOT taxable, never as
   * "inherit the invoice-level toggle").
   *
   * This exact lookup-and-copy logic used to be reimplemented independently
   * in every place an invoice item gets built from an Appointment Type
   * (Create Invoice, Edit Invoice, Patient Billing Tab, prescriptions'
   * auto-billing) — which is exactly how the same "isTaxable never copied
   * over" bug ended up needing to be fixed in four-plus places
   * independently instead of once. New call sites should use this instead
   * of re-deriving these fields by hand.
   *
   * A doctor-priced type whose clinician has no consultation charge set (or
   * no clinician/a non-doctor clinician at all) falls back to the
   * catalogue price rather than blocking the invoice — these are
   * after-the-fact paper-invoice screens, not a live checkout gate — but
   * `priceWarning` is set to why, so the caller can surface it instead of
   * silently billing a possibly-wrong number.
   */
  resolveItemFieldsFromAppointmentType(
    appointmentType: AppointmentType,
    clinician?: {
      kind?: "doctor" | "expert";
      consultationCharge?: number | null;
      defaultCommission?: number | null;
    } | null,
  ): {
    appointmentTypeName: string;
    price: number;
    categoryId?: string;
    commission: number;
    calculateCommission?: boolean;
    isTaxable?: boolean;
    taxRate?: number;
    hsCode?: string;
    priceWarning?: string | null;
  } {
    const priced = resolveTypePrice(
      appointmentType as any,
      clinician
        ? ({
            id: "",
            name: "",
            kind: clinician.kind || "expert",
            consultationCharge: clinician.consultationCharge,
            defaultCommission: clinician.defaultCommission,
          } as any)
        : null,
    );
    const { calculateCommission, commission } = resolveLineCommission(
      appointmentType,
      { defaultCommission: clinician?.defaultCommission ?? 0 },
    );

    return {
      appointmentTypeName: appointmentType.name,
      price: priced.ok ? priced.price : appointmentType.price,
      categoryId: appointmentType.categoryId,
      commission,
      calculateCommission,
      isTaxable: appointmentType.isTaxable,
      taxRate: appointmentType.taxRate,
      hsCode: appointmentType.hsCode,
      // Same cast billing-counter.tsx's identical resolveServiceFields
      // uses — resolveTypePrice's args being `as any` above keeps the
      // return union from narrowing cleanly on `.ok` here.
      priceWarning: priced.ok ? null : (priced as { reason: string }).reason,
    };
  },

  /**
   * Builds the full billingData for a one-off package sale (a $0-commission,
   * clinic-attributed invoice with a single "Package: <name>" item) — ready
   * to pass straight to createBilling(). TreatmentPackage has no
   * isTaxable/taxRate setting of its own (unlike AppointmentType/
   * PathologyTestType), so the invoice-level Apply Tax toggle is the ONLY
   * way to tax a package sale; this bakes that in.
   *
   * This exact construction used to be duplicated near-verbatim in both
   * front-office-desk.tsx's Quick-Intake package-sale branch and
   * SellPackageModal.tsx — a second, independent place the same
   * isTaxable-must-mirror-the-toggle fix had to land.
   */
  buildPackageSaleBillingData(params: {
    pkg: { name: string; price: number };
    clinicId: string;
    branchId?: string;
    patientId: string;
    patientName: string;
    patientPanVat?: string;
    applyTax: boolean;
    defaultTaxPercentage?: number;
    createdBy: string;
    /**
     * Stable identity for this one sale. Without it the backend's
     * idempotency key falls back to content plus a 10-minute time bucket,
     * which cannot tell two genuinely distinct sales apart: selling the
     * same package to the same patient twice inside that window produced
     * one invoice while both sales created their own package records — the
     * same collapse already found and fixed in pharmacy.
     */
    saleId?: string;
  }): Omit<AppointmentBilling, "id" | "createdAt" | "updatedAt"> {
    const {
      pkg,
      clinicId,
      branchId,
      patientId,
      patientName,
      patientPanVat,
      applyTax,
      defaultTaxPercentage,
      createdBy,
      saleId,
    } = params;
    const taxPercentage = applyTax ? defaultTaxPercentage || 0 : 0;

    const billingItem: AppointmentBillingItem = {
      id: crypto.randomUUID(),
      appointmentTypeId: "package-sale",
      appointmentTypeName: `Package: ${pkg.name}`,
      price: pkg.price,
      quantity: 1,
      commission: 0,
      doctorId: "unassigned",
      doctorName: "Clinic",
      amount: pkg.price,
      isTaxable: taxPercentage > 0,
    };

    const totals = this.calculateInvoiceTotals(
      [billingItem],
      "percent",
      0,
      taxPercentage,
    );

    return {
      invoiceNumber: "", // resolved by the Java backend; overwritten in createBilling
      clinicId,
      branchId: branchId || clinicId,
      patientId,
      patientName,
      patientPanVat,
      doctorId: "unassigned",
      doctorName: "Clinic",
      doctorType: "regular",
      invoiceDate: new Date(),
      items: [billingItem],
      subtotal: totals.subtotal,
      itemDiscountAmount: 0,
      mainDiscountAmount: 0,
      discountType: "percent",
      discountValue: 0,
      discountAmount: totals.totalDiscount,
      taxPercentage,
      taxAmount: totals.taxAmount,
      taxableAmount: totals.taxableAmount,
      exemptAmount: totals.exemptAmount,
      totalAmount: totals.totalAmount,
      status: "draft",
      paymentStatus: "unpaid",
      paidAmount: 0,
      balanceAmount: totals.totalAmount,
      createdBy,
      ...(saleId ? { idempotencyDiscriminator: `package-sale:${saleId}` } : {}),
    } as Omit<AppointmentBilling, "id" | "createdAt" | "updatedAt">;
  },

  /**
   * Calculate invoice totals from items
   */
  calculateInvoiceTotals(
    items: AppointmentBillingItem[],
    discountType: "flat" | "percent",
    discountValue: number,
    taxPercentage: number,
  ): {
    subtotal: number;
    itemDiscountAmount: number;
    mainDiscountAmount: number;
    totalDiscount: number;
    taxAmount: number;
    totalAmount: number;
    taxableAmount: number;
    exemptAmount: number;
  } {
    const calc = calculateTaxBreakdown({
      items: items.map((i) => ({
        itemName: i.appointmentTypeName || "Service",
        quantity: i.quantity,
        price: i.price,
        discountType: i.discountType,
        discountValue: i.discountValue,
        // See createBilling()'s matching comment — an item with no
        // explicit isTaxable must default to NOT taxable, never inherit
        // "taxable" just because the invoice-level toggle happens to be on.
        isTaxable: i.isTaxable === true,
        // Per-item override when set (e.g. a service taxed at a different
        // rate than the clinic default) — calculateTaxBreakdown falls back
        // to defaultTaxPercentage itself when this is undefined.
        taxRate: i.taxRate,
      })),
      discountType,
      discountValue,
      defaultTaxPercentage: taxPercentage,
      // Same reasoning as createBilling() above: a category-taxable item
      // must be taxed regardless of the invoice-level "Apply Tax" toggle.
      isTaxEnabled:
        taxPercentage > 0 || items.some((i) => i.isTaxable === true),
    });

    return {
      subtotal: calc.subtotal,
      itemDiscountAmount: calc.itemDiscountAmount,
      mainDiscountAmount: calc.mainDiscountAmount,
      totalDiscount: calc.totalDiscountAmount,
      taxAmount: calc.taxAmount,
      totalAmount: calc.totalAmount,
      taxableAmount: calc.taxableAmount,
      exemptAmount: calc.exemptAmount,
    };
  },

  /**
   * Same shape as calculateInvoiceTotals, for the one kind of invoice that
   * can genuinely mix pricing conventions on one bill — Billing Counter's
   * dispensing bill. A medicine line's price is the MRP (VAT already
   * inside it, backed out); a service/lab line's price is tax-exclusive
   * (VAT added on top) — using the plain exclusive engine for the whole
   * invoice double-counted VAT on every taxable medicine line.
   */
  calculateMixedInvoiceTotals(
    items: AppointmentBillingItem[],
    discountType: "flat" | "percent",
    discountValue: number,
    taxPercentage: number,
  ): {
    subtotal: number;
    itemDiscountAmount: number;
    mainDiscountAmount: number;
    totalDiscount: number;
    taxAmount: number;
    totalAmount: number;
    taxableAmount: number;
    exemptAmount: number;
  } {
    const calc = calculateMixedTaxBreakdown({
      items: items.map((i) => ({
        itemName: i.appointmentTypeName || "Service",
        quantity: i.quantity,
        price: i.price,
        discountType: i.discountType,
        discountValue: i.discountValue,
        isTaxable: i.isTaxable === true,
        taxRate: i.taxRate,
        priceIsTaxInclusive: i.lineKind === "medicine",
      })),
      discountType,
      discountValue,
      defaultTaxPercentage: taxPercentage,
      isTaxEnabled:
        taxPercentage > 0 || items.some((i) => i.isTaxable === true),
    });

    return {
      subtotal: calc.subtotal,
      itemDiscountAmount: calc.itemDiscountAmount,
      mainDiscountAmount: calc.mainDiscountAmount,
      totalDiscount: calc.totalDiscountAmount,
      taxAmount: calc.taxAmount,
      totalAmount: calc.totalAmount,
      taxableAmount: calc.taxableAmount,
      exemptAmount: calc.exemptAmount,
    };
  },

  /**
   * Check if billing is enabled for a clinic
   */
  async isBillingEnabled(clinicId: string): Promise<boolean> {
    try {
      const settings = await this.getBillingSettings(clinicId);

      return settings ? settings.enabledByAdmin && settings.isActive : false;
    } catch (error) {
      console.error("Error checking billing status:", error);

      return false;
    }
  },

  // =================== PAYMENT METHODS MANAGEMENT ===================

  /**
   * Add a new payment method to the clinic's billing settings
   */
  async addPaymentMethod(
    clinicId: string,
    paymentMethod: Omit<PaymentMethod, "id" | "createdAt" | "updatedAt">,
    updatedBy: string,
  ): Promise<void> {
    try {
      const settings = await this.getBillingSettings(clinicId);

      if (!settings) {
        throw new Error("Billing settings not found for clinic");
      }

      const newPaymentMethod: PaymentMethod = {
        id: crypto.randomUUID(),
        ...paymentMethod,
        isCustom: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        updatedBy,
      };

      // Initialize paymentMethods if it doesn't exist or is not an array
      const currentPaymentMethods = Array.isArray(settings.paymentMethods)
        ? settings.paymentMethods
        : this.getDefaultBillingSettings(clinicId, updatedBy).paymentMethods;

      const updatedPaymentMethods = [
        ...currentPaymentMethods,
        newPaymentMethod,
      ];

      await this.updateBillingSettings(
        clinicId,
        {
          paymentMethods: updatedPaymentMethods,
        },
        updatedBy,
      );
    } catch (error) {
      console.error("Error adding payment method:", error);
      throw error;
    }
  },

  /**
   * Update an existing payment method in the clinic's billing settings
   */
  async updatePaymentMethod(
    clinicId: string,
    paymentMethodId: string,
    updates: Partial<Omit<PaymentMethod, "id" | "createdAt" | "isCustom">>,
    updatedBy: string,
  ): Promise<void> {
    try {
      const settings = await this.getBillingSettings(clinicId);

      if (!settings) {
        throw new Error("Billing settings not found for clinic");
      }

      // Initialize paymentMethods if it doesn't exist or is not an array
      const currentPaymentMethods = Array.isArray(settings.paymentMethods)
        ? settings.paymentMethods
        : this.getDefaultBillingSettings(clinicId, updatedBy).paymentMethods;

      const updatedPaymentMethods = currentPaymentMethods.map((method) => {
        if (method.id === paymentMethodId) {
          return {
            ...method,
            ...updates,
            updatedAt: new Date(),
            updatedBy,
          };
        }

        return method;
      });

      await this.updateBillingSettings(
        clinicId,
        {
          paymentMethods: updatedPaymentMethods,
        },
        updatedBy,
      );
    } catch (error) {
      console.error("Error updating payment method:", error);
      throw error;
    }
  },

  /**
   * Delete a payment method from the clinic's billing settings
   */
  async deletePaymentMethod(
    clinicId: string,
    paymentMethodId: string,
    updatedBy: string,
  ): Promise<void> {
    try {
      const settings = await this.getBillingSettings(clinicId);

      if (!settings) {
        throw new Error("Billing settings not found for clinic");
      }

      // Initialize paymentMethods if it doesn't exist or is not an array
      const currentPaymentMethods = Array.isArray(settings.paymentMethods)
        ? settings.paymentMethods
        : this.getDefaultBillingSettings(clinicId, updatedBy).paymentMethods;

      const methodToDelete = currentPaymentMethods.find(
        (method) => method.id === paymentMethodId,
      );

      if (!methodToDelete) {
        throw new Error("Payment method not found");
      }

      // Prevent deletion of non-custom methods (system defaults)
      if (!methodToDelete.isCustom) {
        throw new Error(
          "Cannot delete system default payment methods. You can disable them instead.",
        );
      }

      const updatedPaymentMethods = currentPaymentMethods.filter(
        (method) => method.id !== paymentMethodId,
      );

      // If the deleted method was the default, set the first enabled method as default
      let newDefaultPaymentMethod = settings.defaultPaymentMethod;

      if (settings.defaultPaymentMethod === methodToDelete.key) {
        const firstEnabledMethod = updatedPaymentMethods.find(
          (method) => method.isEnabled,
        );

        newDefaultPaymentMethod = firstEnabledMethod
          ? firstEnabledMethod.key
          : "cash";
      }

      await this.updateBillingSettings(
        clinicId,
        {
          paymentMethods: updatedPaymentMethods,
          defaultPaymentMethod: newDefaultPaymentMethod,
        },
        updatedBy,
      );
    } catch (error) {
      console.error("Error deleting payment method:", error);
      throw error;
    }
  },

  /**
   * Cancel an invoice with a mandatory documented reason (IRD clause 6(झ)).
   * If the invoice has a Java-backed ledger entry, that call is blocking and
   * authoritative — a failure there aborts the cancellation rather than
   * leaving Firestore and the Java ledger disagreeing about whether this
   * invoice is still active.
   */
  async cancelBilling(
    id: string,
    reason: string,
    /**
     * How an already-collected payment is actually being given back
     * (cash/card/wallet/other) — pure reporting metadata, never sent to
     * IRD/CBMS, same rule as a credit note's refundMethod (see
     * billingLifecycleCore.creditNoteDocumentTail). Omit when the invoice
     * was never paid; there's nothing to refund. Unlike a credit note,
     * cancelling is always a full void — no ratio to scale by.
     */
    refundMethod?: string,
  ): Promise<void> {
    const billing = await this.getBillingById(id);

    if (!billing) {
      throw new Error("Invoice not found");
    }

    // A filed invoice cannot be withdrawn from IRD — CBMS has no cancel,
    // only credit-note-and-reissue. The backend now refuses this too; the
    // check here fails fast before any ledger call, with the right action
    // named, instead of surfacing a 409 from Java after the fact.
    if (billing.irdSynced === true) {
      throw new Error(
        `Invoice ${billing.invoiceNumber} has already been filed with IRD and cannot be cancelled. Issue a Credit Note to reverse it.`,
      );
    }

    // Belt-and-suspenders against a double refund: every path that sets
    // hasCreditNote already requires irdSynced, which the check above
    // already refuses — so this is structurally unreachable today. Stated
    // explicitly anyway, in IRD-compliance code, rather than relying on a
    // precondition that lives in a different file.
    if (billing.hasCreditNote) {
      throw new Error(
        `Invoice ${billing.invoiceNumber} has already been reversed by a Credit Note and cannot also be cancelled.`,
      );
    }

    // Cancelling twice (double-click, two tabs, or a retried request after
    // a dropped response) used to re-run every step below a second time —
    // including refundWalletIfApplicable, which has no dedup of its own —
    // crediting the wallet for the same already-cancelled invoice again.
    // For an invoice with a javaInvoiceId, the backend call below already
    // refuses a second cancel (it 409s once the ledger entry is void), but
    // that guard doesn't exist for an invoice with none — fail fast here
    // regardless, before any wallet/commission side effect runs.
    if (billing.status === "cancelled") {
      throw new Error(
        `Invoice ${billing.invoiceNumber} has already been cancelled.`,
      );
    }

    // An invoice that dispensed medicine took stock off the shelf when it
    // was created (unifiedBillingService.createDispensingBill) — cancelling
    // it outright, with no credit note, left that stock gone forever with
    // no record distinguishing it from theft. Mirrors issueCreditNote's own
    // hasDispensableLines check. Ordered BEFORE the Java ledger void below
    // (not after, as a failure here used to run following it) — the Java
    // cancel is irreversible (CBMS has no "uncancel"), while this is just a
    // local write that either succeeds or doesn't run at all. Doing it
    // first means a failure here (e.g. no recorded batch allocations)
    // leaves BOTH sides untouched instead of leaving Java already void
    // while Firestore's invoice is still live — the exact ledger/Firestore
    // disagreement this ordering exists to prevent.
    if (hasDispensableLines(billing.items || [])) {
      await restoreDispensedStock(billing, {
        reason,
        createdBy: auth.currentUser?.uid || "system",
      });
    }

    if ((billing as any).javaInvoiceId) {
      const { billingApi } = await import("./api/billingApi");

      await billingApi.cancelInvoice((billing as any).javaInvoiceId, reason);
    }

    const cancellationNote = `Cancelled on ${new Date().toLocaleDateString()}. Reason: ${reason}`;
    const notes = billing.notes
      ? `${billing.notes}\n${cancellationNote}`
      : cancellationNote;

    // How much of what was already paid came from somewhere other than the
    // wallet — see the identical computation in issueItemizedCreditNote.
    // The wallet-funded share is refunded automatically below (and excluded
    // from Cash Collection by cashLedgerCore); refundMethod only covers the
    // rest.
    const nonWalletPaidAmount = Math.max(
      0,
      (billing.paidAmount || 0) - walletRefundableAmount(billing),
    );
    const refundedAmount =
      refundMethod && nonWalletPaidAmount > 0 ? nonWalletPaidAmount : undefined;

    await this.updateBilling(id, {
      status: "cancelled",
      paymentStatus: "cancelled" as any,
      notes,
      ...(refundMethod ? { refundMethod } : {}),
      ...(refundedAmount !== undefined ? { refundedAmount } : {}),
      ...(refundedAmount !== undefined ? { cancelledAt: new Date() } : {}),
    });

    await reverseCommissionsForBilling(id);
    // The signed-in user, not "system": the wallet ledger rule requires the
    // row's actor to be the caller, and a refund triggered from a browser
    // was never performed by "system" anyway.
    await refundWalletIfApplicable(
      billing,
      cancellationNote,
      auth.currentUser?.uid || "system",
    );
  },

  /**
   * Issue a Credit Note (Sales Return) for a finalized/synced invoice
   */
  async issueCreditNote(
    originalBillingId: string,
    reason: string,
    createdBy: string,
  ): Promise<string> {
    try {
      const original = await this.getBillingById(originalBillingId);

      if (!original) throw new Error("Original billing record not found");

      if (!original.irdSynced) {
        throw new Error("Can only issue Credit Notes for IRD-synced invoices.");
      }

      if (original.hasCreditNote) {
        throw new Error(
          "A Credit Note has already been issued for this invoice.",
        );
      }

      const creditNoteData = buildCreditNoteSkeleton(original, {
        reason,
        createdBy,
        // Appointment billing tracks these two discount components
        // separately; pathology billing has no equivalent.
        extraNegatedFields: ["itemDiscountAmount", "mainDiscountAmount"],
      });

      // An invoice that dispensed medicine cannot be reversed by creating a
      // negated invoice alone: that returns the money and leaves the stock
      // gone, which no later stock count can tell apart from theft. Those go
      // through a path that also puts the quantity back on the exact batches
      // the sale drew it from, in one transaction with the credit note.
      //
      // Detected from the ORIGINAL rather than the skeleton on purpose: the
      // skeleton negates amounts, and hasDispensableLines deliberately reads a
      // negated line as "not a dispense" so a reversal can never be mistaken
      // for a second sale.
      const reversesStock = hasDispensableLines(original.items || []);

      // Claims BEFORE the irreversible stock-restore/IRD-filing step below
      // — see claimCreditNoteIntent's own doc comment for why this has to
      // come before creation, not just before the final hasCreditNote
      // write. Throws if a concurrent call already won the claim.
      await claimCreditNoteIntent(original.id);

      let newCreditNoteId: string;
      let newCreditNoteInvoiceNumber: string;

      try {
        // Either way the filing carries isReturn: true and reaches IRD's
        // /api/billreturn, so no separate sync call is needed here.
        const result = reversesStock
          ? await createDispensingCreditNote(original, creditNoteData, {
              reason,
              createdBy,
            })
          : await this.createBilling(creditNoteData);

        newCreditNoteId = result.id;
        newCreditNoteInvoiceNumber = result.invoiceNumber;
      } catch (creationError) {
        await releaseCreditNoteIntent(original.id);
        throw creationError;
      }

      // Atomically claim the hasCreditNote slot (see claimCreditNoteSlot's
      // own doc comment) — closes the window where two concurrent
      // issueCreditNote calls could both pass the top-of-function check and
      // both go on to double-reverse commission and double-refund the
      // wallet below. Throws if a concurrent call already won the claim.
      await claimCreditNoteSlot(
        original.id,
        original.invoiceNumber,
        newCreditNoteId,
        `Reversed by Credit Note ${newCreditNoteInvoiceNumber} on ${new Date().toLocaleDateString()}`,
      );

      // The credit note fully offsets the original sale — reverse whatever
      // commission was earned on it (the credit note document itself never
      // earns commission, since it's created via createBilling, not
      // recordPayment).
      await reverseCommissionsForBilling(original.id);
      await refundWalletIfApplicable(original, reason, createdBy);

      return newCreditNoteId;
    } catch (error) {
      console.error("Error issuing credit note:", error);
      throw error;
    }
  },

  /**
   * Issue a PARTIAL credit note against an already IRD-synced invoice —
   * for reversing only a portion of its value (e.g. refunding N of T
   * unused sessions on a package-sale invoice), unlike issueCreditNote's
   * always-100% reversal. Scales every item/amount by `ratio` instead of
   * negating them outright, links back to the original invoice, and syncs
   * to IRD via the same /api/billreturn path a full credit note uses — so
   * the tax authority's record of this invoice's revenue gets corrected
   * instead of silently staying overstated.
   *
   * Once the credit note is filed, the wallet-funded share of the reversed
   * portion is returned to the patient's wallet (best-effort; see
   * `options.refundWallet` to opt out when the caller has already credited
   * the wallet itself, as patientPackageService.refundUnusedSessions does).
   * Commission reversal at the same ratio stays the caller's job. It never
   * throws: a patient getting their money back must never be blocked by a
   * tax-sync technicality, so failures are logged loudly for accounting to
   * follow up on instead.
   */
  async issuePartialCreditNote(
    originalBillingId: string,
    ratio: number,
    reason: string,
    createdBy: string,
    options: {
      /**
       * Return the wallet-funded share of the reversed portion to the
       * patient's wallet once the credit note is filed. Defaults to true
       * because a partial reversal of a wallet-paid invoice that keeps the
       * money is simply wrong. The package-refund path passes false: it
       * has already credited the wallet for the exact refund amount before
       * it gets here, and a second credit would pay the patient twice.
       */
      refundWallet?: boolean;
      /**
       * How the reversed amount is actually being given back — pure
       * reporting metadata, never sent to IRD/CBMS (see
       * billingLifecycleCore.creditNoteDocumentTail). Omit when the
       * original was never paid.
       */
      refundMethod?: string;
    } = {},
  ): Promise<string | null> {
    const refundWallet = options.refundWallet !== false;
    const { refundMethod } = options;

    try {
      const clampedRatio = Math.min(1, Math.max(0, ratio));

      if (clampedRatio <= 0) return null;

      const original = await this.getBillingById(originalBillingId);

      if (!original) {
        console.error(
          `Cannot issue partial credit note: billing ${originalBillingId} not found.`,
        );

        return null;
      }

      if (!original.irdSynced) {
        console.warn(
          `Skipping IRD partial credit note for billing ${originalBillingId} — original invoice was never IRD-synced.`,
        );

        return null;
      }

      if (original.hasCreditNote) {
        console.warn(
          `Skipping IRD partial credit note for billing ${originalBillingId} — a credit note already exists for it.`,
        );

        return null;
      }

      // How much of what was already paid came from somewhere other than
      // the wallet — see the identical computation in
      // issueItemizedCreditNote. The wallet-funded share is refunded
      // separately below (refundWallet); refundMethod only covers the rest.
      const nonWalletPaidAmount = Math.max(
        0,
        (original.paidAmount || 0) - walletRefundableAmount(original),
      );
      const refundedAmount =
        refundMethod && nonWalletPaidAmount > 0
          ? Math.round(nonWalletPaidAmount * clampedRatio * 100) / 100
          : undefined;

      const pct = Math.round(clampedRatio * 100);
      const creditNoteData = buildCreditNoteSkeleton(original, {
        reason,
        createdBy,
        ratio: clampedRatio,
        extraNegatedFields: ["itemDiscountAmount", "mainDiscountAmount"],
        refundMethod,
        refundedAmount,
      });

      // Unlike issueCreditNote/issueItemizedCreditNote, this never checks
      // hasDispensableLines/routes through createDispensingCreditNote — left
      // as-is because this function's only caller (refundUnusedSessions) is
      // always against a package-sale invoice, which never carries a
      // medicine line. Latent, not reachable today; if a future caller ever
      // partially-reverses a dispensing invoice, mirror the sibling
      // functions' pattern first.
      // Claims BEFORE the IRD-filing call below — see
      // claimCreditNoteIntent's own doc comment. This function's own
      // convention is best-effort (log + return rather than throw), so a
      // lost claim here is caught and treated the same way a lost
      // claimCreditNoteSlot race already is, below.
      try {
        await claimCreditNoteIntent(original.id);
      } catch (intentError) {
        console.error(
          `Could not claim the credit-note slot for invoice ${original.invoiceNumber} — another action is issuing one concurrently:`,
          intentError,
        );

        return null;
      }

      let newCreditNoteId: string;
      let newCreditNoteInvoiceNumber: string;

      try {
        const result = await this.createBilling(creditNoteData);

        newCreditNoteId = result.id;
        newCreditNoteInvoiceNumber = result.invoiceNumber;
      } catch (creationError) {
        await releaseCreditNoteIntent(original.id);
        console.error(
          `Error creating partial credit note for invoice ${original.invoiceNumber}:`,
          creationError,
        );

        return null;
      }

      // Same atomic claim as issueCreditNote — see claimCreditNoteSlot's
      // doc comment. This function's own convention is best-effort (log +
      // return rather than throw), so a lost race is caught here and
      // treated the same way the old recheck-and-skip branch was.
      try {
        await claimCreditNoteSlot(
          original.id,
          original.invoiceNumber,
          newCreditNoteId,
          `Partially reversed (${pct}%) by Credit Note ${newCreditNoteInvoiceNumber} on ${new Date().toLocaleDateString()}`,
        );
      } catch (claimError) {
        console.error(
          `A Credit Note was already issued for invoice ${original.invoiceNumber} by another action — partial credit note ${newCreditNoteId} was still created for it and needs manual review.`,
          claimError,
        );

        return newCreditNoteId;
      }

      // The wallet-funded share of what was just reversed goes back to the
      // wallet — the same rule the full cancel/credit-note path applies,
      // scaled by the ratio. Read from paymentHistory, never the top-level
      // method (see walletRefundableAmount). Best-effort, like the
      // commission reversal: the credit note is already filed and must not
      // be undone by a wallet hiccup; the failure is logged loudly instead.
      if (refundWallet && original.patientId) {
        const share =
          Math.round(walletRefundableAmount(original) * clampedRatio * 100) / 100;

        if (share > 0) {
          try {
            await walletService.refundFunds(
              original.patientId,
              original.clinicId,
              share,
              original.id,
              `Partial reversal (${pct}%) of ${original.invoiceNumber} by Credit Note ${newCreditNoteInvoiceNumber}. ${reason}`,
              createdBy,
            );
          } catch (walletError) {
            console.error(
              `Credit Note ${newCreditNoteInvoiceNumber} filed but the NPR ${share} wallet refund failed for patient ${original.patientId}:`,
              walletError,
            );
          }
        }
      }

      return newCreditNoteId;
    } catch (error) {
      console.error("Error issuing partial credit note:", error);

      return null;
    }
  },

  /**
   * Issue a credit note covering only a hand-picked SUBSET of an invoice's
   * items — and, for a line with quantity > 1, fewer than its full quantity
   * — rather than issueCreditNote's always-100% reversal. See
   * buildItemizedCreditNoteSkeleton for how totals are recomputed from just
   * the selected lines.
   *
   * Same one-shot `hasCreditNote` gate as issueCreditNote: staff pick the
   * full set of items/quantities being returned in this single event: a
   * second credit note (full or itemized) against the same invoice is still
   * refused.
   */
  async issueItemizedCreditNote(
    originalBillingId: string,
    selection: ItemSelectionEntry[],
    reason: string,
    createdBy: string,
    /**
     * How the reversed amount is actually being given back (cash, card,
     * wallet, other) — pure reporting metadata, never sent to IRD/CBMS (see
     * billingLifecycleCore.creditNoteDocumentTail). Omit when the original
     * was never paid; there's nothing to refund.
     */
    refundMethod?: string,
  ): Promise<string> {
    try {
      if (!selection || selection.length === 0) {
        throw new Error("Select at least one item to credit.");
      }

      const original = await this.getBillingById(originalBillingId);

      if (!original) throw new Error("Original billing record not found");

      if (!original.irdSynced) {
        throw new Error("Can only issue Credit Notes for IRD-synced invoices.");
      }

      if (original.hasCreditNote) {
        throw new Error(
          "A Credit Note has already been issued for this invoice.",
        );
      }

      const validItemIds = new Set(original.items.map((item) => item.id));

      for (const entry of selection) {
        if (!validItemIds.has(entry.itemId)) {
          throw new Error(`Item ${entry.itemId} is not on this invoice.`);
        }
        if (!(entry.quantity > 0)) {
          throw new Error(
            "Each selected item needs a return quantity greater than 0.",
          );
        }
      }

      const pricing = {
        discountType: original.discountType,
        discountValue: original.discountValue,
        defaultTaxPercentage: original.taxPercentage,
      };

      // How much of what was already paid came from somewhere other than
      // the wallet — the wallet-funded share is refunded automatically
      // below (and excluded from Cash Collection by cashLedgerCore); this
      // is the part a refundMethod answer (cash/card/other) actually
      // covers. Computed here, before the ratio below exists, since it
      // only needs the ORIGINAL invoice.
      const nonWalletPaidAmount = Math.max(
        0,
        (original.paidAmount || 0) - walletRefundableAmount(original),
      );

      // calculateMixedTaxBreakdown is a strict superset of
      // calculateTaxBreakdown (identical result when no item sets
      // priceIsTaxInclusive) — safe to use unconditionally here rather than
      // branching on whether the SELECTION happens to include medicine.
      const creditNoteData = buildItemizedCreditNoteSkeleton(
        original,
        selection,
        pricing,
        calculateMixedTaxBreakdown,
        { reason, createdBy, refundMethod, nonWalletPaidAmount },
      );

      // Same stock-restoring detour as issueCreditNote, but decided from the
      // SELECTION rather than the original's full item set — a selection
      // containing only a lab test needs no stock transaction even if the
      // original invoice also had medicine on it elsewhere. Checked against
      // the original's (positive) items for the selected ids, before
      // buildItemizedCreditNoteSkeleton negates them — hasDispensableLines
      // deliberately reads a negated line as "not a dispense".
      const selectedOriginalItems = original.items.filter((item) =>
        selection.some((entry) => entry.itemId === item.id),
      );
      const reversesStock = hasDispensableLines(selectedOriginalItems);

      // Claims BEFORE the irreversible stock-restore/IRD-filing step below
      // — see claimCreditNoteIntent's own doc comment.
      await claimCreditNoteIntent(original.id);

      let newCreditNoteId: string;
      let newCreditNoteInvoiceNumber: string;

      try {
        const result = reversesStock
          ? await createDispensingCreditNote(original, creditNoteData, {
              reason,
              createdBy,
            })
          : await this.createBilling(creditNoteData);

        newCreditNoteId = result.id;
        newCreditNoteInvoiceNumber = result.invoiceNumber;
      } catch (creationError) {
        await releaseCreditNoteIntent(original.id);
        throw creationError;
      }

      // Same atomic claim as issueCreditNote — see claimCreditNoteSlot's
      // doc comment.
      await claimCreditNoteSlot(
        original.id,
        original.invoiceNumber,
        newCreditNoteId,
        `Reversed by Credit Note ${newCreditNoteInvoiceNumber} on ${new Date().toLocaleDateString()}`,
      );

      // What fraction of the WHOLE invoice this credit note represents —
      // used for referral/staff commissions (no per-line grouping to
      // refine against) and the wallet refund. Doctor/expert commissions
      // get their OWN exact ratio instead, see reverseGroupedCommissionsForBilling.
      const invoiceRatio =
        original.totalAmount > 0
          ? Math.min(
              1,
              Math.abs(creditNoteData.totalAmount) / original.totalAmount,
            )
          : 0;

      await reverseGroupedCommissionsForBilling(
        original,
        selection,
        invoiceRatio,
      );

      if (original.patientId) {
        const share =
          Math.round(walletRefundableAmount(original) * invoiceRatio * 100) /
          100;

        if (share > 0) {
          try {
            await walletService.refundFunds(
              original.patientId,
              original.clinicId,
              share,
              original.id,
              reason,
              createdBy,
            );
          } catch (walletError) {
            console.error(
              `Credit Note ${newCreditNoteInvoiceNumber} filed but the NPR ${share} wallet refund failed for patient ${original.patientId}:`,
              walletError,
            );
          }
        }
      }

      return newCreditNoteId;
    } catch (error) {
      console.error("Error issuing itemized credit note:", error);
      throw error;
    }
  },

  /**
   * Get enabled payment methods for a clinic
   */
  async getEnabledPaymentMethods(clinicId: string): Promise<PaymentMethod[]> {
    try {
      const settings = await this.getBillingSettings(clinicId);

      if (!settings) {
        return [];
      }

      // Initialize paymentMethods if it doesn't exist or is not an array
      const currentPaymentMethods = Array.isArray(settings.paymentMethods)
        ? settings.paymentMethods
        : [];

      return currentPaymentMethods.filter((method) => method.isEnabled);
    } catch (error) {
      console.error("Error getting enabled payment methods:", error);

      return [];
    }
  },
};
