/**
 * Regression test for the item.commission sanitizer inside
 * runPostPaymentSideEffects (appointmentBillingService.ts). A non-numeric
 * item.commission used to be coerced straight to a literal 0 before
 * createCommissionGrouped's own "typeof item.commission === 'number'"
 * fallback could ever see "not a number" and apply the clinician's
 * defaultCommission instead — silently paying 0% instead of the
 * clinician's real rate, with no visible symptom. Same bug class as
 * PatientPackage.perSessionValue||0.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { runPostPaymentSideEffects } from "../appointmentBillingService";
import type { AppointmentBilling } from "@/types/models";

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
    // Deliberately NOT overriding Timestamp — see recordSessionCompletion's
    // identical comment: appointmentService's deepCleanUndefined does
    // `value instanceof Timestamp`, which throws on a plain-object mock.
  };
});

vi.mock("@/config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("../../config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("../config/firebase", () => ({ db: {}, auth: { currentUser: null } }));

const DOCTOR = {
  id: "doc1",
  name: "Dr. Rina",
  defaultCommission: 15,
  clinicId: "clinic_1",
  branchId: "branch_1",
  isActive: true,
};

vi.mock("../doctorService", () => ({
  doctorService: {
    getDoctorsByClinic: vi.fn().mockResolvedValue([DOCTOR]),
  },
}));
vi.mock("../expertService", () => ({
  expertService: {
    getExpertsByClinic: vi.fn().mockResolvedValue([]),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
});

function makeBilling(commission: unknown): AppointmentBilling {
  return {
    id: "billing_1",
    invoiceNumber: "INV-1",
    clinicId: "clinic_1",
    branchId: "branch_1",
    patientId: "pat_1",
    patientName: "Jane Doe",
    doctorId: "doc1",
    doctorName: "Dr. Rina",
    doctorType: "regular",
    invoiceDate: new Date("2026-11-15T10:00:00Z"),
    items: [
      {
        id: "item1",
        appointmentTypeId: "type1",
        appointmentTypeName: "Consultation",
        price: 1000,
        quantity: 1,
        // Non-numeric on purpose — a legacy/corrupt/out-of-band row.
        commission: commission as any,
        calculateCommission: true,
        amount: 1000,
        doctorId: "doc1",
        doctorName: "Dr. Rina",
      },
    ],
    subtotal: 1000,
    itemDiscountAmount: 0,
    mainDiscountAmount: 0,
    discountType: "flat",
    discountValue: 0,
    discountAmount: 0,
    taxPercentage: 0,
    taxAmount: 0,
    taxableAmount: 0,
    exemptAmount: 0,
    totalAmount: 1000,
    status: "paid",
    paymentStatus: "paid",
    paidAmount: 1000,
    balanceAmount: 0,
    createdAt: new Date("2026-11-15T10:00:00Z"),
    updatedAt: new Date("2026-11-15T10:00:00Z"),
    createdBy: "staff_1",
  } as unknown as AppointmentBilling;
}

describe("runPostPaymentSideEffects — commission sanitizer", () => {
  it("a non-numeric item.commission falls back to the clinician's defaultCommission, not 0", async () => {
    await runPostPaymentSideEffects(makeBilling(undefined), "staff_1");

    const commissionEntry = [...store.entries()].find(([k]) =>
      k.startsWith("doctorCommissions/"),
    );

    expect(commissionEntry).toBeDefined();
    const [, commission] = commissionEntry!;

    // 1000 * 15% = 150, not 0.
    expect(commission.commissionAmount).toBe(150);
  });

  it("a numeric-string item.commission is still parsed and respected, not overridden by the default", async () => {
    await runPostPaymentSideEffects(makeBilling("20" as any), "staff_1");

    const commissionEntry = [...store.entries()].find(([k]) =>
      k.startsWith("doctorCommissions/"),
    );

    expect(commissionEntry).toBeDefined();
    const [, commission] = commissionEntry!;

    // 1000 * 20% = 200, the item's own (string-typed) rate, not the
    // clinician's 15% default.
    expect(commission.commissionAmount).toBe(200);
  });

  it("a real numeric 0 commission is still respected as an intentional 0%, not replaced by the default", async () => {
    await runPostPaymentSideEffects(makeBilling(0), "staff_1");

    const commissionEntry = [...store.entries()].find(([k]) =>
      k.startsWith("doctorCommissions/"),
    );

    // groupCommissionAmount <= 0 → no commission doc written at all, same
    // as before this fix — a deliberate 0% must never pay out.
    expect(commissionEntry).toBeUndefined();
  });
});
