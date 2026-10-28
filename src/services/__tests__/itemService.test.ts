import { describe, it, expect, vi, beforeEach } from "vitest";

import { itemService } from "../itemService";

// itemService.issueStock/refillStock/returnStock re-read the item fresh
// inside a Firestore transaction instead of trusting a caller-supplied
// quantity/price — see the 2026-10-28 audit finding this fixes (inventory.tsx
// used to compute the new quantity from a one-shot-fetched, possibly-stale
// `items` component state and write it with a plain updateDoc).
const getMock = vi.fn();
const updateMock = vi.fn();
const runTransactionMock = vi.fn(async (_db: any, updateFn: any) => {
  const transaction = {
    get: (...args: any[]) => getMock(...args),
    update: (...args: any[]) => updateMock(...args),
  };

  return updateFn(transaction);
});

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual("firebase/firestore");

  return {
    ...actual,
    doc: vi.fn(() => ({ id: "item1" })),
    runTransaction: (db: any, fn: any) => runTransactionMock(db, fn),
    Timestamp: {
      now: () => ({ __now: true }),
      fromDate: (d: Date) => ({ __fromDate: d.getTime() }),
    },
  };
});

vi.mock("@/config/firebase", () => ({ db: {} }));
vi.mock("../../config/firebase", () => ({ db: {} }));
vi.mock("../config/firebase", () => ({ db: {} }));

function snap(data: Record<string, any> | undefined) {
  return { exists: () => data !== undefined, data: () => data };
}

describe("itemService.issueStock", () => {
  beforeEach(() => vi.clearAllMocks());

  it("deducts from the FRESH read, not a stale caller-supplied quantity", async () => {
    getMock.mockResolvedValueOnce(snap({ quantity: 7 })); // a concurrent issue already dropped it from 10 to 7

    const result = await itemService.issueStock("item1", 5);

    expect(result.newQuantity).toBe(2);
    expect(updateMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ quantity: 2 }),
    );
  });

  it("refuses when the fresh quantity is insufficient, even if an earlier (stale) read looked sufficient", async () => {
    getMock.mockResolvedValueOnce(snap({ quantity: 3 }));

    await expect(itemService.issueStock("item1", 5)).rejects.toThrow(
      /Insufficient quantity/,
    );
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("throws if the item no longer exists", async () => {
    getMock.mockResolvedValueOnce(snap(undefined));
    await expect(itemService.issueStock("item1", 1)).rejects.toThrow(
      /not found/,
    );
  });
});

describe("itemService.refillStock", () => {
  beforeEach(() => vi.clearAllMocks());

  it("blends the weighted-average price from the FRESH quantity/price, not a stale pair", async () => {
    // A concurrent refill already moved this item from (10 @ 100) to
    // (15 @ 100) before this call's transaction re-reads it.
    getMock.mockResolvedValueOnce(snap({ quantity: 15, purchasePrice: 100 }));

    const result = await itemService.refillStock(
      "item1",
      5,
      200,
      new Date("2026-01-01"),
    );

    // (15*100 + 5*200) / 20 = 125 — would be (10*100+5*200)/15 = 100 if it
    // had used a stale oldQty of 10 instead of the fresh 15.
    expect(result.newQuantity).toBe(20);
    expect(result.blendedPrice).toBe(125);
    expect(updateMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ quantity: 20, purchasePrice: 125 }),
    );
  });
});

describe("itemService.returnStock", () => {
  beforeEach(() => vi.clearAllMocks());

  it("adds the returned quantity onto the FRESH read", async () => {
    getMock.mockResolvedValueOnce(snap({ quantity: 4, condition: "used" }));

    const result = await itemService.returnStock("item1", 3, false);

    expect(result.newQuantity).toBe(7);
    const written = updateMock.mock.calls[0][1];

    expect(written.quantity).toBe(7);
    expect(written.condition).toBeUndefined(); // untouched when not damaged
  });

  it("marks the item damaged only when the return says so", async () => {
    getMock.mockResolvedValueOnce(snap({ quantity: 4, condition: "used" }));

    await itemService.returnStock("item1", 1, true);

    const written = updateMock.mock.calls[0][1];

    expect(written.condition).toBe("damaged");
  });
});
