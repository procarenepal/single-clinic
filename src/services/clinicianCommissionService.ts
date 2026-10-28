import {
  collection,
  getDocs,
  doc,
  query,
  where,
  Timestamp,
  increment,
  runTransaction,
} from "firebase/firestore";

import { auth, db } from "@/config/firebase";
import { AppointmentBilling } from "@/types/models";
import {
  buildClawbackRecord,
  cancellationCounterDeltas,
  partialReversalPlan,
} from "./core/commissionClawbackCore";
import { applyCommissionPayment } from "./core/commissionPaymentCore";
import {
  commissionDocId,
  registrationAnchorId,
} from "./core/commissionIdempotencyCore";
// Static, not the dynamic-import-per-call-site pattern used elsewhere in
// this codebase: createCommissionGrouped fires several of these audit calls
// concurrently (one per clinician, inside a Promise.all), and concurrent
// first-time dynamic imports of the same specifier raced Vitest's module
// mock resolution — one call's import got the mock, the other didn't,
// silently hitting the real Firestore write. No circular-import risk here;
// auditLogService imports nothing that reaches back to commission services.
import { auditLogService } from "./auditLogService";

/**
 * Shared core behind doctorCommissionService / expertCommissionService.
 * Doctor and expert commissions are ~90% identical logic that only differs
 * in field names (doctorId/doctorName/appointmentDate vs
 * expertId/expertName/date) and which Firestore collections they read/write.
 * This core operates on a generic shape and a per-entity-type config; the
 * two thin wrapper services translate to/from their own public field names
 * at the boundary, so every existing call site and stored Firestore document
 * shape is completely unaffected by this refactor.
 */

export interface ClinicianCommissionConfig {
  entityType: "doctor" | "expert";
  collectionName: string; // "doctorCommissions" | "expertCommissions"
  entityCollection: string; // "doctors" | "experts"
  idField: string; // "doctorId" | "expertId" — the field name stored on the Firestore doc
  nameField: string; // "doctorName" | "expertName"
  dateField: string; // "appointmentDate" | "date"
}

export interface GenericCommissionRecord {
  id: string;
  entityId: string;
  entityName: string;
  clinicId: string;
  branchId: string;
  billingId: string;
  billingType: string;
  invoiceNumber: string;
  serviceDate: Date;
  patientId: string;
  patientName: string;
  serviceNames: string[];
  totalInvoiceAmount: number;
  commissionPercentage: number;
  commissionAmount: number;
  status: "pending" | "paid" | "cancelled";
  paidDate?: Date;
  paidAmount?: number;
  paymentMethod?: string;
  paymentReference?: string;
  paymentNotes?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  paidBy?: string;
  clawbackOf?: string;
  clawbackReason?: string;
}

function fromDoc(
  config: ClinicianCommissionConfig,
  id: string,
  data: any,
): GenericCommissionRecord {
  return {
    id,
    entityId: data[config.idField],
    entityName: data[config.nameField],
    clinicId: data.clinicId,
    branchId: data.branchId,
    billingId: data.billingId,
    billingType: data.billingType,
    invoiceNumber: data.invoiceNumber,
    serviceDate: data[config.dateField]?.toDate?.() || new Date(),
    patientId: data.patientId,
    patientName: data.patientName,
    serviceNames: data.serviceNames || [],
    totalInvoiceAmount: data.totalInvoiceAmount,
    commissionPercentage: data.commissionPercentage,
    commissionAmount: data.commissionAmount,
    status: data.status,
    paidDate: data.paidDate?.toDate?.(),
    paidAmount: data.paidAmount,
    paymentMethod: data.paymentMethod,
    paymentReference: data.paymentReference,
    paymentNotes: data.paymentNotes,
    createdAt: data.createdAt?.toDate?.() || new Date(),
    updatedAt: data.updatedAt?.toDate?.() || new Date(),
    createdBy: data.createdBy,
    paidBy: data.paidBy,
    clawbackOf: data.clawbackOf,
    clawbackReason: data.clawbackReason,
  };
}

