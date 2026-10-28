import { describe, it, expect, vi, beforeEach } from "vitest";

import { leaveRequestService } from "../leaveRequestService";

// approveLeave's balance decrement used to be read-then-write via a plain
// writeBatch — two pending leave requests for the SAME staff member,
// approved close together, could both read the same starting balance and
// have one decrement silently lost. It's now a runTransaction that
// re-reads both the leave and the balance fresh immediately before writing
// either — see the 2026-10-28 audit finding this fixes.
const getDocMock = vi.fn();
const getDocsMock = vi.fn();
const transactionGetMock = vi.fn();
const transactionUpdateMock = vi.fn();

const runTransactionMock = vi.fn(async (_db: any, updateFn: any) => {
  const transaction = {
    get: (...args: any[]) => transactionGetMock(...args),
    update: (...args: any[]) => transactionUpdateMock(...args),
  };

  return updateFn(transaction);
});

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual("firebase/firestore");

  return {
    ...actual,
    collection: vi.fn(() => ({})),
    doc: vi.fn((_db: any, collectionName: string, id?: string) => ({
      id: id || "generated",
      __collection: collectionName,
    })),
    query: vi.fn(),
    where: vi.fn(),
    getDoc: (...args: any[]) => getDocMock(...args),
    getDocs: (...args: any[]) => getDocsMock(...args),
    serverTimestamp: () => ({ __serverTimestamp: true }),
    Timestamp: { fromDate: (d: Date) => ({ __fromDate: d.getTime() }) },
    runTransaction: (db: any, fn: any) => runTransactionMock(db, fn),
  };
});

vi.mock("@/config/firebase", () => ({ db: {} }));

function leaveDoc(overrides: Record<string, any> = {}) {
  return {
    staffId: "staff1",
    clinicId: "clinic1",
    status: "pending",
    leaveType: "annual",
    startDate: { toDate: () => new Date("2026-11-01") },
    endDate: { toDate: () => new Date("2026-11-02") },
    totalDays: 2,
    isPaid: true,
    reason: "",
    appliedAt: { toDate: () => new Date("2026-10-20") },
    ...overrides,
  };
}

describe("leaveRequestService.approveLeave — transactional balance decrement", () => {
  beforeEach(() => vi.clearAllMocks());

  it("re-reads the balance fresh inside the transaction and decrements from THAT, not a stale pre-read", async () => {
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => leaveDoc() });
    getDocsMock.mockResolvedValueOnce({
      empty: false,
      docs: [{ id: "bal1" }],
    });
    // The pre-transaction query above is only used to resolve the doc id —
    // the ACTUAL decrement must come from this fresh in-transaction read,
    // which here simulates a concurrent approval having already used 3
    // of the 5 assigned days before this transaction runs.
    transactionGetMock
      .mockResolvedValueOnce({ exists: () => true, data: () => leaveDoc() }) // fresh leave
      .mockResolvedValueOnce({
        exists: () => true,
        data: () => ({
          assignments: [{ leaveTypeId: "annual", usedDays: 3, assignedDays: 10 }],
          unpaidUsed: 0,
        }),
      }); // fresh balance

    await leaveRequestService.approveLeave("leave1", "admin1", "Admin", "ok");

    expect(transactionUpdateMock).toHaveBeenCalledTimes(2);
    const balanceUpdate = transactionUpdateMock.mock.calls.find(
      (call) => call[0].__collection === "leaveBalances",
    );

    // 3 (fresh, concurrent-safe) + 2 (this leave's totalDays) = 5 — would
    // be a different, wrong number against any other stale starting value.
    expect(balanceUpdate[1].assignments[0].usedDays).toBe(5);
  });

  it("refuses when the leave is no longer pending by the time the transaction reads it fresh", async () => {
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => leaveDoc() });
    getDocsMock.mockResolvedValueOnce({ empty: true, docs: [] });
    // A concurrent approval already flipped it to "approved" between the
    // pre-check read above and this transaction's own fresh read.
    transactionGetMock.mockResolvedValueOnce({
      exists: () => true,
      data: () => leaveDoc({ status: "approved" }),
    });

    await expect(
      leaveRequestService.approveLeave("leave1", "admin1", "Admin", "ok"),
    ).rejects.toThrow(/already "approved"/);

    expect(transactionUpdateMock).not.toHaveBeenCalled();
  });

  it("still approves the leave when no balance document exists for this staff/year", async () => {
    getDocMock.mockResolvedValueOnce({ exists: () => true, data: () => leaveDoc() });
    getDocsMock.mockResolvedValueOnce({ empty: true, docs: [] });
    transactionGetMock.mockResolvedValueOnce({ exists: () => true, data: () => leaveDoc() });

    await leaveRequestService.approveLeave("leave1", "admin1", "Admin", "ok");

    expect(transactionUpdateMock).toHaveBeenCalledTimes(1);
    expect(transactionUpdateMock.mock.calls[0][1].status).toBe("approved");
  });
});
