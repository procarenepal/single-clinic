import {
  collection,
  doc,
  getDocs,
  getDoc,
  addDoc,
  updateDoc,
  query,
  where,
  Timestamp,
  increment,
  arrayUnion,
  runTransaction,
} from "firebase/firestore";

import { db } from "../config/firebase";
import { PatientPackage } from "../types/models";
import { resolveClinicId } from "./currentClinic";
import { auditLogService } from "./auditLogService";

const PATIENT_PACKAGES_COLLECTION = "patientPackages";

// Thrown from inside consumeSession's transaction to signal "this
// appointment already consumed a ticket" — distinct from every other
// error the transaction can throw, which must still refund-and-rethrow.
// See consumeSession's in-transaction duplicate check for why this can't
// just be caught before the transaction starts.
const ALREADY_CONSUMED_SENTINEL = "ALREADY_CONSUMED_FOR_APPOINTMENT";

// Shared mapping/auto-expire logic between getPatientPackages (per-patient)
// and getPatientPackagesByClinic (clinic-wide) — kept in one place so the
// auto-expire persistence behavior can't drift between the two.
function mapPatientPackageDoc(docSnap: any): PatientPackage {
  const data = docSnap.data();
  const expiresAt = data.expiresAt?.toDate();
  let status = data.status;

  // Auto-expire if past validity date. Persisted back (fire-and-forget,
  // not awaited) so every other read path — getPatientPackageById,
  // consumeSession — sees the same "expired" status instead of a
  // stale "active" one that was only ever corrected here for display.
  if (status === "active" && expiresAt && new Date() > expiresAt) {
    status = "expired";
    updateDoc(docSnap.ref, { status: "expired" }).catch((err) =>
      console.error("Error persisting auto-expired package status:", err),
    );
  }

  return {
    id: docSnap.id,
    ...data,
    status,
    createdAt: data.createdAt?.toDate() || new Date(),
    updatedAt: data.updatedAt?.toDate() || new Date(),
    expiresAt,
    refundedAt: data.refundedAt?.toDate?.(),
    nextVisitDate: data.nextVisitDate?.toDate?.(),
    refundClaimedAt: data.refundClaimedAt?.toDate?.(),
    sessionHistory: data.sessionHistory?.map((h: any) => ({
      ...h,
      consumedAt:
        typeof h.consumedAt?.toDate === "function"
          ? h.consumedAt.toDate()
          : h.consumedAt
            ? new Date(h.consumedAt)
            : new Date(),
    })),
    sessions: data.sessions?.map((s: any) => ({
      ...s,
      consumedAt: s.consumedAt
        ? typeof s.consumedAt?.toDate === "function"
          ? s.consumedAt.toDate()
          : new Date(s.consumedAt)
        : undefined,
    })),
  } as PatientPackage;
}