/**
 * Group an invoice's items by clinician and create one commission record per
 * clinician group — the "auto-group-all-items" variant used by both
 * doctorCommissionService.createCommission and
 * expertCommissionService.createCommissionsFromBilling.
 */
export async function createCommissionGrouped(
  config: ClinicianCommissionConfig,
  billing: AppointmentBilling,
  defaultCommissionPercent: number,
  createdBy: string,
  // Set to "referral" when this call is a referral bonus rather than a
  // treating commission — see commissionDocId's doc comment. Omitted (the
  // overwhelmingly common, treating-commission case) preserves the
  // original id shape exactly.
  idKind?: string,
): Promise<string[]> {
  try {
    const groups: Record<string, { name: string; items: typeof billing.items }> = {};

    billing.items.forEach((item) => {
      const eId = item.doctorId || billing.doctorId;
      const eName = item.doctorName || billing.doctorName;

      if (!groups[eId]) {
        groups[eId] = { name: eName, items: [] };
      }
      groups[eId].items.push(item);
    });

    const promises = Object.entries(groups).map(async ([entityId, group]) => {
      let groupSubtotal = 0;
      const rawCommissionAmount = group.items.reduce((total, item) => {
        if (item.calculateCommission === false) {
          return total;
        }

        const percentage =
          typeof item.commission === "number" && item.commission >= 0
            ? item.commission
            : defaultCommissionPercent;

        const totalItemAmounts = (billing.subtotal || 1) - (billing.itemDiscountAmount || 0);
        const validTotal = totalItemAmounts > 0 ? totalItemAmounts : 1;
        const mainDiscount = billing.mainDiscountAmount || 0;
        const discountRatio = (validTotal - mainDiscount) / validTotal;
        const effectiveItemAmount = item.amount * discountRatio;

        groupSubtotal += effectiveItemAmount;

        if (!percentage || percentage <= 0) {
          return total;
        }

        return total + (effectiveItemAmount * percentage) / 100;
      }, 0);

      const groupCommissionAmount = Math.round(rawCommissionAmount * 100) / 100;
      groupSubtotal = Math.round(groupSubtotal * 100) / 100;

      if (groupCommissionAmount <= 0) return null;

      const effectivePercentage =
        groupSubtotal > 0
          ? (groupCommissionAmount / groupSubtotal) * 100
          : defaultCommissionPercent;

      const now = new Date();
      const commissionData: Record<string, any> = {
        [config.idField]: entityId,
        [config.nameField]: group.name,
        clinicId: billing.clinicId,
        branchId: billing.branchId || "",
        billingId: billing.id,
        billingType: "appointment",
        invoiceNumber: billing.invoiceNumber || "",
        [config.dateField]: Timestamp.fromDate(billing.invoiceDate),
        patientId: billing.patientId || "",
        patientName: billing.patientName || "Unknown",
        serviceNames: group.items
          .filter((i) => i.calculateCommission !== false)
          .map((item) => item.appointmentTypeName),
        totalInvoiceAmount: groupSubtotal,
        commissionPercentage: effectivePercentage,
        commissionAmount: groupCommissionAmount,
        status: "pending",
        createdAt: Timestamp.fromDate(now),
        updatedAt: Timestamp.fromDate(now),
        createdBy,
      };

      // A deterministic id — not addDoc's auto-generated one — turns "does
      // one already exist" into a single get-by-id inside the transaction
      // below, which Firestore's optimistic concurrency control makes
      // race-proof: two concurrent calls for the same billing+clinician can
      // no longer both see "nothing yet" and both write.
      const docId = commissionDocId(billing.id, entityId, idKind);
      const docRef = doc(db, config.collectionName, docId);
      const entityRef = doc(db, config.entityCollection, entityId);
      let created = false;

      await runTransaction(db, async (transaction) => {
        const existing = await transaction.get(docRef);

        if (existing.exists()) {
          console.warn(
            `Commission already exists for ${config.entityType} ${entityId} on billing ID ${billing.id}. Skipping.`,
          );

          return;
        }

        transaction.set(docRef, commissionData);
        transaction.update(entityRef, {
          totalCommissionEarned: increment(groupCommissionAmount),
          totalCommissionBalance: increment(groupCommissionAmount),
          updatedAt: Timestamp.now(),
        });
        created = true;
      });

      if (created) {
        await auditLogService.logCommissionEvent({
          performedBy: createdBy,
          clinicId: billing.clinicId,
          branchId: billing.branchId,
          commissionId: docId,
          clinicianType: config.entityType,
          clinicianId: entityId,
          clinicianName: group.name,
          action: "created",
          amount: groupCommissionAmount,
          billingId: billing.id,
        });
      }

      return created ? docId : null;
    });

    const results = await Promise.all(promises);

    return results.filter((r): r is string => r !== null);
  } catch (error) {
    console.error(`Error creating ${config.entityType} commission:`, error);
    throw error;
  }
}

