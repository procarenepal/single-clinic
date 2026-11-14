/**
 * unifiedBillingService.test.ts
 *
 * Covers restoreDispensedStock — the stock-only half of
 * createDispensingCreditNote's reversal, extracted so cancelBilling can put
 * dispensed medicine back on the shelf when an unsynced invoice is
 * cancelled outright (no credit note, no IRD return). createDispensingBill/
 * createDispensingCreditNote themselves are not covered here — both are
 * tightly coupled to a dynamic import of the Java billing API, which would
 * need its own mocking investment; this file only exercises the pure stock
 * movement this fix added.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import { restoreDispensedStock } from "../unifiedBillingService";
import type { AppointmentBillingItem } from "../../types/models";

const getDocMock = vi.fn();
const updateDocMock = vi.fn();
const setDocMock = vi.fn();

const runTransactionMock = vi.fn(async (_db: any, updateFn: any) => {
  const transaction = {
    get: async (ref: any) => getDocMock(ref),
    update: (...args: any[]) => updateDocMock(...args),
    set: (...args: any[]) => setDocMock(...args),
  };

  return updateFn(transaction);
});

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual<typeof import("firebase/firestore")>(
    "firebase/firestore",
  );

  return {
    ...actual,
    // Handles both call shapes used here: doc(db, "collection", id) and
    // doc(collectionRef, id) — the latter from `doc(collection(db, "x"), id)`,
    // where the first arg is the mocked collection() result, not db itself.
    doc: vi.fn((...args: any[]) => {
      if (args[0] && typeof args[0] === "object" && "__collection" in args[0]) {
        return { __collection: args[0].__collection, __id: args[1] };
      }

      return { __collection: args[1], __id: args[2] };
    }),
    collection: vi.fn((_db: any, collectionName: string) => ({
      __collection: collectionName,
    })),
    runTransaction: (db: any, fn: any) => runTransactionMock(db, fn),
    increment: (n: number) => ({ __increment: n }),
    serverTimestamp: () => ({ __serverTimestamp: true }),
  };
});

vi.mock("../../config/firebase", () => ({ db: {} }));

const medicineLine = (
  over: Partial<AppointmentBillingItem> = {},
): AppointmentBillingItem =>
  ({
    id: "item_1",
    appointmentTypeId: "med_1",
    appointmentTypeName: "Paracetamol 500mg",
    lineKind: "medicine",
    price: 10,
    quantity: 5,
    amount: 50,
    isTaxable: false,
    batchAllocations: [
      { stockDocId: "batch_1", quantity: 5, isSchemeStock: false },
    ],
    ...over,
  }) as any;

const billing = (over: Record<string, unknown> = {}) => ({
  items: [medicineLine()],
  clinicId: "clinic_1",
  branchId: "branch_1",
  invoiceNumber: "INV-100",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  getDocMock.mockImplementation((ref: any) => ({
    exists: () => true,
    data: () => ({ currentStock: 20, schemeStock: 0, batchNumber: "B1" }),
  }));
});

describe("restoreDispensedStock", () => {
  it("does nothing and starts no transaction when the bill has no medicine lines", async () => {
    await restoreDispensedStock(
      billing({
        items: [{ lineKind: "service", quantity: 1, price: 100, amount: 100 }],
      }) as any,
      { reason: "Cancelled", createdBy: "staff_1" },
    );

    expect(runTransactionMock).not.toHaveBeenCalled();
  });

  it("refuses when a medicine line has no recorded batch allocations, rather than silently losing stock", async () => {
    await expect(
      restoreDispensedStock(
        billing({ items: [medicineLine({ batchAllocations: undefined })] }) as any,
        { reason: "Cancelled", createdBy: "staff_1" },
      ),
    ).rejects.toThrow(/no record of which stock batches/);

    expect(runTransactionMock).not.toHaveBeenCalled();
  });

  it("credits the exact dispensed quantity back onto the batch it came from", async () => {
    await restoreDispensedStock(billing() as any, {
      reason: "Cancelled",
      createdBy: "staff_1",
    });

    expect(updateDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __collection: "medicineStock", __id: "batch_1" }),
      expect.objectContaining({
        currentStock: 25, // 20 + 5
        updatedBy: "staff_1",
      }),
    );
    // The medicine's own rollup total goes up by the same quantity.
    expect(updateDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __collection: "medicines", __id: "med_1" }),
      expect.objectContaining({ totalStock: { __increment: 5 } }),
    );
    // An audit trail row for the stock movement.
    expect(setDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __collection: "stockTransactions" }),
      expect.objectContaining({
        type: "returned",
        quantity: 5,
        medicineId: "med_1",
        reason: "Cancelled",
        createdBy: "staff_1",
      }),
    );
  });

  it("credits scheme stock back to the scheme pool, never currentStock", async () => {
    await restoreDispensedStock(
      billing({
        items: [
          medicineLine({
            batchAllocations: [
              { stockDocId: "batch_1", quantity: 5, isSchemeStock: true },
            ],
          }),
        ],
      }) as any,
      { reason: "Cancelled", createdBy: "staff_1" },
    );

    expect(updateDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __id: "batch_1" }),
      expect.objectContaining({ schemeStock: 5 }),
    );
    expect(updateDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __id: "med_1" }),
      expect.objectContaining({ totalSchemeStock: { __increment: 5 } }),
    );
  });

  it("skips a batch document that no longer exists instead of throwing", async () => {
    getDocMock.mockResolvedValueOnce({ exists: () => false, data: () => undefined });

    await expect(
      restoreDispensedStock(billing() as any, {
        reason: "Cancelled",
        createdBy: "staff_1",
      }),
    ).resolves.toBeUndefined();

    expect(updateDocMock).not.toHaveBeenCalled();
  });
});
