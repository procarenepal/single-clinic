/**
 * recordPayment's appointment-status fallback used to query "any completed
 * appointment for this patient" whenever an invoice wasn't linked to one
 * specific appointment via billingId/consultationBillingId (e.g. an ad-hoc
 * invoice from Create Invoice), then stamp paymentStatus/billingStatus
 * "paid" onto EVERY match. Confirmed on live production data: a single
 * payment against one such invoice stamped "paid" onto 3 separate,
 * unrelated past appointments for the same patient at once — one of them
 * still carrying its own real, never-billed pending items that have sat
 * silently unbilled ever since, because the appointment now claims to
 * already be paid.
 *
 * The fix: only trust the fallback when it finds EXACTLY ONE appointment.
 * An ambiguous (2+) match skips the update entirely rather than guessing
 * — guessing wrong is exactly what caused the corruption.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { appointmentBillingService } from "../appointmentBillingService";

const store = new Map<string, any>();

const docMock = vi.fn((...args: any[]) => ({ __id: args.slice(1).join("/") }));
const updateDocMock = vi.fn().mockResolvedValue(undefined);
const getDocsMock = vi.fn();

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
    getDocs: (...args: any[]) => getDocsMock(...args),
    setDoc: vi.fn(),
    updateDoc: (...args: any[]) => updateDocMock(...args),
    query: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    onSnapshot: vi.fn(),
    runTransaction: (db: any, fn: any) => runTransactionMock(db, fn),
    Timestamp: {
      fromDate: (d: Date) => ({ toDate: () => d }),
      now: () => ({ toDate: () => new Date() }),
    },
  };
});

vi.mock("@/config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("../../config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("../config/firebase", () => ({ db: {}, auth: { currentUser: null } }));

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
});

function seedAppointmentBilling(id: string, overrides: any = {}) {
  store.set(`appointmentBilling/${id}`, {
    clinicId: "clinic_1",
    branchId: "branch_1",
    patientId: "pat_1",
    patientName: "Patient",
    invoiceNumber: "INV-1",
    totalAmount: 1000,
    paidAmount: 0,
    balanceAmount: 1000,
    discountAmount: 0,
    paymentStatus: "unpaid",
    paymentHistory: [],
    items: [],
    ...overrides,
  });
}

// The lookup always runs billingId, then consultationBillingId, then the
// patientId+completed fallback, in that exact order — queue three
// responses to match.
function queueLookup(fallbackDocs: Array<{ id: string }>) {
  getDocsMock
    .mockResolvedValueOnce({ empty: true, docs: [] }) // billingId
    .mockResolvedValueOnce({ empty: true, docs: [] }) // consultationBillingId
    .mockResolvedValueOnce({
      empty: fallbackDocs.length === 0,
      docs: fallbackDocs.map((d) => ({ id: d.id, data: () => ({}) })),
    });
}

describe("recordPayment's unlinked-invoice appointment fallback", () => {
  it("an unambiguous single match is still updated (the legacy/external-creation case this fallback exists for)", async () => {
    seedAppointmentBilling("bill_solo");
    queueLookup([{ id: "appt_only" }]);

    await appointmentBillingService.recordPayment(
      "bill_solo",
      1000,
      "cash",
    );

    const call = updateDocMock.mock.calls.find(
      (c) => c[0]?.__id === "appointments/appt_only",
    );

    expect(call).toBeDefined();
    expect(call![1].billingStatus).toBe("paid");
    expect(call![1].paymentStatus).toBe("paid");
  });

  it("an AMBIGUOUS match (2+ unrelated completed appointments) updates NONE of them, instead of guessing", async () => {
    seedAppointmentBilling("bill_ambiguous");
    queueLookup([{ id: "appt_a" }, { id: "appt_b" }, { id: "appt_c" }]);

    await appointmentBillingService.recordPayment(
      "bill_ambiguous",
      1000,
      "cash",
    );

    const appointmentUpdateCalls = updateDocMock.mock.calls.filter((c) =>
      String(c[0]?.__id || "").startsWith("appointments/"),
    );

    expect(appointmentUpdateCalls).toHaveLength(0);
  });

  it("the invoice itself is still paid even when the ambiguous appointment match is skipped", async () => {
    seedAppointmentBilling("bill_ambiguous_2");
    queueLookup([{ id: "appt_x" }, { id: "appt_y" }]);

    await appointmentBillingService.recordPayment(
      "bill_ambiguous_2",
      1000,
      "cash",
    );

    const stored = store.get("appointmentBilling/bill_ambiguous_2");

    expect(stored.paidAmount).toBe(1000);
    expect(stored.paymentStatus).toBe("paid");
  });
});