/**
 * Create a single commission for one clinician, computed only over a
 * caller-supplied, already-filtered subset of the invoice's items (e.g. a
 * referral bonus that must exclude the referrer's own treating items) — the
 * "pre-filtered-subset" variant, currently used by
 * expertCommissionService.createCommission only.
 */
export async function createCommissionFromItems(
  config: ClinicianCommissionConfig,
  entityId: string,
  entityName: string,
  billing: AppointmentBilling,
  commissionPercent: number,
  createdBy: string,
  idKind?: string,
): Promise<string | null> {
  try {
    const totalItemAmounts = (billing.subtotal || 1) - (billing.itemDiscountAmount || 0);
    const validTotal = totalItemAmounts > 0 ? totalItemAmounts : 1;
    const mainDiscount = billing.mainDiscountAmount || 0;
    const discountRatio = (validTotal - mainDiscount) / validTotal;
    const effectiveBase = (billing.items || []).reduce(
      (sum, item: any) =>
        item.calculateCommission === false ? sum : sum + item.amount * discountRatio,
      0,
    );
    const commissionAmount = (Math.max(effectiveBase, 0) * commissionPercent) / 100;

    const now = new Date();
    const commissionData: Record<string, any> = {
      [config.idField]: entityId,
      [config.nameField]: entityName,
      clinicId: billing.clinicId,
      branchId: billing.branchId,
      billingId: billing.id,
      billingType: "appointment",
      invoiceNumber: billing.invoiceNumber,
      [config.dateField]: Timestamp.fromDate(billing.invoiceDate),
      patientId: billing.patientId || "",
      patientName: billing.patientName,
      serviceNames: billing.items
        .filter((item: any) => item.calculateCommission !== false)
        .map((item) => item.appointmentTypeName),
      totalInvoiceAmount: effectiveBase,
      commissionPercentage: commissionPercent,
      commissionAmount,
      status: "pending",
      createdAt: Timestamp.fromDate(now),
      updatedAt: Timestamp.fromDate(now),
      createdBy,
    };

    const docId = commissionDocId(billing.id, entityId, idKind);
    const docRef = doc(db, config.collectionName, docId);
    const entityRef = doc(db, config.entityCollection, entityId);
    let created = false;

    await runTransaction(db, async (transaction) => {
      const existing = await transaction.get(docRef);

      if (existing.exists()) {
        console.warn(
          `Commission already exists for ${config.entityType} ${entityId} on billing ID ${billing.id}. Skipping.`,
        );

        return;
      }

      transaction.set(docRef, commissionData);
      transaction.update(entityRef, {
        totalCommissionEarned: increment(commissionAmount),
        totalCommissionBalance: increment(commissionAmount),
        updatedAt: Timestamp.now(),
      });
      created = true;
    });

    if (created) {
      await auditLogService.logCommissionEvent({
        performedBy: createdBy,
        clinicId: billing.clinicId,
        branchId: billing.branchId,
        commissionId: docId,
        clinicianType: config.entityType,
        clinicianId: entityId,
        clinicianName: entityName,
        action: "created",
        amount: commissionAmount,
        billingId: billing.id,
      });
    }

    return created ? docId : null;
  } catch (error) {
    console.error(`Error creating ${config.entityType} commission:`, error);
    throw error;
  }
}

