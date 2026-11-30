/**
 * patientPackages.test.ts
 *
 * Regression tests for the treatment-packages fixes this session:
 * 1. consumeSession — idempotency guard (no double-consumption per appointment)
 * 2. consumeSession — expiry enforced off expiresAt, not a stale status field
 * 3. consumeSession — refunded packages can't be consumed
 * 4. refundUnusedSessions — happy path (wallet credited, package closed out)
 * 5. refundUnusedSessions — guard conditions (nothing to refund, already
 *    refunded, invalid amount)
 * 6. walletService.refundFunds — records a "refund"-typed transaction and
 *    credits the wallet balance
 * 7. getPatientPackagesByClinic — queries by clinicId (+ optional branchId)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

import { patientPackageService } from "../patientPackageService";
import { walletService } from "../walletService";

// ─── Firebase mocks ─────────────────────────────────────────────────────────
const addDocMock = vi.fn().mockResolvedValue({ id: "new_doc_id" });
const updateDocMock = vi.fn().mockResolvedValue(undefined);
const getDocMock = vi.fn();
const getDocsMock = vi.fn().mockResolvedValue({ docs: [], empty: true });
const whereMock = vi.fn((...args: any[]) => ({ __where: args }));
const queryMock = vi.fn((...args: any[]) => ({ __query: args }));
// consumeSession re-reads-and-writes inside a runTransaction (added later as
// a race-condition fix — see patientPackageService.ts) — without mocking it,
// it falls through to the real firebase/firestore SDK, which then rejects
// the fake `db` object with "Expected type 'Firestore'". transaction.get()
// delegates to the same getDocMock queue as the pre-transaction read, so
// tests that reach the transaction need one extra queued value for it.
const runTransactionMock = vi.fn(async (...args: any[]) => {
  const [, updateFn] = args;
  const transaction = {
    get: (...getArgs: any[]) => getDocMock(...getArgs),
    update: (...updateArgs: any[]) => updateDocMock(...updateArgs),
    set: (...updateArgs: any[]) => updateDocMock(...updateArgs),
  };

  return updateFn(transaction);
});

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual("firebase/firestore");

  return {
    ...actual,
    collection: vi.fn((_db: any, name: string) => ({ __collection: name })),
    addDoc: (...args: any[]) => addDocMock(...args),
    updateDoc: (...args: any[]) => updateDocMock(...args),
    getDoc: (...args: any[]) => getDocMock(...args),
    getDocs: (...args: any[]) => getDocsMock(...args),
    // Two real call shapes: doc(db, collectionName, id) for a specific
    // reference, and doc(collectionRef) with no id — used by
    // walletService.addFundsInTransaction to mint a fresh
    // walletTransactions row — which auto-generates one.
    doc: vi.fn((...args: any[]) => {
      if (args.length === 1) {
        const autoId = `auto_${Math.random().toString(36).slice(2)}`;

        return { id: autoId, ref: { id: autoId } };
      }

      const [, collectionName, id] = args;

      return {
        id,
        __collection: collectionName,
        ref: { id, __collection: collectionName },
      };
    }),
    query: (...args: any[]) => queryMock(...args),
    where: (...args: any[]) => whereMock(...args),
    runTransaction: (...args: any[]) => runTransactionMock(...args),
    increment: (n: number) => ({ __increment: n }),
    arrayUnion: (...args: any[]) => ({ __arrayUnion: args }),
    Timestamp: {
      fromDate: (d: Date) => ({ seconds: Math.floor(d.getTime() / 1000) }),
      now: () => ({ seconds: Math.floor(Date.now() / 1000) }),
    },
  };
});

vi.mock("@/config/firebase", () => ({ db: {} }));
vi.mock("../../config/firebase", () => ({ db: {} }));
vi.mock("../config/firebase", () => ({ db: {} }));

// consumeSession/refundUnusedSessions/createPatientPackage now write an
// audit-log entry after the real write succeeds — stubbed here so it
// doesn't add unaccounted-for addDoc calls to the assertions below (which
// predate this and assert exact counts/absence of addDoc). Individual
// tests override with mockResolvedValueOnce where they want to assert on it.
const logPackageSessionEventMock = vi.fn().mockResolvedValue("log_id");
const logWalletTransactionMock = vi.fn().mockResolvedValue("log_id");

vi.mock("../auditLogService", () => ({
  auditLogService: {
    logPackageSessionEvent: (...args: any[]) =>
      logPackageSessionEventMock(...args),
    logWalletTransaction: (...args: any[]) =>
      logWalletTransactionMock(...args),
  },
}));

// refundUnusedSessions, when the package has a billingId, reverses
// commission and issues an IRD credit note against the ORIGINAL invoice —
// both best-effort (wrapped in try/catch, never block the refund itself).
// Mocked here so the ratio each is called with can be asserted on directly,
// which is the exact thing the price-vs-walletCreditAmount fix changed.
const reverseCommissionsForBillingMock = vi.fn().mockResolvedValue(undefined);
const issuePartialCreditNoteMock = vi.fn().mockResolvedValue("cn_doc_id");

vi.mock("../appointmentBillingService", () => ({
  reverseCommissionsForBilling: (...args: any[]) =>
    reverseCommissionsForBillingMock(...args),
  appointmentBillingService: {
    issuePartialCreditNote: (...args: any[]) =>
      issuePartialCreditNoteMock(...args),
  },
}));

function makePackage(overrides: Record<string, any> = {}) {
  return {
    id: "pkg_1",
    patientId: "pat_1",
    packageId: "treatment_pkg_1",
    packageName: "10x Laser Hair Removal",
    clinicId: "clinic_1",
    branchId: "branch_1",
    totalSessions: 10,
    usedSessions: 3,
    sessions: [],
    status: "active",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  addDocMock.mockResolvedValue({ id: "new_doc_id" });
  updateDocMock.mockResolvedValue(undefined);
  getDocsMock.mockResolvedValue({ docs: [], empty: true });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1-3. consumeSession guards
// ═══════════════════════════════════════════════════════════════════════════
describe("consumeSession — duplicate-consumption guard (bug fix)", () => {
  it("skips consumption when a session ticket is already completed for this appointment", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          usedSessions: 3,
          sessions: [
            { sessionNumber: 1, status: "completed", appointmentId: "appt_1" },
          ],
        }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_1",
    });

    // No usedSessions increment, no wallet deduction attempt, and no audit
    // entry for a consumption that didn't actually happen.
    expect(updateDocMock).not.toHaveBeenCalled();
    expect(logPackageSessionEventMock).not.toHaveBeenCalled();
  });

  it("allows consumption for a genuinely new appointment", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          usedSessions: 3,
          sessions: [
            { sessionNumber: 1, status: "completed", appointmentId: "appt_1" },
            { sessionNumber: 2, status: "pending" },
          ],
        }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => false, // treatmentPackage lookup for wallet deduction
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true, // transaction's fresh re-read of the package
      data: () =>
        makePackage({
          usedSessions: 3,
          sessions: [
            { sessionNumber: 1, status: "completed", appointmentId: "appt_1" },
            { sessionNumber: 2, status: "pending" },
          ],
        }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_2",
    });

    expect(updateDocMock).toHaveBeenCalledTimes(1);
    const updates = updateDocMock.mock.calls[0][1];

    expect(updates.usedSessions).toEqual({ __increment: 1 });

    // A real consumption now leaves an audit trail — previously this and
    // every other wallet/package/commission write failed silently with no
    // record of who did it.
    expect(logPackageSessionEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ packageId: "pkg_1", action: "session_consumed" }),
    );
  });
});

describe("consumeSession — in-transaction race guard (bug fix, 2026-11-14)", () => {
  // The pre-transaction check above only catches a duplicate that was
  // ALREADY completed by the time of the first read. Two genuinely
  // concurrent calls (e.g. consultation-complete and checkout-complete,
  // different runGuarded keys so the UI guard doesn't block either) can
  // both pass that check before either commits. These tests simulate that:
  // the pre-transaction read shows the session still pending, but the
  // transaction's own fresh re-read shows a concurrent call already
  // completed it — the in-transaction check must catch this second layer.
  it("no-ops (no usedSessions increment) when the transaction's fresh read shows the appointment already consumed, with no wallet deduction involved", async () => {
    getDocMock.mockResolvedValueOnce({
      // Pre-transaction read: not yet completed for this appointment.
      exists: () => true,
      data: () =>
        makePackage({
          usedSessions: 3,
          sessions: [{ sessionNumber: 4, status: "pending" }],
        }),
    });
    getDocMock.mockResolvedValueOnce({
      // treatmentPackages lookup — no walletCreditAmount, skip deduction.
      exists: () => false,
    });
    getDocMock.mockResolvedValueOnce({
      // Transaction's fresh re-read: a concurrent call already completed
      // this exact appointment in the gap between the two reads.
      exists: () => true,
      data: () =>
        makePackage({
          usedSessions: 4,
          sessions: [
            {
              sessionNumber: 4,
              status: "completed",
              appointmentId: "appt_race",
            },
          ],
        }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_race",
    });

    // The transaction's own update() must never have been called — no
    // second increment, no second sessionHistory entry.
    expect(updateDocMock).not.toHaveBeenCalled();
  });

  it("refunds the wallet deduction it already made before discovering the duplicate via the transaction", async () => {
    const refundFundsSpy = vi
      .spyOn(walletService, "refundFunds")
      .mockResolvedValue("refund_txn_id");

    getDocMock.mockResolvedValueOnce({
      // Pre-transaction read: not yet completed for this appointment.
      exists: () => true,
      data: () =>
        makePackage({
          usedSessions: 3,
          totalSessions: 10,
          sessions: [{ sessionNumber: 4, status: "pending" }],
        }),
    });
    getDocMock.mockResolvedValueOnce({
      // treatmentPackages lookup: walletCreditAmount 1000 / 10 sessions = 100/session.
      exists: () => true,
      data: () => ({ walletCreditAmount: 1000 }),
    });
    getDocMock.mockResolvedValueOnce({
      // deductFunds' own in-transaction patient read.
      exists: () => true,
      data: () => ({ walletBalance: 500 }),
    });
    getDocMock.mockResolvedValueOnce({
      // consumeSession's own transaction fresh re-read: a concurrent call
      // already completed this exact appointment.
      exists: () => true,
      data: () =>
        makePackage({
          usedSessions: 4,
          totalSessions: 10,
          sessions: [
            {
              sessionNumber: 4,
              status: "completed",
              appointmentId: "appt_race",
            },
          ],
        }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_race",
    });

    // The deduction made before the transaction ran must be reversed —
    // the duplicate's own transaction update() never ran.
    expect(refundFundsSpy).toHaveBeenCalledWith(
      "pat_1",
      "clinic_1",
      100,
      "pkg_1",
      expect.any(String),
      "system",
    );

    // mockResolvedValue replaces the real implementation on the shared
    // walletService singleton — vi.clearAllMocks() in beforeEach does NOT
    // undo that (only vi.restoreAllMocks()/.mockRestore() do), so every
    // later test's genuine walletService.refundFunds call would otherwise
    // silently hit this mock instead of the real transaction.
    refundFundsSpy.mockRestore();
  });
});

describe("consumeSession — expiry enforced off expiresAt, not stale status (bug fix)", () => {
  it("blocks consumption when expiresAt has passed, even if status is still 'active'", async () => {
    const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000);

    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          status: "active", // stale — never got corrected to "expired"
          expiresAt: { toDate: () => pastDate },
        }),
    });

    await expect(
      patientPackageService.consumeSession("pkg_1", {
        appointmentId: "appt_new",
      }),
    ).rejects.toThrow("Package is expired");
  });

  it("allows consumption when expiresAt is in the future", async () => {
    const futureDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          status: "active",
          expiresAt: { toDate: () => futureDate },
        }),
    });
    getDocMock.mockResolvedValueOnce({ exists: () => false });
    getDocMock.mockResolvedValueOnce({
      exists: () => true, // transaction's fresh re-read of the package
      data: () =>
        makePackage({
          status: "active",
          expiresAt: { toDate: () => futureDate },
        }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_new",
    });

    expect(updateDocMock).toHaveBeenCalledTimes(1);
  });
});

describe("consumeSession — refunded packages can't be consumed (bug fix)", () => {
  it("blocks consumption when status is 'refunded'", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ status: "refunded" }),
    });

    await expect(
      patientPackageService.consumeSession("pkg_1", {
        appointmentId: "appt_new",
      }),
    ).rejects.toThrow("Package has been refunded and closed");
  });
});

describe("consumeSession — performedBy vs clinicianId (bug fix)", () => {
  // logStandaloneSession lets a staff member log a session on behalf of a
  // DIFFERENT clinician who isn't at the keyboard — there, clinicianId
  // (who performed the treatment) and the actual signed-in actor genuinely
  // differ. Firestore's walletTransactions/audit_logs rules require
  // createdBy/performedBy == request.auth.uid; using clinicianId for both
  // silently failed every wallet deduction and audit log write for that
  // flow with "Missing or insufficient permissions" (front-office checkout
  // never hit this because it happens to pass the logged-in user AS
  // clinicianId, masking the bug).
  it("attributes the wallet deduction and audit log to performedBy, never to clinicianId", async () => {
    const deductFundsSpy = vi.spyOn(walletService, "deductFunds");

    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ usedSessions: 0, totalSessions: 2 }),
    });
    // treatmentPackages lookup for walletCreditAmount
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 1200 }),
    });
    // deductFunds' in-transaction patient read
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletBalance: 5000 }),
    });
    // consumeSession's own transaction re-read of the package
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ usedSessions: 0, totalSessions: 2 }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_1",
      clinicianId: "clinician_doctor_1", // who clinically performed the session
      clinicianName: "Dr. Someone",
      performedBy: "staff_logged_in_1", // who is actually signed in making this write
    });

    expect(deductFundsSpy).toHaveBeenCalledWith(
      "pat_1",
      "clinic_1",
      600,
      "pkg_1",
      expect.any(String),
      "staff_logged_in_1",
      "package",
    );

    expect(logPackageSessionEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: "staff_logged_in_1" }),
    );
  });

  it("falls back to clinicianId when performedBy is omitted, preserving existing front-office callers", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ usedSessions: 3 }),
    });
    getDocMock.mockResolvedValueOnce({ exists: () => false }); // treatmentPackage lookup: skip wallet deduction
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ usedSessions: 3 }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_2",
      clinicianId: "same_person_uid",
      clinicianName: "Front Desk Staff",
    });

    expect(logPackageSessionEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: "same_person_uid" }),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4-5. refundUnusedSessions
// ═══════════════════════════════════════════════════════════════════════════
describe("refundUnusedSessions — happy path", () => {
  // The FULL package value is credited to the wallet upfront at sale
  // (SellPackageModal.addFunds) — consumeSession only deducts as sessions
  // are used. So the unused portion being refunded is ALREADY sitting in
  // the wallet balance; a "wallet"-method refund must be a no-op on that
  // balance (bug fix — this used to call refundFunds and double it).
  it("closes the package out as refunded WITHOUT touching the wallet (the unused value is already there)", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }), // 6 unused
    });
    // Second getDoc — refundUnusedSessions' server-side cap check reads the
    // linked treatmentPackages doc for walletCreditAmount. 6 unused sessions
    // * (3000 / 10) = 1800 max, so the 1200 refund below is within range.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 3000 }),
    });
    // Third getDoc — the atomic claim transaction's fresh re-read, to
    // confirm usedSessions/status haven't changed since the first read.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }),
    });

    const result = await patientPackageService.refundUnusedSessions(
      "pkg_1",
      1200,
      "Patient relocating",
      "staff_1",
    );

    expect(result).toMatchObject({ walletAdjustmentFailed: false });
    expect(addDocMock).not.toHaveBeenCalled();

    // No wallet transaction at all for the default "wallet" method — only
    // the package's own status update (and the claim transaction's own
    // updateDoc, which the test's runTransactionMock also routes through
    // updateDocMock).
    expect(getDocMock).toHaveBeenCalledTimes(3);
    expect(updateDocMock).toHaveBeenCalledTimes(2);
    expect(logWalletTransactionMock).not.toHaveBeenCalled();

    // calls[0] is the claim transaction's own refundClaimedAt write.
    const pkgUpdate = updateDocMock.mock.calls[1][1];

    expect(pkgUpdate.status).toBe("refunded");
    expect(pkgUpdate.refundedAmount).toBe(1200);
    expect(pkgUpdate.refundedSessions).toBe(6);
    expect(pkgUpdate.refundReason).toBe("Patient relocating");
    expect(pkgUpdate.refundMethod).toBe("wallet");

    expect(logPackageSessionEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ packageId: "pkg_1", action: "refunded" }),
    );
  });

  it("removes the matching wallet credit for a non-wallet refund method", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 3000 }),
    });
    // Third getDoc — the atomic claim transaction's fresh re-read.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }),
    });
    // Fourth getDoc — deductFunds reads the patient inside its own
    // transaction before removing the credit.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletBalance: 1200 }),
    });

    const result = await patientPackageService.refundUnusedSessions(
      "pkg_1",
      1200,
      "Patient relocating",
      "staff_1",
      "cash",
    );

    expect(result).toMatchObject({ walletAdjustmentFailed: false });

    // Four transaction/updateDoc writes: the claim's refundClaimedAt, the
    // wallet ledger row (set), the balance decrement, then the package
    // status update.
    expect(updateDocMock).toHaveBeenCalledTimes(4);
    const balanceUpdate = updateDocMock.mock.calls[2][1];

    expect(balanceUpdate.walletBalance).toEqual({ __increment: -1200 });

    const pkgUpdate = updateDocMock.mock.calls[3][1];

    expect(pkgUpdate.status).toBe("refunded");
    expect(pkgUpdate.refundMethod).toBe("cash");

    expect(logWalletTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "deduction", amount: 1200 }),
    );
  });

  it("doesn't block the refund when the wallet can't be corrected (insufficient balance), and reports it in the result", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 3000 }),
    });
    // Third getDoc — the atomic claim transaction's fresh re-read.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }),
    });
    // The patient already spent some of this reserved value elsewhere —
    // the wallet is one fungible pool, not escrowed per package — so
    // there's not enough left to claw back the full refund amount.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletBalance: 200 }),
    });

    const result = await patientPackageService.refundUnusedSessions(
      "pkg_1",
      1200,
      "Patient relocating",
      "staff_1",
      "cash",
    );

    expect(result).toMatchObject({ walletAdjustmentFailed: true });

    // Two updateDoc writes: the claim's refundClaimedAt, then the package
    // status update — the wallet deduction transaction itself threw
    // (insufficient balance) before writing anything.
    expect(updateDocMock).toHaveBeenCalledTimes(2);
    const pkgUpdate = updateDocMock.mock.calls[1][1];

    expect(pkgUpdate.status).toBe("refunded");
  });
});

describe("refundUnusedSessions — commission/credit-note ratio (price vs walletCreditAmount fix)", () => {
  // TreatmentPackage.walletCreditAmount is only "usually" the same as its
  // price — a promotional package can set the wallet credit to a different
  // number than what the invoice actually bills/taxes. The ratio passed to
  // reverseCommissionsForBilling/issuePartialCreditNote (which scale the
  // ORIGINAL INVOICE, not the wallet) must stay session-count-based
  // regardless, or a promotional package's credit note reverses the wrong
  // fraction of what was actually filed with IRD.
  it("uses the session-count ratio for a full (maximum) refund, independent of walletCreditAmount's absolute size", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({
        totalSessions: 6,
        usedSessions: 1, // 5 unused
        billingId: "inv_1",
      }),
    });
    // walletCreditAmount deliberately large/unrelated to any invoice total —
    // the point is the ratio must not depend on this number's scale.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 60000 }),
    });
    // Third getDoc — the atomic claim transaction's fresh re-read.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({
        totalSessions: 6,
        usedSessions: 1,
        billingId: "inv_1",
      }),
    });

    // Max = round(60000/6) * 5 = 10000 * 5 = 50000 — refund exactly the max.
    await patientPackageService.refundUnusedSessions(
      "pkg_1",
      50000,
      "test",
      "staff_1",
    );

    const expectedRatio = 5 / 6;

    expect(reverseCommissionsForBillingMock).toHaveBeenCalledWith(
      "inv_1",
      expectedRatio,
    );
    expect(issuePartialCreditNoteMock).toHaveBeenCalledWith(
      "inv_1",
      expectedRatio,
      expect.any(String),
      "staff_1",
      { refundWallet: false, refundMethod: "wallet" },
    );
  });

  it("scales the ratio down proportionally for a partial (less-than-max) refund, never by dividing straight into walletCreditAmount", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({
        totalSessions: 6,
        usedSessions: 1, // 5 unused
        billingId: "inv_1",
      }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 60000 }),
    });
    // Third getDoc — the atomic claim transaction's fresh re-read.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({
        totalSessions: 6,
        usedSessions: 1,
        billingId: "inv_1",
      }),
    });

    // Same package as above (max = 50000), but staff only refunds 6000 —
    // exactly the scenario from the live screenshot that surfaced this bug.
    await patientPackageService.refundUnusedSessions(
      "pkg_1",
      6000,
      "test",
      "staff_1",
    );

    // Session-count ratio (5/6) scaled by how much of the max was actually
    // given (6000/50000) — NOT the old 6000/60000, which would have mixed
    // the refund amount directly into the wallet's absolute scale.
    const expectedRatio = (5 / 6) * (6000 / 50000);

    expect(reverseCommissionsForBillingMock).toHaveBeenCalledWith(
      "inv_1",
      expectedRatio,
    );
    expect(issuePartialCreditNoteMock).toHaveBeenCalledWith(
      "inv_1",
      expectedRatio,
      expect.any(String),
      "staff_1",
      { refundWallet: false, refundMethod: "wallet" },
    );
  });

  it("falls through silently (refund still completes) when commission reversal or the credit note throws", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({
        totalSessions: 6,
        usedSessions: 1,
        billingId: "inv_1",
      }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 60000 }),
    });
    // Third getDoc — the atomic claim transaction's fresh re-read.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({
        totalSessions: 6,
        usedSessions: 1,
        billingId: "inv_1",
      }),
    });
    reverseCommissionsForBillingMock.mockRejectedValueOnce(
      new Error("commission service down"),
    );

    await expect(
      patientPackageService.refundUnusedSessions(
        "pkg_1",
        6000,
        "test",
        "staff_1",
      ),
    ).resolves.toMatchObject({ walletAdjustmentFailed: false });

    // The credit note is still attempted even though commission reversal
    // threw — each is independently best-effort, not a chain.
    expect(issuePartialCreditNoteMock).toHaveBeenCalled();
  });
});

describe("refundUnusedSessions — refund method (cash vs wallet)", () => {
  // A patient can take unused-session money back as actual cash instead of
  // wallet credit. "wallet" must keep crediting exactly as before (backward
  // compatible default for any caller that omits the argument); any other
  // method must remove the matching wallet credit instead — it's already
  // sitting there from the full package value credited at sale, so leaving
  // it untouched would pay the patient twice (once in cash, once still
  // spendable in their wallet) — while still flowing through to the credit
  // note so Cash Collection reporting picks up the right refundMethod/amount.
  it("removes the matching wallet credit for a cash refund, and tags the credit note + package with refundMethod: cash", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 6,
          usedSessions: 1, // 5 unused
          billingId: "inv_1",
        }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 60000 }),
    });
    // Third getDoc — the atomic claim transaction's fresh re-read.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 6,
          usedSessions: 1,
          billingId: "inv_1",
        }),
    });
    // Fourth getDoc — deductFunds reads the patient inside its own
    // transaction before removing the credit.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletBalance: 50000 }),
    });

    await patientPackageService.refundUnusedSessions(
      "pkg_1",
      6000,
      "test",
      "staff_1",
      "cash",
    );

    expect(issuePartialCreditNoteMock).toHaveBeenCalledWith(
      "inv_1",
      expect.any(Number),
      expect.any(String),
      "staff_1",
      { refundWallet: false, refundMethod: "cash" },
    );

    // Four updateDoc writes: the claim's refundClaimedAt, the wallet
    // ledger row (set), the balance decrement, then the package status
    // update.
    expect(updateDocMock).toHaveBeenCalledTimes(4);
    const balanceUpdate = updateDocMock.mock.calls[2][1];

    expect(balanceUpdate.walletBalance).toEqual({ __increment: -6000 });

    const pkgUpdate = updateDocMock.mock.calls[3][1];

    expect(pkgUpdate.status).toBe("refunded");
    expect(pkgUpdate.refundMethod).toBe("cash");

    expect(logWalletTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "deduction", amount: 6000 }),
    );
    expect(logPackageSessionEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ refundMethod: "cash" }),
      }),
    );
  });

  it("does not touch the wallet when refundMethod is explicitly 'wallet' — the unused value is already there", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 10,
          usedSessions: 4, // 6 unused
          billingId: "inv_1",
        }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 3000 }),
    });
    // Third getDoc — the atomic claim transaction's fresh re-read.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 10,
          usedSessions: 4,
          billingId: "inv_1",
        }),
    });

    await patientPackageService.refundUnusedSessions(
      "pkg_1",
      1200,
      "test",
      "staff_1",
      "wallet",
    );

    expect(logWalletTransactionMock).not.toHaveBeenCalled();
    // Two updateDoc writes: the claim's refundClaimedAt, then the package
    // status update.
    expect(updateDocMock).toHaveBeenCalledTimes(2);

    const pkgUpdate = updateDocMock.mock.calls[1][1];

    expect(pkgUpdate.refundMethod).toBe("wallet");
    expect(issuePartialCreditNoteMock).toHaveBeenCalledWith(
      "inv_1",
      expect.any(Number),
      expect.any(String),
      "staff_1",
      { refundWallet: false, refundMethod: "wallet" },
    );
  });
});

describe("refundUnusedSessions — guard conditions", () => {
  it("throws when there are no unused sessions to refund", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 10 }),
    });

    await expect(
      patientPackageService.refundUnusedSessions("pkg_1", 500, "reason", "staff_1"),
    ).rejects.toThrow("No unused sessions remain");
  });

  it("throws when the package is already refunded", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ status: "refunded", usedSessions: 4 }),
    });

    await expect(
      patientPackageService.refundUnusedSessions("pkg_1", 500, "reason", "staff_1"),
    ).rejects.toThrow("already been refunded");
  });

  it("throws when the refund amount is not positive", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }),
    });

    await expect(
      patientPackageService.refundUnusedSessions("pkg_1", 0, "reason", "staff_1"),
    ).rejects.toThrow("must be greater than 0");
  });
});

describe("refundUnusedSessions — concurrency guard (bug fix)", () => {
  // A plain read-then-multi-await-then-write (no transaction) let a
  // concurrent consumeSession on the same package make the ratio/maxRefund
  // computed above stale — over-refunding, reversing too much commission,
  // filing a credit note at the wrong ratio, and leaving the package with
  // usedSessions+refundedSessions > totalSessions. Fixed with an atomic
  // claim transaction, mirroring consumeSession's own guard.
  it("rejects when the package's usedSessions changed since the refund amount was calculated", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }), // read: 6 unused
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 3000 }),
    });
    // Claim transaction's fresh re-read — a concurrent consumeSession has
    // since bumped usedSessions 4 -> 5.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 5 }),
    });

    await expect(
      patientPackageService.refundUnusedSessions(
        "pkg_1",
        1200,
        "test",
        "staff_1",
      ),
    ).rejects.toThrow("changed since the refund amount was calculated");

    // Nothing else ran — no wallet/commission/credit-note side effect, no
    // final status write.
    expect(updateDocMock).not.toHaveBeenCalled();
  });

  it("rejects a second refund attempt while another is already in flight (live claim)", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 3000 }),
    });
    // Claim transaction's fresh re-read — another call claimed it 5
    // seconds ago, well within the claim's TTL.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 10,
          usedSessions: 4,
          refundClaimedAt: { toDate: () => new Date(Date.now() - 5_000) },
        }),
    });

    await expect(
      patientPackageService.refundUnusedSessions(
        "pkg_1",
        1200,
        "test",
        "staff_1",
      ),
    ).rejects.toThrow("Another refund is already being processed");

    expect(updateDocMock).not.toHaveBeenCalled();
  });

  it("proceeds when an earlier claim has expired (a prior attempt died mid-flight)", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 10, usedSessions: 4 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 3000 }),
    });
    // Claim transaction's fresh re-read — a claim exists but is well past
    // the TTL (e.g. a prior attempt's tab was closed mid-refund).
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 10,
          usedSessions: 4,
          refundClaimedAt: {
            toDate: () => new Date(Date.now() - 5 * 60_000),
          },
        }),
    });

    const result = await patientPackageService.refundUnusedSessions(
      "pkg_1",
      1200,
      "test",
      "staff_1",
    );

    expect(result).toMatchObject({ walletAdjustmentFailed: false });
    expect(updateDocMock).toHaveBeenCalledTimes(2); // claim + final status
  });
});

describe("setNextVisitDate", () => {
  it("sets the date and logs the event with performedBy == the actual caller", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage(),
    });

    const nextVisit = new Date("2026-11-15T00:00:00.000Z");

    await patientPackageService.setNextVisitDate(
      "pkg_1",
      nextVisit,
      "staff_1",
    );

    expect(updateDocMock).toHaveBeenCalledTimes(1);
    const update = updateDocMock.mock.calls[0][1];

    expect(update.nextVisitDate).toEqual(
      expect.objectContaining({ seconds: expect.any(Number) }),
    );

    expect(logPackageSessionEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        performedBy: "staff_1",
        action: "next_visit_scheduled",
        details: { nextVisitDate: nextVisit.toISOString() },
      }),
    );
  });

  it("clears the date when passed null", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage(),
    });

    await patientPackageService.setNextVisitDate("pkg_1", null, "staff_1");

    expect(updateDocMock).toHaveBeenCalledTimes(1);
    const update = updateDocMock.mock.calls[0][1];

    expect(update.nextVisitDate).toBeNull();

    expect(logPackageSessionEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "next_visit_cleared",
        details: { nextVisitDate: null },
      }),
    );
  });

  it("throws when the package doesn't exist", async () => {
    getDocMock.mockResolvedValueOnce({ exists: () => false });

    await expect(
      patientPackageService.setNextVisitDate(
        "ghost_pkg",
        new Date(),
        "staff_1",
      ),
    ).rejects.toThrow("Package not found");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. walletService.refundFunds
// ═══════════════════════════════════════════════════════════════════════════
describe("walletService.refundFunds", () => {
  it("records a refund-typed transaction and credits the wallet balance", async () => {
    // refundFunds reads the patient inside its transaction before writing.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletBalance: 100 }),
    });

    await walletService.refundFunds(
      "pat_1",
      "clinic_1",
      800,
      "pkg_1",
      "Unused sessions refund",
      "staff_1",
    );

    // Row and balance are written in one transaction — set then update —
    // never via addDoc. Both route to updateDocMock in this harness.
    expect(addDocMock).not.toHaveBeenCalled();
    expect(updateDocMock).toHaveBeenCalledTimes(2);

    const txn = updateDocMock.mock.calls[0][1];

    expect(txn.type).toBe("refund");
    expect(txn.amount).toBe(800);
    expect(txn.referenceId).toBe("pkg_1");

    expect(updateDocMock.mock.calls[1][1].walletBalance).toEqual({
      __increment: 800,
    });

    expect(logWalletTransactionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "refund",
        amount: 800,
        patientId: "pat_1",
      }),
    );
  });

  it("refuses to credit a patient that does not exist", async () => {
    // A refund into a missing patient document used to go through as a
    // dangling ledger row plus a failed balance update. Now the transaction
    // refuses before writing anything.
    getDocMock.mockResolvedValueOnce({ exists: () => false });

    await expect(
      walletService.refundFunds("ghost", "clinic_1", 50, "pkg_1", "x", "staff_1"),
    ).rejects.toThrow("Patient not found");

    expect(addDocMock).not.toHaveBeenCalled();
    expect(updateDocMock).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 8. walletService.addFunds — retry dedup (bug fix, 2026-11-14)
// ═══════════════════════════════════════════════════════════════════════════
describe("walletService.addFunds — dedup by (referenceId, referenceType) (bug fix)", () => {
  it("returns the existing deposit's id without writing again when one already exists for this reference", async () => {
    getDocsMock.mockResolvedValueOnce({
      empty: false,
      docs: [{ id: "existing_txn_id" }],
    });

    const result = await walletService.addFunds(
      "pat_1",
      "clinic_1",
      500,
      "cash",
      "Package Credit",
      "staff_1",
      "billing_1",
      "package",
    );

    expect(result).toBe("existing_txn_id");
    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(updateDocMock).not.toHaveBeenCalled();
    expect(logWalletTransactionMock).not.toHaveBeenCalled();
  });

  it("deposits normally (unchanged) when no existing deposit matches this reference", async () => {
    getDocsMock.mockResolvedValueOnce({ empty: true, docs: [] });
    getDocMock.mockResolvedValueOnce({
      // addFunds' own transaction.get(patientRef)
      exists: () => true,
      data: () => ({ walletBalance: 1000 }),
    });

    const result = await walletService.addFunds(
      "pat_1",
      "clinic_1",
      500,
      "cash",
      "Package Credit",
      "staff_1",
      "billing_1",
      "package",
    );

    expect(result).toBeTruthy();
    // addFundsInTransaction writes the ledger row (set) and the balance
    // (update) — both route through updateDocMock in this harness.
    expect(updateDocMock).toHaveBeenCalledTimes(2);
  });

  it("never runs the dedup check for a manual top-up with no referenceId/referenceType", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletBalance: 1000 }),
    });

    await walletService.addFunds(
      "pat_1",
      "clinic_1",
      500,
      "cash",
      "Manual top-up",
      "staff_1",
      // referenceId/referenceType both omitted — PatientWalletTab's manual
      // top-up caller.
    );

    expect(getDocsMock).not.toHaveBeenCalled();
    expect(updateDocMock).toHaveBeenCalledTimes(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 9. createPatientPackage — dedup by billingId (bug fix, 2026-11-14)
// ═══════════════════════════════════════════════════════════════════════════
describe("createPatientPackage — dedup by billingId (bug fix)", () => {
  it("returns the existing package's id without creating a second one when billingId already has one", async () => {
    getDocsMock.mockResolvedValueOnce({
      empty: false,
      docs: [{ id: "existing_pkg_id" }],
    });

    const result = await patientPackageService.createPatientPackage({
      patientId: "pat_1",
      packageId: "treatment_pkg_1",
      packageName: "10x Laser Hair Removal",
      clinicId: "clinic_1",
      branchId: "branch_1",
      totalSessions: 10,
      usedSessions: 0,
      status: "active",
      createdBy: "staff_1",
      billingId: "billing_1",
    } as any);

    expect(result).toBe("existing_pkg_id");
    expect(addDocMock).not.toHaveBeenCalled();
  });

  it("creates normally (unchanged) when no existing package matches this billingId", async () => {
    getDocsMock.mockResolvedValueOnce({ empty: true, docs: [] });

    const result = await patientPackageService.createPatientPackage({
      patientId: "pat_1",
      packageId: "treatment_pkg_1",
      packageName: "10x Laser Hair Removal",
      clinicId: "clinic_1",
      branchId: "branch_1",
      totalSessions: 10,
      usedSessions: 0,
      status: "active",
      createdBy: "staff_1",
      billingId: "billing_1",
    } as any);

    expect(result).toBe("new_doc_id");
    expect(addDocMock).toHaveBeenCalledTimes(1);
  });

  it("never runs the dedup check when billingId is omitted", async () => {
    await patientPackageService.createPatientPackage({
      patientId: "pat_1",
      packageId: "treatment_pkg_1",
      packageName: "10x Laser Hair Removal",
      clinicId: "clinic_1",
      branchId: "branch_1",
      totalSessions: 10,
      usedSessions: 0,
      status: "active",
      createdBy: "staff_1",
    } as any);

    expect(getDocsMock).not.toHaveBeenCalled();
    expect(addDocMock).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 7. getPatientPackagesByClinic
// ═══════════════════════════════════════════════════════════════════════════
describe("getPatientPackagesByClinic", () => {
  it("queries by clinicId only when no branchId is given", async () => {
    getDocsMock.mockResolvedValueOnce({ docs: [], empty: true });

    await patientPackageService.getPatientPackagesByClinic("clinic_1");

    expect(whereMock).toHaveBeenCalledTimes(1);
    expect(whereMock).toHaveBeenCalledWith("clinicId", "==", "clinic_1");
  });

  it("returns mapped packages from the query results", async () => {
    getDocsMock.mockResolvedValueOnce({
      docs: [
        {
          id: "pkg_a",
          ref: { id: "pkg_a" },
          data: () => makePackage({ id: "pkg_a" }),
        },
      ],
      empty: false,
    });

    const results = await patientPackageService.getPatientPackagesByClinic(
      "clinic_1",
    );

    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("pkg_a");
  });
});

describe("refundUnusedSessions — cap is frozen at sale, not re-read from the catalogue", () => {
  it("uses perSessionValue and never reads the catalogue at all", async () => {
    // perSessionValue is what the sale froze. Re-deriving the cap from the
    // catalogue meant repricing a package later moved an existing
    // patient's refund entitlement with it.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ totalSessions: 10, usedSessions: 4, perSessionValue: 500 }),
    });
    // The transaction's fresh re-read. If the catalogue were still being
    // read, THIS mock would be consumed by it and the claim would misread.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ totalSessions: 10, usedSessions: 4, perSessionValue: 500 }),
    });

    // 6 unused * 500 = 3000 cap.
    const result = await patientPackageService.refundUnusedSessions(
      "pkg_1",
      3000,
      "Moving away",
      "staff_1",
    );

    expect(result).toMatchObject({ walletAdjustmentFailed: false });
    expect(getDocMock).toHaveBeenCalledTimes(2);
  });

  it("still refuses more than the frozen per-session value allows", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ totalSessions: 10, usedSessions: 4, perSessionValue: 500 }),
    });

    await expect(
      patientPackageService.refundUnusedSessions("pkg_1", 3001, "r", "staff_1"),
    ).rejects.toThrow(/cannot exceed/i);
  });

  it("rounds the legacy catalogue fallback to 2dp, not whole rupees", async () => {
    // 50,000 over 6 sessions is 8333.33..., which whole-rupee rounding cut
    // to 8333 — capping a full refund at 49,998, two rupees under what the
    // patient actually paid.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 6, usedSessions: 0 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 50000 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ totalSessions: 6, usedSessions: 0 }),
    });

    const result = await patientPackageService.refundUnusedSessions(
      "pkg_1",
      49999,
      "Full refund",
      "staff_1",
    );

    expect(result).toMatchObject({ walletAdjustmentFailed: false });
  });
});

describe("consumeSession — the per-session deduction is frozen at sale too", () => {
  it("deducts perSessionValue and never reads the catalogue", async () => {
    // Deducting from the catalogue meant repricing a package changed how
    // much came out of the wallet for patients still working through one
    // they had already paid for.
    const deductFundsSpy = vi.spyOn(walletService, "deductFunds");

    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ usedSessions: 0, totalSessions: 2, perSessionValue: 600 }),
    });
    // deductFunds' in-transaction patient read. If the catalogue were still
    // being read, THIS mock would be consumed by it instead.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletBalance: 5000 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ usedSessions: 0, totalSessions: 2, perSessionValue: 600 }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_1",
      performedBy: "staff_1",
    });

    expect(deductFundsSpy).toHaveBeenCalledWith(
      "pat_1",
      "clinic_1",
      600,
      "pkg_1",
      expect.any(String),
      "staff_1",
      "package",
    );
  });

  it("keeps 2dp on the legacy catalogue fallback instead of whole rupees", async () => {
    // 50,000 over 6 is 8333.33. Whole-rupee rounding deducted 8,333 six
    // times and stranded 2 rupees no session would ever claim.
    const deductFundsSpy = vi.spyOn(walletService, "deductFunds");

    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ usedSessions: 0, totalSessions: 6 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletCreditAmount: 50000 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ walletBalance: 60000 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => makePackage({ usedSessions: 0, totalSessions: 6 }),
    });

    await patientPackageService.consumeSession("pkg_1", {
      appointmentId: "appt_1",
      performedBy: "staff_1",
    });

    expect(deductFundsSpy).toHaveBeenCalledWith(
      "pat_1",
      "clinic_1",
      8333.33,
      "pkg_1",
      expect.any(String),
      "staff_1",
      "package",
    );
  });
});

describe("refundUnusedSessions — partial refunds leave the package open", () => {
  it("refunds only the chosen sessions and keeps the package active", async () => {
    // The reported bug: refunding 2 of 5 unused sessions closed the whole
    // package, so the other 3 could be neither refunded nor used.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ totalSessions: 5, usedSessions: 0, perSessionValue: 100 }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ totalSessions: 5, usedSessions: 0, perSessionValue: 100 }),
    });

    await patientPackageService.refundUnusedSessions(
      "pkg_1",
      200,
      "partial",
      "staff_1",
      "wallet",
      2,
    );

    const pkgUpdate = updateDocMock.mock.calls[1][1];

    expect(pkgUpdate.refundedSessions).toBe(2);
    expect(pkgUpdate.refundedAmount).toBe(200);
    // Still active — 3 sessions remain to use or refund later.
    expect(pkgUpdate.status).toBe("active");
  });

  it("accumulates a second refund onto the first", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 5,
          usedSessions: 0,
          perSessionValue: 100,
          refundedSessions: 2,
          refundedAmount: 200,
        }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 5,
          usedSessions: 0,
          perSessionValue: 100,
          refundedSessions: 2,
          refundedAmount: 200,
        }),
    });

    await patientPackageService.refundUnusedSessions(
      "pkg_1",
      100,
      "second",
      "staff_1",
      "wallet",
      1,
    );

    const pkgUpdate = updateDocMock.mock.calls[1][1];

    expect(pkgUpdate.refundedSessions).toBe(3);
    expect(pkgUpdate.refundedAmount).toBe(300);
    expect(pkgUpdate.status).toBe("active");
  });

  it("closes the package only when nothing unused is left", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 5,
          usedSessions: 1,
          perSessionValue: 100,
          refundedSessions: 3,
          refundedAmount: 300,
        }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 5,
          usedSessions: 1,
          perSessionValue: 100,
          refundedSessions: 3,
          refundedAmount: 300,
        }),
    });

    await patientPackageService.refundUnusedSessions(
      "pkg_1",
      100,
      "last one",
      "staff_1",
      "wallet",
      1,
    );

    const pkgUpdate = updateDocMock.mock.calls[1][1];

    expect(pkgUpdate.refundedSessions).toBe(4);
    expect(pkgUpdate.status).toBe("refunded");
  });

  it("refuses more sessions than remain unused", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 5,
          usedSessions: 1,
          perSessionValue: 100,
          refundedSessions: 2,
        }),
    });

    await expect(
      patientPackageService.refundUnusedSessions(
        "pkg_1",
        500,
        "too many",
        "staff_1",
        "wallet",
        3,
      ),
    ).rejects.toThrow(/between 1 and 2/i);
  });

  it("caps the amount at the sessions being refunded, not all unused", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ totalSessions: 5, usedSessions: 0, perSessionValue: 100 }),
    });

    // 2 sessions * 100 = 200 is the ceiling, even though 5 are unused.
    await expect(
      patientPackageService.refundUnusedSessions(
        "pkg_1",
        201,
        "over",
        "staff_1",
        "wallet",
        2,
      ),
    ).rejects.toThrow(/cannot exceed/i);
  });
});

describe("refundUnusedSessions — a booked session is not refundable", () => {
  it("excludes an in-progress ticket from what can be refunded", async () => {
    // 5 sessions: 1 used, 1 reserved for a booked visit -> only 3 refundable.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 5,
          usedSessions: 1,
          perSessionValue: 100,
          sessions: [
            { sessionNumber: 1, status: "completed" },
            { sessionNumber: 2, status: "in-progress", appointmentId: "appt_9" },
            { sessionNumber: 3, status: "pending" },
            { sessionNumber: 4, status: "pending" },
            { sessionNumber: 5, status: "pending" },
          ],
        }),
    });

    await expect(
      patientPackageService.refundUnusedSessions(
        "pkg_1",
        400,
        "refund the lot",
        "staff_1",
        "cash",
        4,
      ),
    ).rejects.toThrow(/between 1 and 3/i);
  });

  it("says to cancel the visit when the booking is the only thing left", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 2,
          usedSessions: 1,
          perSessionValue: 100,
          sessions: [
            { sessionNumber: 1, status: "completed" },
            { sessionNumber: 2, status: "in-progress", appointmentId: "appt_9" },
          ],
        }),
    });

    await expect(
      patientPackageService.refundUnusedSessions(
        "pkg_1",
        100,
        "r",
        "staff_1",
        "cash",
      ),
    ).rejects.toThrow(/Cancel that visit first/i);
  });

  it("still allows refunding everything genuinely free beside a booking", async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({
          totalSessions: 5,
          usedSessions: 1,
          perSessionValue: 100,
          sessions: [
            { sessionNumber: 1, status: "completed" },
            { sessionNumber: 2, status: "in-progress", appointmentId: "appt_9" },
            { sessionNumber: 3, status: "pending" },
            { sessionNumber: 4, status: "pending" },
            { sessionNumber: 5, status: "pending" },
          ],
        }),
    });
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      data: () =>
        makePackage({ totalSessions: 5, usedSessions: 1, perSessionValue: 100 }),
    });

    await patientPackageService.refundUnusedSessions(
      "pkg_1",
      300,
      "all free ones",
      "staff_1",
      "cash",
      3,
    );

    const pkgUpdate = updateDocMock.mock.calls[1][1];

    expect(pkgUpdate.refundedSessions).toBe(3);
    // 1 used + 3 refunded = 4 of 5; the booked one is still outstanding, so
    // the package must stay open for it to be consumed.
    expect(pkgUpdate.status).toBe("active");
  });
});

describe("refundUnusedSessions — says whether IRD actually saw the reversal", () => {
  const withBilling = (over = {}) =>
    makePackage({ billingId: "bill_1", perSessionValue: 100, ...over });

  it("reports creditNoteFiled when the credit note is issued", async () => {
    issuePartialCreditNoteMock.mockResolvedValueOnce("cn_doc_id");
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => withBilling({ totalSessions: 5, usedSessions: 0 }) });
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => withBilling({ totalSessions: 5, usedSessions: 0 }) });

    const result = await patientPackageService.refundUnusedSessions(
      "pkg_1", 100, "r", "staff_1", "wallet", 1,
    );

    expect(result.creditNoteFiled).toBe(true);
  });

  it("reports creditNoteFiled FALSE when the invoice already has one", async () => {
    // issuePartialCreditNote returns null rather than throwing when the
    // invoice already carries a credit note — the silent case that let a
    // second refund go unfiled with IRD.
    issuePartialCreditNoteMock.mockResolvedValueOnce(null);
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => withBilling({ totalSessions: 5, usedSessions: 0, refundedSessions: 1, refundedAmount: 100 }) });
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => withBilling({ totalSessions: 5, usedSessions: 0, refundedSessions: 1, refundedAmount: 100 }) });

    const result = await patientPackageService.refundUnusedSessions(
      "pkg_1", 100, "second refund", "staff_1", "wallet", 1,
    );

    // The refund itself still completed — the money went back.
    expect(result.creditNoteFiled).toBe(false);
  });

  it("names only the sessions actually being refunded in the credit note", async () => {
    issuePartialCreditNoteMock.mockResolvedValueOnce("cn_doc_id");
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => withBilling({ totalSessions: 5, usedSessions: 0 }) });
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => withBilling({ totalSessions: 5, usedSessions: 0 }) });

    await patientPackageService.refundUnusedSessions(
      "pkg_1", 200, "partial", "staff_1", "wallet", 2,
    );

    // Said "5 unused session(s)" before — every refundable session, not the
    // 2 being handed back.
    expect(issuePartialCreditNoteMock).toHaveBeenCalledWith(
      "bill_1",
      expect.any(Number),
      expect.stringContaining("2 session(s)"),
      "staff_1",
      expect.any(Object),
    );
  });
});
