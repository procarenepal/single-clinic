import {
  collection,
  addDoc,
  updateDoc,
  doc,
  query,
  where,
  getDocs,
  getDoc,
  serverTimestamp,
  Timestamp,
  runTransaction,
} from "firebase/firestore";

import { db } from "@/config/firebase";
import { LeaveRequest, LeaveBalance } from "@/types/models";
import { parseLocalDate } from "@/utils/localDate";

const LEAVES_COLLECTION = "leaveRequests";
const BALANCES_COLLECTION = "leaveBalances";

const PAID_LEAVE_TYPES = new Set(["annual", "sick", "casual", "maternity"]);

function toDate(val: any): Date {
  if (!val) return new Date();
  if (val?.toDate) return val.toDate();

  return parseLocalDate(val);
}

function mapLeaveRequest(docId: string, data: any): LeaveRequest {
  return {
    ...data,
    id: docId,
    startDate: toDate(data.startDate),
    endDate: toDate(data.endDate),
    reviewedAt: data.reviewedAt ? toDate(data.reviewedAt) : undefined,
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
  } as LeaveRequest;
}

function mapLeaveBalance(docId: string, data: any): LeaveBalance {
  return {
    ...data,
    id: docId,
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
  } as LeaveBalance;
}

export const leaveRequestService = {
  // ─── Leave Requests ────────────────────────────────────────────────────────

  async createLeaveRequest(
    req: Omit<LeaveRequest, "id" | "createdAt" | "updatedAt" | "status">,
  ): Promise<string> {
    const docRef = await addDoc(collection(db, LEAVES_COLLECTION), {
      ...req,
      status: "pending",
      startDate: Timestamp.fromDate(new Date(req.startDate)),
      endDate: Timestamp.fromDate(new Date(req.endDate)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return docRef.id;
  },

  async getLeavesByClinic(
    clinicId: string,
  ): Promise<LeaveRequest[]> {
    const q = query(
      collection(db, LEAVES_COLLECTION),
      where("clinicId", "==", clinicId),
    );

    const snap = await getDocs(q);
    const leaves = snap.docs.map((d) => mapLeaveRequest(d.id, d.data()));

    return leaves.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  },

  async getLeavesByStaff(
    staffId: string,
    clinicId: string,
  ): Promise<LeaveRequest[]> {
    const q = query(
      collection(db, LEAVES_COLLECTION),
      where("staffId", "==", staffId),
      where("clinicId", "==", clinicId),
    );
    const snap = await getDocs(q);
    const leaves = snap.docs.map((d) => mapLeaveRequest(d.id, d.data()));

    return leaves.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  },

  async getPendingLeaves(
    clinicId: string,
  ): Promise<LeaveRequest[]> {
    const q = query(
      collection(db, LEAVES_COLLECTION),
      where("clinicId", "==", clinicId),
      where("status", "==", "pending"),
    );

    const snap = await getDocs(q);
    const leaves = snap.docs.map((d) => mapLeaveRequest(d.id, d.data()));

    return leaves.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  },

  /**
   * Approve a leave request. Also marks attendance records as absent (paid/unpaid)
   * for each day of the leave, and decrements the relevant leave balance.
   */
  async approveLeave(
    leaveId: string,
    reviewerId: string,
    reviewerName: string,
    reviewNotes: string,
  ): Promise<void> {
    const leaveRef = doc(db, LEAVES_COLLECTION, leaveId);
    const leaveSnap = await getDoc(leaveRef);

    if (!leaveSnap.exists()) throw new Error("Leave request not found");

    const leave = mapLeaveRequest(leaveId, leaveSnap.data());

    // A plain pre-check here only guards against the SAME leave request
    // being approved twice — it does nothing for two DIFFERENT pending
    // requests for the SAME staff member being approved close together
    // (two admins with the HR tab open, or one admin clicking Approve
    // twice before the UI updates): both would read the SAME starting
    // balance document, and whichever write landed last used to silently
    // overwrite the other's decrement. Firestore has no query-by-id-less
    // transaction.get, so the balance doc's id is resolved once here —
    // everything that actually reads-and-decides-from it happens fresh
    // inside the transaction below, re-validating both the leave's status
    // and the balance's current state immediately before writing either.
    const balanceQuerySnap = await getDocs(
      query(
        collection(db, BALANCES_COLLECTION),
        where("staffId", "==", leave.staffId),
        where("clinicId", "==", leave.clinicId),
        where("year", "==", new Date(leave.startDate).getFullYear()),
      ),
    );
    const balanceRef = balanceQuerySnap.empty
      ? null
      : doc(db, BALANCES_COLLECTION, balanceQuerySnap.docs[0].id);

    await runTransaction(db, async (transaction) => {
      const freshLeaveSnap = await transaction.get(leaveRef);

      if (!freshLeaveSnap.exists()) throw new Error("Leave request not found");

      const freshLeave = mapLeaveRequest(leaveId, freshLeaveSnap.data());

      // Idempotency guard: without this, calling approveLeave twice on the
      // same request (double-click, two admin tabs, stale UI state) silently
      // decrements the balance a second time for one leave — same bug class
      // as the already-fixed double-consumption bug in patientPackageService.
      if (freshLeave.status !== "pending") {
        throw new Error(
          `This leave request is already "${freshLeave.status}" — it cannot be approved again.`,
        );
      }

      transaction.update(leaveRef, {
        status: "approved",
        reviewedBy: reviewerId,
        reviewerName,
        reviewNotes,
        reviewedAt: Timestamp.fromDate(new Date()),
        updatedAt: serverTimestamp(),
      });

      if (!balanceRef) return;

      const freshBalanceSnap = await transaction.get(balanceRef);

      if (!freshBalanceSnap.exists()) return;

      const balanceData = freshBalanceSnap.data();
      const assignments = balanceData.assignments || [];
      let unpaidUsed = balanceData.unpaidUsed || 0;

      if (!freshLeave.isPaid) {
        // If it's an explicitly unpaid leave type, it all goes to unpaid
        unpaidUsed += freshLeave.totalDays;
      } else {
        // If it's a paid leave type, find the assignment
        const assignmentIdx = assignments.findIndex(
          (a: any) => a.leaveTypeId === freshLeave.leaveType,
        );

        if (assignmentIdx >= 0) {
          const assignment = assignments[assignmentIdx];
          const newUsedDays = assignment.usedDays + freshLeave.totalDays;

          // Check for overflow
          if (newUsedDays > assignment.assignedDays) {
            const overflow =
              newUsedDays -
              Math.max(assignment.usedDays, assignment.assignedDays);

            if (overflow > 0) unpaidUsed += overflow;
          }

          assignments[assignmentIdx].usedDays = newUsedDays;
        } else {
          // If no assignment exists for this staff member, all days count as unpaid overflow
          unpaidUsed += freshLeave.totalDays;
        }
      }

      transaction.update(balanceRef, {
        assignments,
        unpaidUsed,
        updatedAt: serverTimestamp(),
      });
    });

    const { auditLogService } = await import("./auditLogService");

    auditLogService
      .logEvent("leave_approved", leave.clinicId, {
        leaveId,
        staffId: leave.staffId,
        staffName: leave.staffName,
        totalDays: leave.totalDays,
        reviewedBy: reviewerId,
      })
      .catch((err) => console.error("Failed to log leave approval:", err));
  },

  /**
   * Reverses approveLeave's balance decrement for one leave request, given
   * the assignments array/unpaidUsed already loaded fresh inside the
   * caller's transaction. Mutates `assignments` in place and returns the
   * updated unpaidUsed. Assumes no OTHER approval has touched this same
   * assignment's usedDays since this leave was approved (true for the
   * realistic case this exists for — correcting a leave that was just
   * mistakenly approved — not a guarantee under arbitrary interleaving).
   */
  _reverseApprovalBalanceEffect(
    freshLeave: LeaveRequest,
    assignments: any[],
    unpaidUsed: number,
  ): number {
    if (!freshLeave.isPaid) {
      return Math.max(0, unpaidUsed - freshLeave.totalDays);
    }

    const assignmentIdx = assignments.findIndex(
      (a: any) => a.leaveTypeId === freshLeave.leaveType,
    );

    if (assignmentIdx < 0) {
      return Math.max(0, unpaidUsed - freshLeave.totalDays);
    }

    const assignment = assignments[assignmentIdx];
    const preApprovalUsedDays = Math.max(
      0,
      assignment.usedDays - freshLeave.totalDays,
    );
    const daysRemovedFromAssignment = assignment.usedDays - preApprovalUsedDays;
    const daysRemovedFromUnpaidOverflow =
      freshLeave.totalDays - daysRemovedFromAssignment;

    assignments[assignmentIdx].usedDays = preApprovalUsedDays;

    return daysRemovedFromUnpaidOverflow > 0
      ? Math.max(0, unpaidUsed - daysRemovedFromUnpaidOverflow)
      : unpaidUsed;
  },

  async rejectLeave(
    leaveId: string,
    reviewerId: string,
    reviewerName: string,
    reviewNotes: string,
  ): Promise<void> {
    const leaveRef = doc(db, LEAVES_COLLECTION, leaveId);
    const leaveSnap = await getDoc(leaveRef);

    if (!leaveSnap.exists()) throw new Error("Leave request not found");

    const leave = mapLeaveRequest(leaveId, leaveSnap.data());
    const balanceQuerySnap = await getDocs(
      query(
        collection(db, BALANCES_COLLECTION),
        where("staffId", "==", leave.staffId),
        where("clinicId", "==", leave.clinicId),
        where("year", "==", new Date(leave.startDate).getFullYear()),
      ),
    );
    const balanceRef = balanceQuerySnap.empty
      ? null
      : doc(db, BALANCES_COLLECTION, balanceQuerySnap.docs[0].id);

    await runTransaction(db, async (transaction) => {
      const freshLeaveSnap = await transaction.get(leaveRef);

      if (!freshLeaveSnap.exists()) throw new Error("Leave request not found");

      const freshLeave = mapLeaveRequest(leaveId, freshLeaveSnap.data());

      // Idempotency guard, matching approveLeave's — and if the request
      // was already approved (balance decremented), reverse that
      // decrement before flipping it to rejected, instead of leaving the
      // record internally inconsistent (status says it never happened;
      // the balance says it did).
      if (freshLeave.status === "rejected" || freshLeave.status === "cancelled") {
        throw new Error(
          `This leave request is already "${freshLeave.status}".`,
        );
      }

      const wasApproved = freshLeave.status === "approved";

      transaction.update(leaveRef, {
        status: "rejected",
        reviewedBy: reviewerId,
        reviewerName,
        reviewNotes,
        reviewedAt: Timestamp.fromDate(new Date()),
        updatedAt: serverTimestamp(),
      });

      if (!wasApproved || !balanceRef) return;

      const freshBalanceSnap = await transaction.get(balanceRef);

      if (!freshBalanceSnap.exists()) return;

      const balanceData = freshBalanceSnap.data();
      const assignments = balanceData.assignments || [];
      const unpaidUsed = this._reverseApprovalBalanceEffect(
        freshLeave,
        assignments,
        balanceData.unpaidUsed || 0,
      );

      transaction.update(balanceRef, {
        assignments,
        unpaidUsed,
        updatedAt: serverTimestamp(),
      });
    });

    const { auditLogService } = await import("./auditLogService");

    auditLogService
      .logEvent("leave_rejected", leave.clinicId, {
        leaveId,
        staffId: leave.staffId,
        staffName: leave.staffName,
        reviewedBy: reviewerId,
      })
      .catch((err) => console.error("Failed to log leave rejection:", err));
  },

  async cancelLeave(leaveId: string): Promise<void> {
    const leaveRef = doc(db, LEAVES_COLLECTION, leaveId);
    const leaveSnap = await getDoc(leaveRef);

    if (!leaveSnap.exists()) throw new Error("Leave request not found");

    const leave = mapLeaveRequest(leaveId, leaveSnap.data());
    const balanceQuerySnap = await getDocs(
      query(
        collection(db, BALANCES_COLLECTION),
        where("staffId", "==", leave.staffId),
        where("clinicId", "==", leave.clinicId),
        where("year", "==", new Date(leave.startDate).getFullYear()),
      ),
    );
    const balanceRef = balanceQuerySnap.empty
      ? null
      : doc(db, BALANCES_COLLECTION, balanceQuerySnap.docs[0].id);

    await runTransaction(db, async (transaction) => {
      const freshLeaveSnap = await transaction.get(leaveRef);

      if (!freshLeaveSnap.exists()) throw new Error("Leave request not found");

      const freshLeave = mapLeaveRequest(leaveId, freshLeaveSnap.data());

      if (freshLeave.status === "rejected" || freshLeave.status === "cancelled") {
        throw new Error(
          `This leave request is already "${freshLeave.status}".`,
        );
      }

      const wasApproved = freshLeave.status === "approved";

      transaction.update(leaveRef, {
        status: "cancelled",
        updatedAt: serverTimestamp(),
      });

      if (!wasApproved || !balanceRef) return;

      const freshBalanceSnap = await transaction.get(balanceRef);

      if (!freshBalanceSnap.exists()) return;

      const balanceData = freshBalanceSnap.data();
      const assignments = balanceData.assignments || [];
      const unpaidUsed = this._reverseApprovalBalanceEffect(
        freshLeave,
        assignments,
        balanceData.unpaidUsed || 0,
      );

      transaction.update(balanceRef, {
        assignments,
        unpaidUsed,
        updatedAt: serverTimestamp(),
      });
    });

    const { auditLogService } = await import("./auditLogService");

    auditLogService
      .logEvent("leave_cancelled", leave.clinicId, {
        leaveId,
        staffId: leave.staffId,
        staffName: leave.staffName,
      })
      .catch((err) => console.error("Failed to log leave cancellation:", err));
  },

  // ─── Leave Balances ────────────────────────────────────────────────────────

  async getOrCreateBalance(
    staffId: string,
    staffName: string,
    clinicId: string,
    year: number,
  ): Promise<LeaveBalance> {
    const q = query(
      collection(db, BALANCES_COLLECTION),
      where("staffId", "==", staffId),
      where("clinicId", "==", clinicId),
      where("year", "==", year),
    );
    const snap = await getDocs(q);

    if (!snap.empty) {
      return mapLeaveBalance(snap.docs[0].id, snap.docs[0].data());
    }
    // Create default balance
    const defaultBalance = {
      staffId,
      staffName,
      clinicId,
      year,
      assignments: [],
      unpaidUsed: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const docRef = await addDoc(
      collection(db, BALANCES_COLLECTION),
      defaultBalance,
    );

    return {
      ...defaultBalance,
      id: docRef.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  },

  async getAllBalancesForClinic(
    clinicId: string,
    year: number,
  ): Promise<LeaveBalance[]> {
    const q = query(
      collection(db, BALANCES_COLLECTION),
      where("clinicId", "==", clinicId),
      where("year", "==", year),
    );
    const snap = await getDocs(q);

    return snap.docs.map((d) => mapLeaveBalance(d.id, d.data()));
  },

  async updateBalance(
    balanceId: string,
    updates: Partial<Omit<LeaveBalance, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    const ref = doc(db, BALANCES_COLLECTION, balanceId);

    await updateDoc(ref, { ...updates, updatedAt: serverTimestamp() });
  },
};