/** Registration-time commission, created before any full billing record exists. */
export async function createRegistrationCommission(
  config: ClinicianCommissionConfig,
  entityId: string,
  entityName: string,
  clinicId: string,
  patientId: string,
  patientName: string,
  appointmentTypeName: string,
  totalAmount: number,
  commissionAmount: number,
  commissionPercentage: number,
  createdBy: string,
): Promise<string | null> {
  try {
    if (commissionAmount <= 0) return null;

    // No real invoice exists yet at registration time, so there is no
    // billingId to key off of — the patientId (minted once, right before
    // this runs) is the stable anchor instead. Previously this was
    // `reg_${Date.now()}`, generated fresh on every call with no duplicate
    // guard at all: a retried or double-submitted registration created two
    // full commission payouts for the same referral.
    const anchorId = registrationAnchorId(patientId);
    const now = new Date();
    const commissionData: Record<string, any> = {
      [config.idField]: entityId,
      [config.nameField]: entityName,
      clinicId,
      branchId: clinicId,
      billingId: anchorId,
      billingType: "appointment",
      invoiceNumber: "REG-COMM",
      [config.dateField]: Timestamp.fromDate(now),
      patientId,
      patientName,
      serviceNames: [appointmentTypeName],
      totalInvoiceAmount: totalAmount,
      commissionPercentage,
      commissionAmount,
      status: "pending",
      createdAt: Timestamp.fromDate(now),
      updatedAt: Timestamp.fromDate(now),
      createdBy,
    };

    const docId = commissionDocId(anchorId, entityId);
    const docRef = doc(db, config.collectionName, docId);
    const entityRef = doc(db, config.entityCollection, entityId);
    let created = false;

    await runTransaction(db, async (transaction) => {
      const existing = await transaction.get(docRef);

      if (existing.exists()) {
        console.warn(
          `Registration commission already exists for ${config.entityType} ${entityId} / patient ${patientId}. Skipping.`,
        );

        return;
      }

      transaction.set(docRef, commissionData);
      transaction.update(entityRef, {
        totalCommissionEarned: increment(commissionAmount),
        totalCommissionBalance: increment(commissionAmount),
        updatedAt: Timestamp.now(),
      });
      created = true;
    });

    if (created) {
      await auditLogService.logCommissionEvent({
        performedBy: createdBy,
        clinicId,
        branchId: clinicId,
        commissionId: docId,
        clinicianType: config.entityType,
        clinicianId: entityId,
        clinicianName: entityName,
        action: "created",
        amount: commissionAmount,
        billingId: anchorId,
      });
    }

    return created ? docId : null;
  } catch (error) {
    console.error(`Error creating registration ${config.entityType} commission:`, error);
    throw error;
  }
}

/** All commissions for one clinician, newest first — sorted in-memory so no composite index is required. */
export async function getCommissionsByEntity(
  config: ClinicianCommissionConfig,
  entityId: string,
  clinicId: string,
): Promise<GenericCommissionRecord[]> {
  try {
    const q = query(
      collection(db, config.collectionName),
      where(config.idField, "==", entityId),
      where("clinicId", "==", clinicId),
    );

    const querySnapshot = await getDocs(q);

    const records = querySnapshot.docs.map((d) => fromDoc(config, d.id, d.data()));

    return records.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  } catch (error) {
    console.error(`Error getting commissions by ${config.entityType}:`, error);
    return [];
  }
}

