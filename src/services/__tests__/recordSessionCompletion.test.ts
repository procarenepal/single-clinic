/**
 * recordSessionCompletion.test.ts
 *
 * Covers the replacement for "consuming a package session files a
 * zero-total invoice that genuinely syncs to IRD" — see
 * appointmentBillingService.recordSessionCompletion and
 * runPostPaymentSideEffects. The mock harness mirrors
 * paymentIdempotency.test.ts's real-transaction-against-a-fake-store
 * pattern (not mocking the commission services themselves), so this
 * exercises the actual commission-write path end to end, just against an
 * in-memory store instead of real Firestore.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import {
  recordSessionCompletion,
  appointmentBillingService,
} from "../appointmentBillingService";
import type { VisitLine } from "../core/visitChargeCore";

const store = new Map<string, any>();

const docMock = vi.fn((...args: any[]) => ({ __id: args.slice(1).join("/") }));
const updateDocMock = vi.fn().mockResolvedValue(undefined);

function snapshotFor(refId: string) {
  const existing = store.get(refId);

  return {
    exists: () => existing !== undefined,
    data: () => existing,
    id: refId.split("/").pop(),
  };
}

const runTransactionMock = vi.fn(async (_db: any, updateFn: any) => {
  const transaction = {
    get: async (ref: any) => snapshotFor(ref.__id),
    update: (ref: any, data: any) => {
      const existing = store.get(ref.__id) || {};

      store.set(ref.__id, { ...existing, ...data });
    },
    set: (ref: any, data: any) => {
      store.set(ref.__id, data);
    },
  };

  return updateFn(transaction);
});

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual<typeof import("firebase/firestore")>(
    "firebase/firestore",
  );

  return {
    ...actual,
    collection: vi.fn(),
    doc: (...args: any[]) => docMock(...args),
    getDoc: vi.fn(async (ref: any) => snapshotFor(ref.__id)),
    getDocs: vi.fn().mockResolvedValue({ empty: true, docs: [] }),
    addDoc: vi.fn().mockResolvedValue({ id: "log_id" }),
    setDoc: vi.fn(),
    updateDoc: (...args: any[]) => updateDocMock(...args),
    query: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    onSnapshot: vi.fn(),
    runTransaction: (db: any, fn: any) => runTransactionMock(db, fn),
    increment: (n: number) => ({ __increment: n }),
    // Deliberately NOT overriding Timestamp — appointmentService's
    // deepCleanUndefined does `value instanceof Timestamp`, which throws if
    // this is a plain object instead of the real (offline-safe) class.
  };
});

vi.mock("@/config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("../../config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("../config/firebase", () => ({ db: {}, auth: { currentUser: null } }));

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
});

const sessionLine: VisitLine = {
  id: "session-pp1-exp1",
  appointmentTypeId: "pkg1",
  appointmentTypeName: "Laser Hair Removal (6)",
  price: 0,
  quantity: 1,
  amount: 1666.67,
  commission: 12,
  calculateCommission: true,
  isTaxable: false,
  doctorId: "exp1",
  doctorName: "Rina",
  performerKind: "expert",
  origin: "session",
  collectAtCheckIn: false,
  patientPackageId: "pp1",
  addedBy: "staff1",
  addedAt: new Date("2026-11-15T09:00:00Z"),
};

const baseInput = {
  appointmentId: "appt1",
  clinicId: "clinic_1",
  branchId: "branch_1",
  patientId: "pat_1",
  patientName: "Jane Doe",
  doctorId: "exp1",
  doctorName: "Rina",
  doctorType: "regular" as const,
  lines: [sessionLine],
  createdBy: "staff_1",
};

describe("recordSessionCompletion", () => {
  it("never creates an appointmentBilling document — the single most important behavior of this change", async () => {
    await recordSessionCompletion(baseInput);

    const billingKeys = [...store.keys()].filter((k) =>
      k.startsWith("appointmentBilling/"),
    );

    expect(billingKeys).toEqual([]);
  });

  it("never calls createBilling", async () => {
    const createBillingSpy = vi.spyOn(appointmentBillingService, "createBilling");

    await recordSessionCompletion(baseInput);

    expect(createBillingSpy).not.toHaveBeenCalled();
    createBillingSpy.mockRestore();
  });

  it("writes exactly one commission doc, keyed by the session anchor, with the right amount", async () => {
    await recordSessionCompletion(baseInput);

    const commissionEntry = [...store.entries()].find(([k]) =>
      k.startsWith("doctorCommissions/session_appt1"),
    );

    expect(commissionEntry).toBeDefined();
    const [, commission] = commissionEntry!;

    expect(commission.billingId).toBe("session_appt1");
    expect(commission.invoiceNumber).toBe("SESSION-COMM");
    expect(commission.commissionAmount).toBe(200); // 1666.67 * 12%
  });

  it("calling it twice for the SAME appointment writes the commission only once (idempotent)", async () => {
    await recordSessionCompletion(baseInput);
    await recordSessionCompletion(baseInput);

    const commissionKeys = [...store.keys()].filter((k) =>
      k.startsWith("doctorCommissions/session_appt1"),
    );

    expect(commissionKeys).toHaveLength(1);
  });

  it("updates the appointment directly — paid, cleared pending items, but never billingId", async () => {
    await recordSessionCompletion(baseInput);

    const apptUpdateCall = updateDocMock.mock.calls.find(
      (call) => call[0]?.__id === "appointments/appt1",
    );

    expect(apptUpdateCall).toBeDefined();
    const patch = apptUpdateCall![1];

    expect(patch.paymentStatus).toBe("paid");
    expect(patch.billingStatus).toBe("paid");
    expect(patch.pendingVisitItems).toEqual([]);
    expect(patch.pendingVisitReferrals).toEqual([]);
    expect(patch.billingId).toBeUndefined();
  });

  it("returns the session anchor and invoice number", async () => {
    const result = await recordSessionCompletion(baseInput);

    expect(result.anchorId).toBe("session_appt1");
    expect(result.invoiceNumber).toBe("SESSION-COMM");
  });
});