export const patientPackageService = {
  /**
   * Get all active packages for a patient
   */
  async getPatientPackages(
    patientId: string,
    clinicId: string,
  ): Promise<PatientPackage[]> {
    try {
      const q = query(
        collection(db, PATIENT_PACKAGES_COLLECTION),
        where("patientId", "==", patientId),
        // Required for Firestore to authorise the read (see currentClinic.ts).
        where("clinicId", "==", resolveClinicId(clinicId)),
      );
      const snapshot = await getDocs(q);

      return snapshot.docs.map(mapPatientPackageDoc);
    } catch (error) {
      console.error("Error fetching patient packages:", error);
      throw error;
    }
  },

  /**
   * Get every patient package for a clinic (not scoped to one patient) —
   * used by the clinic-wide expiry report.
   */
  async getPatientPackagesByClinic(
    clinicId: string,
  ): Promise<PatientPackage[]> {
    try {
      const constraints = [where("clinicId", "==", clinicId)];

      const q = query(
        collection(db, PATIENT_PACKAGES_COLLECTION),
        ...constraints,
      );
      const snapshot = await getDocs(q);

      return snapshot.docs.map(mapPatientPackageDoc);
    } catch (error) {
      console.error("Error fetching patient packages by clinic:", error);
      throw error;
    }
  },

  /**
   * Get a single patient package by ID
   */
  async getPatientPackageById(id: string): Promise<PatientPackage | null> {
    try {
      const docRef = doc(db, PATIENT_PACKAGES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (!docSnap.exists()) return null;

      const data = docSnap.data();

      return {
        id: docSnap.id,
        ...data,
        createdAt: data.createdAt?.toDate() || new Date(),
        updatedAt: data.updatedAt?.toDate() || new Date(),
        expiresAt: data.expiresAt?.toDate(),
      } as PatientPackage;
    } catch (error) {
      console.error("Error fetching patient package by ID:", error);

      return null;
    }
  },

  /**
   * Create a new patient package tracking record
   */
  async createPatientPackage(
    pkgData: Omit<PatientPackage, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      // Dedup a retried package sale before minting a second tracker — a
      // slow network response + a legitimate retry of the sale submission
      // previously granted the patient a full second set of sessions for
      // one paid invoice. Only fires when the caller supplies billingId
      // (both real callers — SellPackageModal and Quick Intake's package
      // sale — intend exactly one package per invoice).
      if (pkgData.billingId) {
        const existingSnap = await getDocs(
          query(
            collection(db, PATIENT_PACKAGES_COLLECTION),
            where("billingId", "==", pkgData.billingId),
          ),
        );

        if (!existingSnap.empty) {
          return existingSnap.docs[0].id;
        }
      }

      const now = new Date();

      // Generate explicit session tickets if totalSessions is provided
      const sessions = pkgData.sessions || [];

      if (sessions.length === 0 && pkgData.totalSessions > 0) {
        for (let i = 1; i <= pkgData.totalSessions; i++) {
          sessions.push({
            sessionNumber: i,
            status: "pending",
          });
        }
      }

      const data = {
        ...pkgData,
        sessions,
        expiresAt: pkgData.expiresAt
          ? Timestamp.fromDate(pkgData.expiresAt)
          : null,
        createdAt: Timestamp.fromDate(now),
        updatedAt: Timestamp.fromDate(now),
      };

      const docRef = await addDoc(
        collection(db, PATIENT_PACKAGES_COLLECTION),
        data,
      );

      await auditLogService.logPackageSessionEvent({
        performedBy: pkgData.createdBy,
        clinicId: pkgData.clinicId,
        branchId: pkgData.branchId,
        packageId: docRef.id,
        packageName: pkgData.packageName,
        patientId: pkgData.patientId,
        action: "created",
        details: { totalSessions: pkgData.totalSessions },
      });

      return docRef.id;
    } catch (error) {
      console.error("Error creating patient package:", error);
      throw error;
    }
  },

  /**
   * Start a session (mark as in-progress and link to an appointment)
   */
  async startSession(id: string, appointmentId: string): Promise<void> {
    try {
      const docRef = doc(db, PATIENT_PACKAGES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (!docSnap.exists()) throw new Error("Package not found");

      const data = docSnap.data() as PatientPackage;
      const sessions = data.sessions || [];

      // Find the first pending session
      const pendingIndex = sessions.findIndex((s) => s.status === "pending");

      if (pendingIndex === -1) {
        // No pending sessions, maybe they are all used or in-progress
        return;
      }

      sessions[pendingIndex] = {
        ...sessions[pendingIndex],
        status: "in-progress",
        appointmentId,
      };

      await updateDoc(docRef, {
        sessions,
        updatedAt: Timestamp.now(),
      });
    } catch (error) {
      console.error("Error starting session:", error);
      throw error;
    }
  },

  /**
   * Undo startSession: give back a session ticket reserved ("in-progress")
   * for a visit that is being cancelled/no-showed before the session was
   * ever actually consumed (consumeSession deducts the wallet and
   * increments usedSessions — if that already ran, there is nothing to
   * release here; the ticket stays "completed" and the package was
   * genuinely used). Matches visitLifecycleCore.reverseVisitPlan's
   * releasesSession flag.
   */
  async releaseSession(id: string, appointmentId: string): Promise<void> {
    try {
      const docRef = doc(db, PATIENT_PACKAGES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (!docSnap.exists()) return;

      const data = docSnap.data() as PatientPackage;
      const sessions = data.sessions || [];
      const idx = sessions.findIndex(
        (s) => s.appointmentId === appointmentId && s.status === "in-progress",
      );

      if (idx === -1) return;

      sessions[idx] = {
        ...sessions[idx],
        status: "pending",
        appointmentId: undefined,
      };

      await updateDoc(docRef, {
        sessions,
        updatedAt: Timestamp.now(),
      });
    } catch (error) {
      console.error("Error releasing session:", error);
      throw error;
    }
  },

  /**
   * Consume a session (increment usedSessions)
   */
  async consumeSession(
    id: string,
    auditData?: {
      appointmentId: string;
      clinicianId?: string;
      clinicianName?: string;
      /**
       * The authenticated user actually making this write — required by
       * Firestore rules on walletTransactions/audit_logs, which bind
       * createdBy/performedBy to request.auth.uid ("a client cannot
       * attribute a cash movement to 'system' or to someone else," per
       * firestore.rules). This is NOT always clinicianId: front-office
       * checkout happens to pass the logged-in user as clinicianId too
       * (same person), but logStandaloneSession lets a staff member log a
       * session on behalf of a DIFFERENT clinician who isn't at the
       * keyboard — there, clinicianId and the actual signed-in actor
       * genuinely differ, and using clinicianId for both silently failed
       * every wallet deduction and audit log write with "Missing or
       * insufficient permissions." Falls back to clinicianId so the
       * existing front-office call sites (which don't pass this) keep
       * working unchanged.
       */
      performedBy?: string;
    },
  ): Promise<void> {
    try {
      const docRef = doc(db, PATIENT_PACKAGES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (!docSnap.exists()) throw new Error("Package not found");

      const data = docSnap.data() as PatientPackage;
      const currentUsed = data.usedSessions || 0;
      const totalSessions = data.totalSessions || 0;
      const sessions = data.sessions || [];

      // Idempotency guard: consumeSession is called from multiple points in
      // a single visit's lifecycle (consultation-complete, checkout, and
      // the procedure-log/routing flow) with no coordination between them.
      // Without this check, one visit silently burns 2+ session tickets and
      // double-deducts the wallet. If a ticket is already marked completed
      // for this exact appointment, this is a repeat call, not a new
      // consumption — skip cleanly rather than throwing or double-counting.
      if (auditData?.appointmentId) {
        const alreadyConsumedForThisAppointment = sessions.some(
          (s) =>
            s.appointmentId === auditData.appointmentId &&
            s.status === "completed",
        );

        if (alreadyConsumedForThisAppointment) {
          console.warn(
            `Session already consumed for appointment ${auditData.appointmentId} on package ${id} — skipping duplicate consumption.`,
          );

          return;
        }
      }

      // Check expiry directly off expiresAt rather than trusting the stored
      // `status` field — nothing reliably persists "expired" back to the
      // document (see getPatientPackages), so a stale "active" status must
      // not be treated as proof the package hasn't actually expired.
      const expiresAtDate = (data as any).expiresAt?.toDate
        ? (data as any).expiresAt.toDate()
        : data.expiresAt
          ? new Date(data.expiresAt as any)
          : null;
      const isExpired =
        data.status === "expired" ||
        (expiresAtDate && new Date() > expiresAtDate);

      if (isExpired) {
        throw new Error("Cannot consume session: Package is expired");
      }

      if (data.status === "refunded") {
        throw new Error(
          "Cannot consume session: Package has been refunded and closed",
        );
      }

      // Sessions already refunded have been paid back and are no longer
      // the patient's to take, so the ceiling is what was bought minus
      // what was handed back. A partially refunded package stays usable
      // for the remainder, which is the whole point of allowing one.
      if (currentUsed >= totalSessions - (data.refundedSessions || 0)) {
        throw new Error("Cannot consume session: No sessions remaining in this package");
      }

      // Deduct the session's wallet cost BEFORE marking the session
      // consumed, so a failed deduction (e.g. insufficient balance) blocks
      // consumption instead of silently granting a free session. If the
      // deduction succeeds here but the atomic consume-transaction below
      // then fails (e.g. lost a race to another concurrent consumeSession
      // call), the deduction is refunded so money is never taken without a
      // session actually being consumed.
      let deductedSessionCost = 0;

      if (data.packageId && totalSessions > 0) {
        // Same frozen-at-sale figure the refund cap uses, for the same
        // reason: perSessionValue is what this package was sold on, while
        // the catalogue is what the package costs TODAY. Deducting from the
        // catalogue meant repricing a package silently changed how much
        // came out of the wallet for every patient still working through
        // one they had already paid for.
        //
        // The fallback (packages sold before the field existed) rounds to
        // 2dp rather than whole rupees — Math.round left 50,000 over 6
        // sessions deducting 8,333 six times and stranding 2 rupees in the
        // wallet that no session would ever claim.
        const pkgRef = doc(db, "treatmentPackages", data.packageId);
        const pkgSnap =
          typeof data.perSessionValue === "number" ? null : await getDoc(pkgRef);

        if (typeof data.perSessionValue === "number" || pkgSnap?.exists()) {
          const sessionCost =
            typeof data.perSessionValue === "number"
              ? data.perSessionValue
              : Math.round(
                  ((pkgSnap!.data()!.walletCreditAmount || 0) / totalSessions) *
                    100,
                ) / 100;

          if (sessionCost > 0) {
            const { walletService } = await import("./walletService");

            await walletService.deductFunds(
              data.patientId,
              data.clinicId,
              sessionCost,
              // `data` came from docSnap.data(), which never includes the
              // document's own id — `id` (the function's own parameter)
              // is the actual patientPackage id. Using data.id here always
              // passed undefined, which Firestore rejects when writing the
              // wallet transaction (Transaction.set() invalid data error).
              id,
              `Consumed 1 session of ${data.packageName} (Ticket #${currentUsed + 1})`,
              // Must be the signed-in user, not the clinicianId — see the
              // performedBy doc comment on this function's auditData param.
              auditData?.performedBy || auditData?.clinicianId || "system",
              "package",
            );
            deductedSessionCost = sessionCost;
          }
        }
      }

      try {
        // Re-check-and-write inside a transaction so two concurrent
        // consumeSession calls on this package can't both pass the
        // currentUsed >= totalSessions guard before either commits.
        await runTransaction(db, async (transaction) => {
          const freshSnap = await transaction.get(docRef);

          if (!freshSnap.exists()) throw new Error("Package not found");

          const freshData = freshSnap.data() as PatientPackage;
          const freshUsed = freshData.usedSessions || 0;
          const freshTotal = freshData.totalSessions || 0;
          const freshSessions = freshData.sessions || [];

          // Same duplicate check as the pre-transaction one above, but
          // re-run against freshSessions INSIDE the transaction. The
          // pre-transaction check alone doesn't close the race: two
          // genuinely concurrent calls (e.g. consultation-complete and
          // checkout-complete, which use different runGuarded keys so the
          // UI guard doesn't block either) can both read "not yet
          // consumed" before either commits. Firestore's automatic
          // transaction-retry-on-contention re-runs this callback with
          // fresh data, so re-checking here (not just the aggregate count
          // below) is what actually closes it.
          if (
            auditData?.appointmentId &&
            freshSessions.some(
              (s) =>
                s.appointmentId === auditData.appointmentId &&
                s.status === "completed",
            )
          ) {
            throw new Error(ALREADY_CONSUMED_SENTINEL);
          }

          // Re-applied against fresh data: a refund could have landed
          // between the read above and this transaction.
          if (freshUsed >= freshTotal - (freshData.refundedSessions || 0)) {
            throw new Error("Cannot consume session: No sessions remaining in this package");
          }

          const updates: any = {
            usedSessions: increment(1),
            updatedAt: Timestamp.now(),
          };

          if (auditData) {
            // Strip undefined values to prevent Firestore arrayUnion errors
            const cleanAuditData = Object.fromEntries(
              Object.entries(auditData).filter(([_, v]) => v !== undefined),
            );

            updates.sessionHistory = arrayUnion({
              ...cleanAuditData,
              consumedAt: Timestamp.now(),
            });

            // Find the specific session ticket to mark as completed
            // First try to find one linked to this appointment
            let targetIndex = freshSessions.findIndex(
              (s) =>
                s.appointmentId === auditData.appointmentId &&
                s.status !== "completed",
            );

            // If not found, just grab the first pending or in-progress
            if (targetIndex === -1) {
              targetIndex = freshSessions.findIndex((s) => s.status !== "completed");
            }

            if (targetIndex !== -1) {
              freshSessions[targetIndex] = {
                ...freshSessions[targetIndex],
                status: "completed",
                clinicianId: auditData.clinicianId,
                clinicianName: auditData.clinicianName,
                consumedAt: new Date(),
              };
              updates.sessions = freshSessions;
            }
          }

          if (freshUsed + 1 >= freshTotal) {
            updates.status = "completed";
          }

          transaction.update(docRef, updates);
        });

        await auditLogService.logPackageSessionEvent({
          performedBy: auditData?.performedBy || auditData?.clinicianId || "system",
          clinicId: data.clinicId,
          branchId: data.branchId,
          packageId: id,
          packageName: data.packageName,
          patientId: data.patientId,
          action: "session_consumed",
          details: {
            appointmentId: auditData?.appointmentId,
            clinicianName: auditData?.clinicianName,
            walletDeducted: deductedSessionCost,
          },
        });
      } catch (consumeErr) {
        if (deductedSessionCost > 0) {
          try {
            const { walletService } = await import("./walletService");

            await walletService.refundFunds(
              data.patientId,
              data.clinicId,
              deductedSessionCost,
              id, // see the identical data.id fix above — data.data() has no id
              "Session consumption failed after wallet deduction — automatic reversal",
              auditData?.clinicianId || "system",
            );
          } catch (refundErr) {
            console.error(
              "Error reversing wallet deduction after failed session consumption:",
              refundErr,
            );

            // The deduction is now permanently stranded — no session was
            // consumed, but the money was never given back either. This
            // is the only durable (non-console) record of that, so a
            // clinic admin has something to find and manually reverse.
            auditLogService
              .logPackageSessionEvent({
                performedBy: auditData?.performedBy || auditData?.clinicianId || "system",
                clinicId: data.clinicId,
                branchId: data.branchId,
                packageId: id,
                packageName: data.packageName,
                patientId: data.patientId,
                action: "session_refund_failed",
                status: "failure",
                details: {
                  appointmentId: auditData?.appointmentId,
                  strandedAmount: deductedSessionCost,
                  originalError:
                    consumeErr instanceof Error
                      ? consumeErr.message
                      : String(consumeErr),
                  refundError:
                    refundErr instanceof Error
                      ? refundErr.message
                      : String(refundErr),
                },
              })
              .catch((auditErr) =>
                console.error(
                  "Failed to even audit-log the stranded refund:",
                  auditErr,
                ),
              );
          }
        }

        // A detected duplicate is not a failure — it's the same "skip
        // cleanly" outcome the pre-transaction check above already
        // returns for, just caught one layer later because this time the
        // race was only visible once we were inside the transaction (the
        // wallet deduction above already happened and was just refunded).
        if (
          consumeErr instanceof Error &&
          consumeErr.message === ALREADY_CONSUMED_SENTINEL
        ) {
          console.warn(
            `Session already consumed for appointment ${auditData?.appointmentId} on package ${id} — skipping duplicate consumption (caught inside transaction).`,
          );

          return;
        }

        throw consumeErr;
      }
    } catch (error) {
      console.error("Error consuming session:", error);
      throw error;
    }
  },

  /**
   * Log a package session directly (e.g. from the patient's Wallet &
   * Deposits tab) without going through the full front-office check-in/
   * routing flow — for a patient who is only coming in to use an
   * already-paid session, not booking anything new. Creates a minimal,
   * already-completed appointment record (so the visit still shows up in
   * the patient's appointment history/reports), consumes the session
   * ticket against it, and — matching the exact mechanism the full
   * front-office check-in flow uses for package sessions —
   * calls appointmentBillingService.recordSessionCompletion to record the
   * clinician's commission (and auto-follow-up) WITHOUT a fabricated
   * zero-total invoice: the patient already paid at package sale, so
   * there's nothing to bill. This keeps commission reporting identical
   * regardless of which flow logged the session.
   *
   * Commission rate priority: the package's own `defaultCommission`
   * (Package Settings) wins over the clinician's own blanket default when
   * both `calculateCommission !== false` and a rate is set — same
   * category-priority rule used for AppointmentType elsewhere in the app.
   */
  async logStandaloneSession(
    pkg: PatientPackage,
    patientName: string,
    clinician: {
      id: string;
      name: string;
      type: "doctor" | "expert";
      defaultCommission?: number;
    },
    createdBy: string,
  ): Promise<string> {
    const { appointmentService } = await import("./appointmentService");

    const now = new Date();
    const appointmentId = await appointmentService.createAppointment({
      patientId: pkg.patientId,
      clinicId: pkg.clinicId,
      branchId: pkg.clinicId,
      doctorId: clinician.type === "doctor" ? clinician.id : "unassigned",
      assignedExpertId: clinician.type === "expert" ? clinician.id : undefined,
      appointmentTypeId: "package-session",
      patientPackageId: pkg.id,
      appointmentDate: now,
      registrationDate: now,
      status: "completed",
      reason: `Package session — ${pkg.packageName}`,
      billingStatus: "paid",
      paymentStatus: "paid",
      createdBy,
    } as any);

    await this.consumeSession(pkg.id, {
      appointmentId,
      clinicianId: clinician.id,
      clinicianName: clinician.name,
      performedBy: createdBy,
    });

    try {
      const pkgRef = doc(db, "treatmentPackages", pkg.packageId);
      const pkgSnap = await getDoc(pkgRef);
      const pkgData = pkgSnap.exists() ? (pkgSnap.data() as any) : null;

      const { buildPackageSessionLine } = await import("./core/visitChargeCore");
      const { recordSessionCompletion } = await import(
        "./appointmentBillingService"
      );

      // Same fallback as ensureSessionLine (front-office checkout): every
      // real PatientPackage today has perSessionValue undefined (it's
      // never been populated at sale time), so falling back to 0 here
      // silently zeroed the commission base for every session logged via
      // this path — the commission writer then no-ops on commissionAmount
      // <= 0, so nothing ever got recorded. Derive the legacy whole-rupee
      // figure the wallet has actually been deducting instead.
      const sessions = pkg.totalSessions || pkgData?.totalSessions || 0;
      const credit = pkgData?.walletCreditAmount ?? pkgData?.price ?? 0;
      const perSessionValue =
        typeof pkg.perSessionValue === "number"
          ? pkg.perSessionValue
          : sessions > 0
            ? Math.round(credit / sessions)
            : 0;

      const line = buildPackageSessionLine(
        {
          id: pkg.packageId,
          name: pkg.packageName,
          calculateCommission: pkgData?.calculateCommission,
          defaultCommission: pkgData?.defaultCommission,
        },
        // perSessionValue is the value FROZEN on this patient's own
        // package at sale time — never the catalog package's current
        // price, which can have changed since this patient bought it.
        { id: pkg.id, perSessionValue },
        {
          id: clinician.id,
          name: clinician.name,
          kind: clinician.type,
          defaultCommission: clinician.defaultCommission,
        },
        { addedBy: createdBy, now },
      );

      await recordSessionCompletion({
        appointmentId,
        clinicId: pkg.clinicId,
        branchId: pkg.clinicId,
        patientId: pkg.patientId,
        patientName,
        doctorId: clinician.id,
        doctorName: clinician.name,
        doctorType: "regular",
        lines: [line],
        createdBy,
      });
    } catch (commissionErr) {
      // Commission generation is best-effort here — the session itself
      // (ticket consumed, wallet deducted, appointment recorded) has
      // already succeeded above and must not be rolled back just because
      // the commission side-effect failed.
      console.error(
        "Error generating commission for logged package session:",
        commissionErr,
      );
    }

    return appointmentId;
  },

  /**
   * Set (or clear) when the package's next pending session is expected.
   * Staff-driven, not automatic — only they know when the patient is
   * actually coming back, so this is never inferred from consumeSession
   * itself. Pass `date: null` to clear it (e.g. after the next session is
   * consumed and no further date has been scheduled yet).
   */
  async setNextVisitDate(
    id: string,
    date: Date | null,
    updatedBy: string,
  ): Promise<void> {
    const docRef = doc(db, PATIENT_PACKAGES_COLLECTION, id);
    const docSnap = await getDoc(docRef);

    if (!docSnap.exists()) throw new Error("Package not found");

    const data = docSnap.data() as PatientPackage;

    await updateDoc(docRef, {
      nextVisitDate: date ? Timestamp.fromDate(date) : null,
      updatedAt: Timestamp.now(),
    });

    await auditLogService.logPackageSessionEvent({
      performedBy: updatedBy,
      clinicId: data.clinicId,
      branchId: data.branchId,
      packageId: id,
      packageName: data.packageName,
      patientId: data.patientId,
      action: date ? "next_visit_scheduled" : "next_visit_cleared",
      details: {
        nextVisitDate: date ? date.toISOString() : null,
      },
    });
  },

  /**
   * Refund the value of unused sessions back to the patient's wallet and
   * close the package out so it can't be consumed further. The original
   * sale invoice is deliberately left untouched — the package's value was
   * credited to the wallet at sale time and drawn down per session, so
   * refunding unused wallet value is the mechanism that was actually used,
   * not the invoice itself.
   */
  async refundUnusedSessions(
    id: string,
    refundAmount: number,
    reason: string,
    createdBy: string,
    /**
     * How the refund is actually being given back. "wallet" (the default,
     * preserved for any caller that omits this) credits the patient's
     * wallet exactly as this function always did before — spendable store
     * credit, not cash in hand. Any other value (cash/card/other) means
     * staff handed the money back directly outside the app, so the wallet
     * is deliberately NOT credited — crediting it too would pay the patient
     * twice. Pure reporting metadata otherwise: never sent to IRD/CBMS (see
     * billingLifecycleCore.creditNoteDocumentTail), feeds Cash Collection
     * via the credit note issued below.
     */
    refundMethod?: string,
    /**
     * How many of the still-unused sessions the patient is giving up.
     * Defaults to all of them, which is what every caller meant before
     * partial refunds existed.
     *
     * Separate from refundAmount on purpose: the sessions decide what the
     * patient can still use and what the clinic owes back, while the
     * amount is what was actually handed over, which staff may negotiate
     * below full value. Refunding 2 of 5 sessions used to close the whole
     * package — the patient could neither be refunded the other 3 nor use
     * them.
     */
    sessionsToRefund?: number,
  ): Promise<{ walletAdjustmentFailed: boolean; creditNoteFiled: boolean }> {
    try {
      const docRef = doc(db, PATIENT_PACKAGES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (!docSnap.exists()) throw new Error("Package not found");

      const data = docSnap.data() as PatientPackage;
      const alreadyRefundedSessions = data.refundedSessions || 0;
      // A ticket that startSession has reserved for a visit is spoken for:
      // the appointment exists and the patient may already be in the chair,
      // but usedSessions is not incremented until consumeSession runs. Count
      // those as unavailable, or refunding "everything unused" takes the
      // session out from under a booked visit — which then cannot be
      // recorded at all, because consuming it would breach the
      // used <= total - refunded ceiling. Cancelling the visit calls
      // releaseSession and puts the ticket back, which is the way to free
      // one up deliberately.
      const inProgressSessions = (data.sessions || []).filter(
        (t) => t.status === "in-progress",
      ).length;
      // Sessions already handed back are no longer the patient's, so they
      // are not "unused" any more either.
      const unusedSessions = Math.max(
        (data.totalSessions || 0) -
          (data.usedSessions || 0) -
          alreadyRefundedSessions -
          inProgressSessions,
        0,
      );

      if (unusedSessions <= 0) {
        throw new Error(
          inProgressSessions > 0
            ? `No refundable sessions remain — ${inProgressSessions} session(s) are reserved for a booked visit. Cancel that visit first to free them up.`
            : "No unused sessions remain on this package to refund.",
        );
      }
      if (data.status === "refunded") {
        throw new Error("This package has already been refunded.");
      }
      if (refundAmount <= 0) {
        throw new Error("Refund amount must be greater than 0.");
      }

      const refundingSessions =
        typeof sessionsToRefund === "number" ? sessionsToRefund : unusedSessions;

      if (
        !Number.isInteger(refundingSessions) ||
        refundingSessions < 1 ||
        refundingSessions > unusedSessions
      ) {
        throw new Error(
          `Choose between 1 and ${unusedSessions} session(s) to refund.`,
        );
      }

      // Derive the same per-session wallet value consumeSession uses, so a
      // caller-supplied refundAmount can be capped server-side instead of
      // trusted outright — previously an arbitrary amount unrelated to the
      // actual unused-session value could be typed in and refunded.
      const totalSessions = data.totalSessions || 0;
      // The ratio BOTH the commission reversal AND the IRD credit note
      // (issuePartialCreditNote, below) scale the ORIGINAL INVOICE by —
      // must stay purely session-count-based. TreatmentPackage.walletCreditAmount
      // is only "usually" the same as its price (own doc comment) — a
      // promotional package can set the wallet credit to a genuinely
      // different number than what's actually billed/taxed on the invoice.
      // Computing this ratio from the WALLET amount and then applying it
      // to scale the INVOICE's stored totals was only correct by
      // coincidence, whenever the two happened to match.
      let commissionReversalRatio =
        totalSessions > 0 ? refundingSessions / totalSessions : 1;

      if (data.packageId && totalSessions > 0) {
        // perSessionValue is frozen on the PatientPackage at sale time and
        // is, by its own definition, what the wallet deduction, the refund
        // cap and the session's commission base all share. Re-deriving the
        // cap from the CATALOGUE instead meant a package repriced after a
        // patient bought it moved that patient's refund entitlement with
        // it — up or down — months after the sale. The catalogue is now
        // only the fallback, for packages sold before the field existed.
        //
        // The fallback rounds to 2dp like perSessionValue itself, not to
        // whole rupees: a package that does not divide evenly (50,000 over
        // 6 sessions) otherwise capped a full refund 2 rupees below what
        // the patient actually paid.
        const pkgRef = doc(db, "treatmentPackages", data.packageId);
        const pkgSnap =
          typeof data.perSessionValue === "number"
            ? null
            : await getDoc(pkgRef);

        if (typeof data.perSessionValue === "number" || pkgSnap?.exists()) {
          const sessionCost =
            typeof data.perSessionValue === "number"
              ? data.perSessionValue
              : Math.round(
                  ((pkgSnap!.data()!.walletCreditAmount || 0) / totalSessions) *
                    100,
                ) / 100;
          // The ceiling is the value of the sessions being given up now,
          // not of every session still unused — refunding 2 of 5 may not
          // pay out as if all 5 had been handed back.
          const maxRefund =
            Math.round(sessionCost * refundingSessions * 100) / 100;

          if (refundAmount > maxRefund) {
            throw new Error(
              `Refund amount cannot exceed the value of the ${refundingSessions} session(s) being refunded: NPR ${maxRefund}.`,
            );
          }

          // Scale the session-count ratio down only by how much of those
          // sessions' own maximum was actually refunded — both sides of
          // this second fraction are wallet-amount units, so it never
          // mixes in the invoice's (possibly different) amount the way
          // dividing refundAmount straight into walletCreditAmount did.
          if (maxRefund > 0) {
            commissionReversalRatio =
              (refundingSessions / totalSessions) * (refundAmount / maxRefund);
          }
        }
      }

      // Close the gap between everything read/computed above and the first
      // money-moving step below with one atomic check-and-claim — re-read
      // the package fresh and confirm neither its usedSessions (what the
      // ratio/maxRefund above were computed from) nor its status have
      // changed since the read at the top of this function, then
      // immediately claim it, before any wallet/commission/credit-note
      // side effect runs. Without this: (a) a concurrent consumeSession on
      // the same package could legitimately consume a session in between,
      // making the refund amount/ratio computed above stale — over-
      // refunding, reversing too much commission, and filing a credit note
      // at the wrong ratio; or (b) two overlapping refundUnusedSessions
      // calls (double-click, two tabs) could both pass the plain checks
      // above and both apply their own wallet deduction/commission
      // reversal/credit note for the same unused sessions. Mirrors
      // consumeSession's own transactional re-check, added there after an
      // identical class of race was found. The claim uses its own field
      // (refundClaimedAt), not refundedAt itself — packageRefundFieldsAreSane
      // requires refundedAt to be set together with status:"refunded" and
      // the final refundedAmount/refundReason/refundedSessions in ONE
      // write, so a separate early write to refundedAt alone would be
      // rejected by the rules, and would also permanently freeze those
      // other fields before the real values are known. The claim expires
      // after a short window so a call that dies mid-flight (network
      // error, closed tab) doesn't permanently strand the package.
      const usedSessionsAtRead = data.usedSessions || 0;
      const REFUND_CLAIM_TTL_MS = 60_000;

      await runTransaction(db, async (transaction) => {
        const freshSnap = await transaction.get(docRef);

        if (!freshSnap.exists()) throw new Error("Package not found");

        const fresh = freshSnap.data() as any;

        if (fresh.status === "refunded") {
          throw new Error("This package has already been refunded.");
        }

        const claimedAt: Date | undefined = fresh.refundClaimedAt?.toDate?.();
        const claimIsLive =
          claimedAt && Date.now() - claimedAt.getTime() < REFUND_CLAIM_TTL_MS;

        if (claimIsLive) {
          throw new Error(
            "Another refund is already being processed for this package. Please wait a moment and try again.",
          );
        }

        if ((fresh.usedSessions || 0) !== usedSessionsAtRead) {
          throw new Error(
            "This package changed since the refund amount was calculated (a session may have just been used). Please re-open the refund dialog and try again.",
          );
        }

        transaction.update(docRef, { refundClaimedAt: Timestamp.now() });
      });

      const method = refundMethod || "wallet";
      let walletAdjustmentFailed = false;
      // Whether IRD actually saw this reversal. The system allows ONE credit
      // note per invoice, so a second refund against the same package sale
      // files nothing — the money goes back but the filed revenue does not
      // move. That used to be a console warning nobody would ever read.
      let creditNoteFiled = false;

      // The FULL package value was credited to the wallet upfront at sale
      // (SellPackageModal.addFunds credits walletCreditAmount in full;
      // consumeSession only deducts as sessions are actually used) — so
      // the unused portion being refunded here is ALREADY sitting in the
      // wallet balance as spendable credit, not held anywhere separate.
      //   - "wallet" method: no-op on the balance — it's already there;
      //     this refund just formally closes the package out so it can't
      //     be drawn down further. (Previously called refundFunds here
      //     too, which ADDED the amount a second time — a real bug,
      //     confirmed against live data: every "wallet"-method refund had
      //     silently doubled the patient's balance.)
      //   - any other method (cash/card/other): the money is being handed
      //     back a DIFFERENT way, so the matching wallet credit must be
      //     REMOVED here, or the patient keeps it on top of the
      //     cash/card refund.
      if (method !== "wallet") {
        try {
          const { walletService } = await import("./walletService");

          await walletService.deductFunds(
            data.patientId,
            data.clinicId,
            refundAmount,
            id,
            `Wallet credit removed — ${unusedSessions} unused session(s) of ${data.packageName} refunded via ${method} instead. Reason: ${reason}`,
            createdBy,
            "package",
          );
        } catch (walletCorrectionError) {
          // Best-effort: the refund itself (cash/card already handed over
          // in real life) must not be blocked by this reconciliation step
          // — the wallet is one fungible pool, not escrowed per package,
          // so a patient who already spent some of this reserved value
          // elsewhere can leave insufficient balance to fully claw back.
          // Surfaced to the caller via the return value so the UI can
          // warn staff rather than silently under-correcting.
          console.error(
            "Could not remove the matching wallet credit after a non-wallet package refund — the patient's wallet balance may still show this value as spendable:",
            walletCorrectionError,
          );
          walletAdjustmentFailed = true;
        }
      }

      // Reverse the PROPORTIONAL share of commission earned on the original
      // package-sale invoice — every other cancellation/refund path in the
      // system reverses commission (appointment/pathology cancelBilling,
      // issueCreditNote), but this is a PARTIAL refund (unused sessions
      // only): a full reversal would claw back commission for sessions the
      // clinician already delivered, not just the refunded unused ones.
      if ((data as any).billingId) {
        try {
          const { reverseCommissionsForBilling } = await import(
            "./appointmentBillingService"
          );

          await reverseCommissionsForBilling(
            (data as any).billingId,
            commissionReversalRatio,
          );
        } catch (commissionError) {
          console.error(
            "Error reversing commission for refunded package:",
            commissionError,
          );
        }

        // IRD compliance: the original package-sale invoice was already
        // filed as full revenue at time of sale. Without a Credit Note,
        // that filed amount stays overstated relative to what the clinic
        // actually retained after this refund — a wallet-only reversal is
        // invisible to IRD entirely. Issue a Credit Note scaled to the
        // same ratio as the commission reversal above, so the filed
        // revenue correction matches the actual refund. Best-effort by
        // design (see issuePartialCreditNote) — never blocks the refund
        // itself from completing.
        try {
          const { appointmentBillingService } = await import(
            "./appointmentBillingService"
          );

          const creditNoteId = await appointmentBillingService.issuePartialCreditNote(
            (data as any).billingId,
            commissionReversalRatio,
            // The sessions actually being refunded now — not every session
            // that happens to be refundable, which is what this said before
            // partial refunds existed and would have filed "5 unused
            // session(s)" for a refund of 2.
            `Refund for ${refundingSessions} session(s) of ${data.packageName}. Reason: ${reason}`,
            createdBy,
            {
              // The wallet was credited for the exact refund amount above
              // (when method === "wallet"); the credit note's own wallet
              // refund would pay it twice either way, so always false here.
              refundWallet: false,
              refundMethod: method,
            },
          );

          creditNoteFiled = Boolean(creditNoteId);
        } catch (creditNoteError) {
          console.error(
            "Error issuing IRD credit note for refunded package:",
            creditNoteError,
          );
        }
      }

      await updateDoc(docRef, {
        // Accumulate rather than overwrite: a partial refund leaves the
        // package open with its remaining sessions still usable, and the
        // next refund adds to these figures. Closing only happens when
        // used + refunded accounts for every session bought — which is
        // also what the Firestore rule enforces independently.
        status:
          (data.usedSessions || 0) + alreadyRefundedSessions + refundingSessions >=
          (data.totalSessions || 0)
            ? "refunded"
            : data.status,
        refundedAt: Timestamp.now(),
        refundedAmount:
          Math.round(((data.refundedAmount || 0) + refundAmount) * 100) / 100,
        refundReason: reason,
        refundedSessions: alreadyRefundedSessions + refundingSessions,
        refundMethod: method,
        updatedAt: Timestamp.now(),
      });

      await auditLogService.logPackageSessionEvent({
        performedBy: createdBy,
        clinicId: data.clinicId,
        branchId: data.branchId,
        packageId: id,
        packageName: data.packageName,
        patientId: data.patientId,
        action: "refunded",
        details: {
          refundAmount,
          refundedSessions: unusedSessions,
          reason,
          refundMethod: method,
          walletAdjustmentFailed,
        },
      });

      return { walletAdjustmentFailed, creditNoteFiled };
    } catch (error) {
      console.error("Error refunding unused sessions:", error);
      throw error;
    }
  },
};