/** Pay down a commission; race-safe against concurrent partial payments via a transaction. */
export async function payCommission(
  config: ClinicianCommissionConfig,
  commissionId: string,
  paidAmount: number,
  paymentMethod: string,
  paymentReference?: string,
  paymentNotes?: string,
  paidBy?: string,
): Promise<void> {
  try {
    const docRef = doc(db, config.collectionName, commissionId);
    let committed: Record<string, any> | null = null;

    await runTransaction(db, async (transaction) => {
      const commissionDoc = await transaction.get(docRef);

      if (!commissionDoc.exists()) {
        throw new Error("Commission record not found");
      }

      const data = commissionDoc.data();

      if (data.status === "cancelled") {
        throw new Error("This commission has been cancelled.");
      }

      // Handles both directions: an ordinary payout, and recovering a
      // clawback (negative commission) in cash or by netting it against
      // the next payout. See commissionPaymentCore.
      const applied = applyCommissionPayment(
        { commissionAmount: data.commissionAmount, paidAmount: data.paidAmount },
        paidAmount,
      );

      const updateData: any = {
        paidAmount: applied.paidAmount,
        paymentMethod,
        paidDate: Timestamp.fromDate(new Date()),
        updatedAt: Timestamp.fromDate(new Date()),
        status: applied.status,
      };

      if (paymentReference !== undefined) updateData.paymentReference = paymentReference;
      if (paymentNotes !== undefined) updateData.paymentNotes = paymentNotes;
      if (paidBy !== undefined) updateData.paidBy = paidBy;

      transaction.update(docRef, updateData);

      const entityRef = doc(db, config.entityCollection, data[config.idField]);

      transaction.update(entityRef, {
        totalCommissionBalance: increment(applied.balanceDelta),
        updatedAt: Timestamp.now(),
      });
      committed = data;
    });

    await auditLogService.logCommissionEvent({
      performedBy: paidBy || auth.currentUser?.uid || "system",
      clinicId: committed?.clinicId,
      branchId: committed?.branchId,
      commissionId,
      clinicianType: config.entityType,
      clinicianId: committed?.[config.idField],
      clinicianName: committed?.[config.nameField],
      action: "paid",
      amount: paidAmount,
      billingId: committed?.billingId,
    });
  } catch (error) {
    console.error(`Error paying ${config.entityType} commission:`, error);
    throw error;
  }
}

/**
 * Set a commission's status, reverting the clinician's balances if
 * cancelling. The counter adjustment, the status update, and (if anything
 * had been paid out) the clawback record are all one Firestore transaction
 * — previously three separate writes, so a failure partway through (e.g.
 * the clawback `addDoc`, which used to be wrapped in its own try/catch and
 * swallowed) could leave the clinician's counter permanently decremented
 * with no corresponding record change, or a cancelled commission with no
 * clawback ever recorded for money already paid out. Atomicity means a
 * failure now rolls back everything, leaving nothing to reconcile by hand,
 * instead of silently diverging; the caller can simply retry.
 */
export async function updateCommissionStatus(
  config: ClinicianCommissionConfig,
  commissionId: string,
  status: "pending" | "paid" | "cancelled",
): Promise<void> {
  try {
    const docRef = doc(db, config.collectionName, commissionId);
    let committed: { data: Record<string, any>; cancelling: boolean } | null =
      null;

    await runTransaction(db, async (transaction) => {
      const commissionDoc = await transaction.get(docRef);

      if (!commissionDoc.exists()) {
        throw new Error("Commission not found");
      }

      const data = commissionDoc.data();
      const cancelling = status === "cancelled" && data.status !== "cancelled";

      if (cancelling) {
        const delta = cancellationCounterDeltas(data);
        const entityRef = doc(db, config.entityCollection, data[config.idField]);

        // Balance drops by the WHOLE amount: the unpaid part is no longer
        // owed, and the paid part is now owed back (carried by the clawback
        // below). Dropping it only by the unpaid part left a paid-then-
        // cancelled commission looking square.
        transaction.update(entityRef, {
          totalCommissionEarned: increment(delta.earned),
          totalCommissionBalance: increment(delta.balance),
          updatedAt: Timestamp.now(),
        });
      }

      transaction.update(docRef, {
        status,
        updatedAt: Timestamp.fromDate(new Date()),
      });

      // Money that already left the clinic is owed back. Record that as a
      // negative pending commission naming this one, so the next payout
      // nets it.
      if (cancelling) {
        const now = new Date();
        const clawback = buildClawbackRecord(
          data,
          commissionId,
          auth.currentUser?.uid || "system",
          now,
        );

        if (clawback) {
          const clawbackRef = doc(collection(db, config.collectionName));

          transaction.set(clawbackRef, {
            ...clawback,
            createdAt: Timestamp.fromDate(now),
            updatedAt: Timestamp.fromDate(now),
          });
        }
      }

      committed = { data, cancelling };
    });

    if (!committed) return;

    const { data, cancelling } = committed as {
      data: Record<string, any>;
      cancelling: boolean;
    };

    if (cancelling) {
      await auditLogService.logCommissionEvent({
        performedBy: auth.currentUser?.uid || "system",
        clinicId: data.clinicId,
        branchId: data.branchId,
        commissionId,
        clinicianType: config.entityType,
        clinicianId: data[config.idField],
        clinicianName: data[config.nameField],
        action: "cancelled",
        amount: data.commissionAmount,
        billingId: data.billingId,
      });
    }
  } catch (error) {
    console.error(`Error updating ${config.entityType} commission status:`, error);
    throw error;
  }
}

/**
 * Proportionally reduce a still-pending commission (e.g. a partial package
 * refund), never clawing back an already-paid portion. One transaction for
 * the counter adjustment, the record update, and any clawback — see
 * updateCommissionStatus's doc comment for why this used to be three
 * separate writes and the correctness gap that closes.
 */
export async function reduceCommissionAmount(
  config: ClinicianCommissionConfig,
  commissionId: string,
  reduceByAmount: number,
): Promise<void> {
  if (reduceByAmount <= 0) return;
  try {
    const docRef = doc(db, config.collectionName, commissionId);
    let committed: { data: Record<string, any> } | null = null;

    await runTransaction(db, async (transaction) => {
      const commissionDoc = await transaction.get(docRef);

      if (!commissionDoc.exists()) {
        throw new Error("Commission not found");
      }

      const data = commissionDoc.data();

      if (data.status === "cancelled") return;

      const plan = partialReversalPlan(data, reduceByAmount);

      if (!plan) return;

      const entityRef = doc(db, config.entityCollection, data[config.idField]);

      transaction.update(entityRef, {
        totalCommissionEarned: increment(plan.earnedDelta),
        totalCommissionBalance: increment(plan.balanceDelta),
        updatedAt: Timestamp.now(),
      });

      // The paid share of the reversed part moves onto the clawback below,
      // so a later full cancel cannot claw it back a second time.
      transaction.update(docRef, {
        commissionAmount: plan.newCommissionAmount,
        paidAmount: plan.newPaidAmount,
        status: plan.newStatus,
        updatedAt: Timestamp.fromDate(new Date()),
      });

      // The reversed share that had already been paid out is owed back.
      if (plan.overpaid > 0) {
        const now = new Date();
        const clawback = buildClawbackRecord(
          data,
          commissionId,
          auth.currentUser?.uid || "system",
          now,
          "Invoice partially reversed after this commission was paid out",
          plan.overpaid,
        );

        if (clawback) {
          const clawbackRef = doc(collection(db, config.collectionName));

          transaction.set(clawbackRef, {
            ...clawback,
            createdAt: Timestamp.fromDate(now),
            updatedAt: Timestamp.fromDate(now),
          });
        }
      }

      committed = { data };
    });

    if (!committed) return;

    const { data } = committed as { data: Record<string, any> };

    await auditLogService.logCommissionEvent({
      performedBy: auth.currentUser?.uid || "system",
      clinicId: data.clinicId,
      branchId: data.branchId,
      commissionId,
      clinicianType: config.entityType,
      clinicianId: data[config.idField],
      clinicianName: data[config.nameField],
      action: "clawed_back",
      amount: reduceByAmount,
      billingId: data.billingId,
    });
  } catch (error) {
    console.error(`Error reducing ${config.entityType} commission amount:`, error);
    throw error;
  }
}

/** All commission docs produced by one billing (a billing can produce one per clinician group). */
export async function getCommissionsByBillingId(
  config: ClinicianCommissionConfig,
  billingId: string,
): Promise<GenericCommissionRecord[]> {
  try {
    const q = query(collection(db, config.collectionName), where("billingId", "==", billingId));

    const querySnapshot = await getDocs(q);

    return querySnapshot.docs.map((d) => fromDoc(config, d.id, d.data()));
  } catch (error) {
    console.error(`Error getting ${config.entityType} commissions by billing ID:`, error);
    return [];
  }
}
